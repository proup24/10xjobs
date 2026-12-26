#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/11477f0296cc5e8284f0f5c1384f583077402faf0d26d3197a732da6c8598a8c/contract';
import startContract from '../../snapshots/11477f0296cc5e8284f0f5c1384f583077402faf0d26d3197a732da6c8598a8c/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/b58a1d554a3db3d26c7cf83cb9797886feb7e47407d8322f76680c81a06d8df4/contract';
import endContract from '../../snapshots/b58a1d554a3db3d26c7cf83cb9797886feb7e47407d8322f76680c81a06d8df4/contract.json' with { type: 'json' };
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

// The match worker moves from the sweep to `match_requests`. First a lock (see lockJobs). After the
// planned operations, one raw operation:
// - request_match also sets "position": a line asked for again goes to the front.
// - match_requests is a small table with constant updates and deletes, so vacuum and analyze run
//   after a fixed number of changes, not a share of its rows.
// - A one-time fix: listings in a city added in the last 7 days get new facts.

// Engine writes lock a job first and `match_requests` second, through the triggers. Everything here
// runs in one transaction, so it takes the jobs first too, or it could deadlock with a running
// write. EXCLUSIVE, because the city fix at the end also waits for rows locked by SELECT FOR UPDATE.
// Plain reads go on.
const lockJobs = `LOCK TABLE public.normalized_jobs IN EXCLUSIVE MODE;`;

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
    ("id", "kind", "target", "jobId", "profileId", "reason", "priority", "position", "force")
  VALUES (
    gen_random_uuid(), p_kind, COALESCE(p_target::text, 'all'),
    CASE WHEN p_kind = 'job' THEN p_target END,
    CASE WHEN p_kind IN ('profile', 'searches') THEN p_target END,
    p_reason, p_priority, 0, p_force
  )
  ON CONFLICT ("kind", "target") DO UPDATE SET
    "seq" = r."seq" + 1,
    "priority" = LEAST(r."priority", excluded."priority"),
    "position" = LEAST(r."position", excluded."position"),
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

const autovacuum = String.raw`ALTER TABLE public.match_requests SET (
  autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);`;

// SQL cannot call foldPlaceName (facts/places/fold.ts), so this repeats it: NFD, no marks, lower
// case, hyphens and spaces to one space, trimmed. It removes Latin marks only (U+0300 to U+036F),
// not every Unicode mark. Raising the input counter makes the triggers ask for the job.
const newCityFacts = String.raw`WITH fresh AS (
  SELECT "countryCode", btrim(regexp_replace(lower(regexp_replace(
           normalize(name, NFD), '[\u0300-\u036f]', '', 'g')), '[\s-]+', ' ', 'g')) AS folded
    FROM public.cities WHERE "firstSeenAt" >= now() - interval '7 days'
), affected AS MATERIALIZED (
  SELECT j.id FROM public.normalized_jobs j
   WHERE j.kind = 'job' AND j.city IS NOT NULL AND public.job_in_match_set(j)
     AND EXISTS (SELECT 1 FROM fresh f WHERE f."countryCode" = j."countryCode"
       AND f.folded = btrim(regexp_replace(lower(regexp_replace(
             normalize(j.city, NFD), '[\u0300-\u036f]', '', 'g')), '[\s-]+', ' ', 'g')))
   ORDER BY j.id FOR NO KEY UPDATE OF j
)
UPDATE public.normalized_jobs n SET "factsInputVersion" = n."factsInputVersion" + 1
  FROM affected a WHERE n.id = a.id;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'lock.match_requests_worker_jobs',
        label: 'Lock normalized_jobs before match_requests',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'normalized_jobs',
          },
        },
        precheck: [],
        execute: [{ description: 'lock normalized_jobs', sql: lockJobs }],
        postcheck: [],
      }),
      this.dropIndex({
        schema: 'public',
        table: 'match_requests',
        index: 'match_requests_queue_1769ca81',
      }),
      this.createTable({
        schema: 'public',
        table: 'match_check_runs',
        columns: [
          col('clean', 'bool', { codecRef: { codecId: 'pg/bool@1' } }),
          col('counts', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('examples', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('finishedAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('id', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('kind', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('startedAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'match_check_runs_kind_c17f8b17',
            sql`kind IN ('stale', 'recompute')`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'match_rules',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('factsVersion', 'int4', {
            notNull: true,
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('id', 'int4', {
            notNull: true,
            default: lit(1),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('matcherVersion', 'int4', {
            notNull: true,
            codecRef: { codecId: 'pg/int4@1' },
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
          checkExpression('match_rules_one_row_7faf435e', sql`id = 1`),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'match_requests',
        column: col('position', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.createIndex({
        schema: 'public',
        table: 'match_check_runs',
        index: 'match_check_runs_startedAt_idx_cac56236',
        columns: ['startedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'match_requests',
        index: 'match_requests_queue_8a1adbec',
        columns: ['priority', 'position', 'createdAt'],
        extras: { where: sql`"failedAt" IS NULL` },
      }),
      this.createIndex({
        schema: 'public',
        table: 'normalized_jobs',
        index: 'normalized_jobs_country_city_ef626be1',
        columns: ['countryCode', 'city'],
        extras: { where: sql`kind = 'job' AND city IS NOT NULL` },
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'match_check_runs',
      }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'match_rules' }),
      rawSql({
        id: 'functions.match_requests_worker',
        invariantId: 'match-requests-worker',
        label: 'request_match position, autovacuum and new city facts',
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
          { description: 'request_match', sql: requestMatch },
          { description: 'match_requests autovacuum', sql: autovacuum },
          {
            description: 'new facts for listings in newly added cities',
            sql: newCityFacts,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
