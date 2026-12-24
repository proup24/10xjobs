#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/5cf16ca712b86fd52704ee5bf1677daa1de928480b064d604428f607cc1eca1f/contract';
import startContract from '../../snapshots/5cf16ca712b86fd52704ee5bf1677daa1de928480b064d604428f607cc1eca1f/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract';
import endContract from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and match-requests.
//
// Match requests: everything that can change a match decision writes a line in `match_requests`.
// The planned operations come first, then one raw operation:
// - job_in_match_set: the jobs the matcher decides on (window: MATCH_WINDOW_DAYS).
// - request_match: one line per (kind, target); asking again raises `seq`, so a worker that
//   claimed the line can tell it changed.
// - normalized_jobs triggers: raise "factsInputVersion" when an input of the job's facts changes
//   (JOB_FACT_INPUT_COLUMNS, the places facts read, an expired listing extended), then ask for a
//   match when a job in the set is new to it, has a new extraction or new inputs.
//   A processed post asks for its roles, with "force", when it finishes, gets a new extraction
//   or a new author.
// - profiles and users triggers: ask for a published profile that changed, was published or
//   whose searches are behind, and for a user's published profiles when their eligibility changes.
//   They compare OLD and NEW without a column list: both versions are also raised by other
//   triggers, which UPDATE OF would miss.
// - matches of merged and archived jobs are deleted.
// - job_facts."inputVersion" is -1 for facts already older than their job, so they stay stale.

// The one definition of "matchable" in SQL.
const matchSet = String.raw`CREATE OR REPLACE FUNCTION public.job_in_match_set(j public.normalized_jobs)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(j.status = 'active' AND j.kind IN ('job', 'post_role')
    AND j."processingStatus" = 'processed' AND NOT j.closed
    AND j."currentExtractionId" IS NOT NULL
    AND (j."expiresAt" IS NULL OR j."expiresAt" > now())
    AND j."lastSeenAt" >= now() - interval '7 days', false)
$function$;
REVOKE EXECUTE ON FUNCTION public.job_in_match_set(public.normalized_jobs) FROM PUBLIC, anon, authenticated;`;

// The parts of `places` that facts read: not its dates or links.
const placesKey = String.raw`CREATE OR REPLACE FUNCTION public.job_places_key(p_places jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN jsonb_typeof(p_places) = 'array' THEN (
    -- Only an object has keys to drop: "-" raises on a scalar.
    SELECT jsonb_agg(CASE WHEN jsonb_typeof(e.v) = 'object'
             THEN e.v - ARRAY['channel','applyUrl','postingUrl','postedAt','firstSeenAt']
             ELSE e.v END ORDER BY e.n)
      FROM jsonb_array_elements(p_places) WITH ORDINALITY e(v, n)) END
$function$;
REVOKE EXECUTE ON FUNCTION public.job_places_key(jsonb) FROM PUBLIC, anon, authenticated;`;

// Asking again resets a failed line. "claimedUntil" is left alone, so a running claim is not
// taken over.
const requestMatch = String.raw`CREATE OR REPLACE FUNCTION public.request_match(p_kind text, p_target uuid, p_reason text, p_priority int, p_force boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public.match_requests AS r
    ("id", "kind", "target", "jobId", "profileId", "reason", "priority", "force")
  VALUES (
    gen_random_uuid(), p_kind, COALESCE(p_target::text, 'all'),
    CASE WHEN p_kind = 'job' THEN p_target END,
    CASE WHEN p_kind IN ('profile', 'searches') THEN p_target END,
    p_reason, p_priority, p_force
  )
  ON CONFLICT ("kind", "target") DO UPDATE SET
    "seq" = r."seq" + 1,
    "priority" = LEAST(r."priority", excluded."priority"),
    "force" = r."force" OR excluded."force",
    "reason" = excluded."reason",
    "updatedAt" = now(),
    "attempts" = 0,
    "lastError" = NULL,
    "notBefore" = NULL,
    "failedAt" = NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.request_match(text, uuid, text, int, boolean) FROM PUBLIC, anon, authenticated;`;

