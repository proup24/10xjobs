#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/dd384545282ef158560ec9be4d808ead8fb4f55f137bbe53a6d2078bd5566a58/contract';
import endContract from '../../snapshots/dd384545282ef158560ec9be4d808ead8fb4f55f137bbe53a6d2078bd5566a58/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract';
import startContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and channel-switches.
// The switches (boardSearch, postSearch, indeedSearch) and their on-times are engine writes, not
// preferences: they never bump matchVersion. bump_profile_match_version is replaced before the
// backfill, so the backfill bumps no profile.

const bumpProfileMatchVersion = `CREATE OR REPLACE FUNCTION public.bump_profile_match_version() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'profiles' THEN
    -- BEFORE UPDATE. A (re)publish asks for a recheck: demand was empty while it was unpublished.
    IF OLD.state IS DISTINCT FROM 'published' AND NEW.state = 'published' THEN
      NEW."prefilterCheckedVersion" := NULL;
    END IF;
    -- Every column bumps unless listed here, so a new column bumps by default.
    IF (to_jsonb(NEW) - ARRAY['resumeKey','resumeFilename','resumeSizeBytes','resumeSha256','resumeUploadedAt','state','publishedAt','matchVersion','searchesVersion','postSearch','indeedSearch','boardSearch','boardSearchOnAt','postSearchOnAt','indeedSearchOnAt','prefilterCheckedVersion','createdAt','updatedAt'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['resumeKey','resumeFilename','resumeSizeBytes','resumeSha256','resumeUploadedAt','state','publishedAt','matchVersion','searchesVersion','postSearch','indeedSearch','boardSearch','boardSearchOnAt','postSearchOnAt','indeedSearchOnAt','prefilterCheckedVersion','createdAt','updatedAt']) THEN
      NEW."matchVersion" := OLD."matchVersion" + 1;
      IF OLD.state = 'published' AND NEW.state = 'published' THEN
        UPDATE public.users SET "searchesResumedAt" = now() WHERE id = NEW."userId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- profile_skills, AFTER each row: OLD is null on insert, NEW on delete.
  UPDATE public.profiles SET "matchVersion" = "matchVersion" + 1
    WHERE id IN (OLD."profileId", NEW."profileId");
  UPDATE public.users SET "searchesResumedAt" = now()
    WHERE id IN (SELECT p."userId" FROM public.profiles p
                  WHERE p.id IN (OLD."profileId", NEW."profileId") AND p.state = 'published');
  RETURN NULL;
END $$;`;

// Every existing profile has had each switch that is on since it was created.
const backfill = `UPDATE public.profiles SET
  "boardSearchOnAt" = "createdAt",
  "postSearchOnAt" = CASE WHEN "postSearch" THEN "createdAt" END,
  "indeedSearchOnAt" = CASE WHEN "indeedSearch" THEN "createdAt" END;`;

// A switch's on-time is when it last turned on, or the publish moment for a switch already on
// (a draft searches nothing). Turning it off keeps the on-time.
const switchOnAt = `CREATE OR REPLACE FUNCTION public.profiles_switch_on_at() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  publishing boolean := TG_OP = 'UPDATE' AND OLD.state = 'draft' AND NEW.state = 'published';
BEGIN
  IF NEW."boardSearch" AND (TG_OP = 'INSERT' OR NOT OLD."boardSearch" OR publishing) THEN
    NEW."boardSearchOnAt" := now();
  END IF;
  IF NEW."postSearch" AND (TG_OP = 'INSERT' OR NOT OLD."postSearch" OR publishing) THEN
    NEW."postSearchOnAt" := now();
  END IF;
  IF NEW."indeedSearch" AND (TG_OP = 'INSERT' OR NOT OLD."indeedSearch" OR publishing) THEN
    NEW."indeedSearchOnAt" := now();
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.profiles_switch_on_at() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS profiles_switch_on_at ON public.profiles;
CREATE TRIGGER profiles_switch_on_at BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_switch_on_at();`;

