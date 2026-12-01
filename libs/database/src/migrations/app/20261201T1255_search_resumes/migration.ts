#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0fa64049620b34a6c608ed02ffe2855f7c32debb776607dd5f4c3ea06fc13ad6/contract';
import endContract from '../../snapshots/0fa64049620b34a6c608ed02ffe2855f7c32debb776607dd5f4c3ea06fc13ad6/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/8b9944c4dd2a8686ddc968afd267b8e53dee91a6ee36130d454fe0c74bff21c1/contract';
import startContract from '../../snapshots/8b9944c4dd2a8686ddc968afd267b8e53dee91a6ee36130d454fe0c74bff21c1/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  primaryKey,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and the three of this migration (search-resumes-no-grants, search-resumes-backfill,
// search-resumes-bump).
// users."searchesResumedAt" becomes search_resumes, one row per (user, scope). Behaviour is
// unchanged for now: every writer writes all three scopes and every reader takes any scope.
// bump_profile_match_version is the latest definition (20261130T0858_channel_switches) with its
// two resume writes replaced; the column drops last.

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
        INSERT INTO public.search_resumes ("userId", scope, "resumedAt")
          SELECT NEW."userId", s.scope, now() FROM unnest(ARRAY['board','indeed','posts']) AS s(scope)
          ON CONFLICT ("userId", scope) DO UPDATE
            SET "resumedAt" = GREATEST(public.search_resumes."resumedAt", EXCLUDED."resumedAt");
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- profile_skills, AFTER each row: OLD is null on insert, NEW on delete.
  UPDATE public.profiles SET "matchVersion" = "matchVersion" + 1
    WHERE id IN (OLD."profileId", NEW."profileId");
  INSERT INTO public.search_resumes ("userId", scope, "resumedAt")
    SELECT u."userId", s.scope, now()
      FROM (SELECT DISTINCT p."userId" FROM public.profiles p
             WHERE p.id IN (OLD."profileId", NEW."profileId") AND p.state = 'published') u
      CROSS JOIN unnest(ARRAY['board','indeed','posts']) AS s(scope)
    ON CONFLICT ("userId", scope) DO UPDATE
      SET "resumedAt" = GREATEST(public.search_resumes."resumedAt", EXCLUDED."resumedAt");
  RETURN NULL;
END $$;`;

// Engine-only: RLS on, no policies, no grants (as email_runtime).
const revokeClientGrants = `REVOKE ALL ON public.search_resumes FROM anon, authenticated;`;

const backfill = `INSERT INTO public.search_resumes ("userId", scope, "resumedAt")
  SELECT u.id, s.scope, u."searchesResumedAt"
    FROM public.users u
    CROSS JOIN unnest(ARRAY['board','indeed','posts']) AS s(scope)
   WHERE u."searchesResumedAt" IS NOT NULL;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'search_resumes',
        columns: [
          col('resumedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('scope', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('userId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
        ],
        constraints: [
          primaryKey(['userId', 'scope']),
          checkExpression(
            'search_resumes_scope_5449c3d9',
            sql`scope IN ('board','indeed','posts')`,
          ),
        ],
      }),
      this.createIndex({
        schema: 'public',
        table: 'search_resumes',
        index: 'search_resumes_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'search_resumes',
        foreignKey: {
          name: 'search_resumes_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'search_resumes',
      }),
      rawSql({
        id: 'grants.search_resumes',
        invariantId: 'search-resumes-no-grants',
        label: 'search_resumes is engine-only: no client grants',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'search_resumes',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'revoke anon and authenticated grants',
            sql: revokeClientGrants,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'data.search_resumes_backfill',
        invariantId: 'search-resumes-backfill',
        label: 'copy searchesResumedAt into all three scopes',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'search_resumes',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'copy users.searchesResumedAt into search_resumes',
            sql: backfill,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.search_resumes_bump',
        invariantId: 'search-resumes-bump',
        label: 'bump_profile_match_version writes search_resumes',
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
        ],
        postcheck: [],
      }),
      this.dropColumn({
        schema: 'public',
        table: 'users',
        column: 'searchesResumedAt',
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