// A statement that raises the counter itself is left as it is. The column list is
// JOB_FACT_INPUT_COLUMNS.
const inputVersion = String.raw`CREATE OR REPLACE FUNCTION public.normalized_jobs_input_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW."factsInputVersion" = OLD."factsInputVersion" AND (
    (NEW."workplaceType", NEW."countryCode", NEW."regionCode", NEW."city", NEW."geoId",
     NEW."location", NEW."salaryMin", NEW."salaryMax", NEW."salaryCurrency", NEW."salaryPeriod",
     NEW."salaryProvidedByEmployer", NEW."experienceLevel", NEW."contractType", NEW."descriptionText")
      IS DISTINCT FROM
    (OLD."workplaceType", OLD."countryCode", OLD."regionCode", OLD."city", OLD."geoId",
     OLD."location", OLD."salaryMin", OLD."salaryMax", OLD."salaryCurrency", OLD."salaryPeriod",
     OLD."salaryProvidedByEmployer", OLD."experienceLevel", OLD."contractType", OLD."descriptionText")
    OR (NEW.places IS DISTINCT FROM OLD.places
        AND public.job_places_key(NEW.places) IS DISTINCT FROM public.job_places_key(OLD.places))
    -- Its facts say closed, so they are stale once it is open again.
    OR (OLD."expiresAt" <= now() AND (NEW."expiresAt" IS NULL OR NEW."expiresAt" > now()))
  ) THEN
    NEW."factsInputVersion" := OLD."factsInputVersion" + 1;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.normalized_jobs_input_version() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS normalized_jobs_input_version ON public.normalized_jobs;
CREATE TRIGGER normalized_jobs_input_version
  BEFORE UPDATE ON public.normalized_jobs
  FOR EACH ROW EXECUTE FUNCTION public.normalized_jobs_input_version();`;

// OLD is only read on an update. A role reads its post's verdict and authors, so the post asks
// for its roles; "force" decides them even where the decision is current.
const jobRequests = String.raw`CREATE OR REPLACE FUNCTION public.normalized_jobs_request_match()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ask boolean := false;
  v_role uuid;
BEGIN
  IF public.job_in_match_set(NEW) THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM public.request_match('job', NEW.id, 'job_ready', 0, false);
    ELSIF NOT public.job_in_match_set(OLD)
       OR NEW."currentExtractionId" IS DISTINCT FROM OLD."currentExtractionId" THEN
      PERFORM public.request_match('job', NEW.id, 'job_ready', 0, false);
    ELSIF NEW."factsInputVersion" <> OLD."factsInputVersion" THEN
      PERFORM public.request_match('job', NEW.id, 'job_changed', 0, false);
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.kind = 'post' AND NEW."processingStatus" = 'processed' THEN
    v_ask := OLD."processingStatus" IS DISTINCT FROM 'processed'
      OR NEW."currentExtractionId" IS DISTINCT FROM OLD."currentExtractionId";
    -- Nested, so the keys are only read when the sources changed.
    IF NOT v_ask AND NEW."postSources" IS DISTINCT FROM OLD."postSources" THEN
      v_ask := ARRAY(SELECT unnest(public.post_author_keys(NEW."postSources")) ORDER BY 1)
        IS DISTINCT FROM ARRAY(SELECT unnest(public.post_author_keys(OLD."postSources")) ORDER BY 1);
    END IF;
    IF v_ask THEN
      -- In id order, so two transactions lock the lines in the same order.
      FOR v_role IN SELECT r.id FROM public.normalized_jobs r
        WHERE r."parentJobId" = NEW.id AND public.job_in_match_set(r) ORDER BY r.id
      LOOP
        PERFORM public.request_match('job', v_role, 'post_changed', 0, true);
      END LOOP;
    END IF;
  END IF;
  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.normalized_jobs_request_match() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS normalized_jobs_request_match ON public.normalized_jobs;
CREATE TRIGGER normalized_jobs_request_match
  AFTER INSERT OR UPDATE ON public.normalized_jobs
  FOR EACH ROW EXECUTE FUNCTION public.normalized_jobs_request_match();`;

// Publishing does not raise matchVersion. searchesVersion falls behind when a profile changes
// while its searches are being rebuilt.
const profileRequests = String.raw`CREATE OR REPLACE FUNCTION public.profiles_request_match()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_reason text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_reason := 'profile_published';
  ELSIF OLD.state IS DISTINCT FROM 'published' THEN
    v_reason := 'profile_published';
  ELSIF NEW."matchVersion" > OLD."matchVersion" THEN
    v_reason := 'profile_changed';
  END IF;
  IF v_reason IS NOT NULL THEN
    PERFORM public.request_match('profile', NEW.id, v_reason, 0, false);
    PERFORM public.request_match('searches', NEW.id, v_reason, 0, false);
  ELSIF (NEW."searchesVersion" IS DISTINCT FROM OLD."searchesVersion"
         OR NEW."matchVersion" IS DISTINCT FROM OLD."matchVersion")
    AND (NEW."searchesVersion" IS NULL OR NEW."searchesVersion" < NEW."matchVersion") THEN
    PERFORM public.request_match('searches', NEW.id, 'searches_behind', 0, false);
  END IF;
  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.profiles_request_match() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS profiles_request_match ON public.profiles;
CREATE TRIGGER profiles_request_match
  AFTER INSERT OR UPDATE ON public.profiles
  FOR EACH ROW WHEN (NEW.state = 'published')
  EXECUTE FUNCTION public.profiles_request_match();`;