// When a switch's channels first saw a job: board (every LinkedIn job board actor) and indeed by
// the job's raw items; posts by the post role's own firstSeenAt. Null when they never saw it.
const helpers = `CREATE OR REPLACE FUNCTION public.job_switch_first_seen(p_job uuid, p_switch text)
  RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
SELECT CASE
  WHEN p_switch = 'posts' THEN (SELECT j."firstSeenAt" FROM public.normalized_jobs j
                                 WHERE j.id = p_job AND j.kind = 'post_role')
  ELSE (SELECT min(r."firstSeenAt")
          FROM public.normalized_job_sources s JOIN public.raw_items r ON r.id = s."rawItemId"
         WHERE s."jobId" = p_job
           AND r.channel::text = ANY (CASE p_switch
             WHEN 'board' THEN ARRAY['LINKEDIN_JOB_BOARD','LINKEDIN_JOB_BOARD_CHEAP','LINKEDIN_JOB_BOARD_BEBITY']
             WHEN 'indeed' THEN ARRAY['INDEED'] END))
END;
$$;
REVOKE EXECUTE ON FUNCTION public.job_switch_first_seen(uuid, text) FROM PUBLIC, anon, authenticated;

-- A profile sees a job when a switch that is on covers a channel that saw it.
CREATE OR REPLACE FUNCTION public.profile_sees_job(p_profile uuid, p_job uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
SELECT COALESCE((
  SELECT (p."boardSearch" AND public.job_switch_first_seen(p_job, 'board') IS NOT NULL)
      OR (p."indeedSearch" AND public.job_switch_first_seen(p_job, 'indeed') IS NOT NULL)
      OR (p."postSearch" AND public.job_switch_first_seen(p_job, 'posts') IS NOT NULL)
    FROM public.profiles p WHERE p.id = p_profile), false);
$$;
REVOKE EXECUTE ON FUNCTION public.profile_sees_job(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- A profile may act on a job (send, notify) only when a switch that is on covers a channel that
-- first saw the job at or after the switch's on-time.
CREATE OR REPLACE FUNCTION public.profile_job_may_act(p_profile uuid, p_job uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
SELECT COALESCE((
  SELECT (p."boardSearch" AND p."boardSearchOnAt" <= public.job_switch_first_seen(p_job, 'board'))
      OR (p."indeedSearch" AND p."indeedSearchOnAt" <= public.job_switch_first_seen(p_job, 'indeed'))
      OR (p."postSearch" AND p."postSearchOnAt" <= public.job_switch_first_seen(p_job, 'posts'))
    FROM public.profiles p WHERE p.id = p_profile), false);
$$;
REVOKE EXECUTE ON FUNCTION public.profile_job_may_act(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('boardSearch', 'bool', {
          notNull: true,
          default: lit(true),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('boardSearchOnAt', 'timestamptz(3)', {
          codecRef: {
            codecId: 'pg/timestamptz-date@1',
            typeParams: { precision: 3 },
          },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('indeedSearchOnAt', 'timestamptz(3)', {
          codecRef: {
            codecId: 'pg/timestamptz-date@1',
            typeParams: { precision: 3 },
          },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('postSearchOnAt', 'timestamptz(3)', {
          codecRef: {
            codecId: 'pg/timestamptz-date@1',
            typeParams: { precision: 3 },
          },
        }),
      }),
      rawSql({
        id: 'functions.channel_switches',
        invariantId: 'channel-switches',
        label:
          'switch on-times: backfill, no bump, profiles_switch_on_at trigger, sees and may-act helpers',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: { schema: 'public', objectType: 'table', name: 'profiles' },
        },
        precheck: [],
        execute: [
          {
            description: 'replace bump_profile_match_version()',
            sql: bumpProfileMatchVersion,
          },
          { description: 'backfill the switch on-times', sql: backfill },
          {
            description: 'create the profiles_switch_on_at trigger',
            sql: switchOnAt,
          },
          {
            description:
              'create job_switch_first_seen, profile_sees_job and profile_job_may_act',
            sql: helpers,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