const userRequests = String.raw`CREATE OR REPLACE FUNCTION public.users_request_match()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
BEGIN
  -- In id order, so two transactions lock the lines in the same order.
  FOR v_profile IN SELECT p.id FROM public.profiles p
    WHERE p."userId" = NEW.id AND p.state = 'published' ORDER BY p.id
  LOOP
    PERFORM public.request_match('profile', v_profile, 'eligibility_changed', 0, false);
  END LOOP;
  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.users_request_match() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS users_request_match ON public.users;
CREATE TRIGGER users_request_match
  AFTER UPDATE ON public.users
  FOR EACH ROW WHEN (NEW."eligibilityVersion" > OLD."eligibilityVersion")
  EXECUTE FUNCTION public.users_request_match();`;

const staleFacts = String.raw`UPDATE public.job_facts f SET "inputVersion" = -1
  FROM public.normalized_jobs j
 WHERE j.id = f."jobId" AND j."updatedAt" > f."builtAt";`;

// Merged and archived jobs lose their matches when they merge or are archived; this removes the
// ones left from before.
const inactiveMatches = String.raw`DELETE FROM public.job_matches m
 USING public.normalized_jobs j
 WHERE j.id = m."jobId"
   AND (j.status <> 'active' OR j."processingStatus" = 'archived');`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'match_requests',
        columns: [
          col('attempts', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('claimedUntil', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('failedAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('force', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('id', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('jobId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('kind', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('lastError', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('notBefore', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('priority', 'int2', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int2@1' },
          }),
          col('profileId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('reason', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('seq', 'int4', {
            notNull: true,
            default: lit(1),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('target', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'match_requests_ids_by_kind_683e0cbc',
            sql`("jobId" IS NOT NULL) = (kind = 'job') AND ("profileId" IS NOT NULL) = (kind IN ('profile', 'searches'))`,
          ),
          checkExpression(
            'match_requests_kind_e3354bc5',
            sql`kind IN ('job', 'profile', 'searches', 'all')`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'job_facts',
        column: col('inputVersion', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'normalized_jobs',
        column: col('factsInputVersion', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addUnique({
        schema: 'public',
        table: 'match_requests',
        constraint: 'match_requests_kind_target_key',
        columns: ['kind', 'target'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'match_requests',
        index: 'match_requests_jobId_idx_623c8f77',
        columns: ['jobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'match_requests',
        index: 'match_requests_profileId_idx_d9cdfcaf',
        columns: ['profileId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'match_requests',
        index: 'match_requests_queue_1769ca81',
        columns: ['priority', 'createdAt'],
        extras: { where: sql`"failedAt" IS NULL` },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'match_requests',
        foreignKey: {
          name: 'match_requests_jobId_fkey',
          columns: ['jobId'],
          references: {
            schema: 'public',
            table: 'normalized_jobs',
            columns: ['id'],
          },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'match_requests',
        foreignKey: {
          name: 'match_requests_profileId_fkey',
          columns: ['profileId'],
          references: { schema: 'public', table: 'profiles', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'match_requests',
      }),
      rawSql({
        id: 'functions.match_requests',
        invariantId: 'match-requests',
        label:
          'match_requests functions, triggers, stale facts and old matches',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'match_requests',
          },
        },
        precheck: [],
        execute: [
          { description: 'job_in_match_set', sql: matchSet },
          { description: 'job_places_key', sql: placesKey },
          { description: 'request_match', sql: requestMatch },
          {
            description: 'normalized_jobs_input_version and its trigger',
            sql: inputVersion,
          },
          {
            description: 'normalized_jobs_request_match and its trigger',
            sql: jobRequests,
          },
          {
            description: 'profiles_request_match and its trigger',
            sql: profileRequests,
          },
          {
            description: 'users_request_match and its trigger',
            sql: userRequests,
          },
          {
            description: 'delete matches of merged and archived jobs',
            sql: inactiveMatches,
          },
          { description: 'mark stale job facts', sql: staleFacts },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
