/**
 * Exports the LinkedIn job board's runs, batches, sightings and per-job facts
 * for a window to JSON files, before data retention deletes the sightings.
 * Read-only: it runs SELECTs only.
 *
 *   pnpm --filter @xjobs/xjobs db:hourly-export -- [--from 2026-11-16] [--to 2026-12-05] [--out tmp/hourly-export]
 *
 * The window is by run start, `--from` inclusive and `--to` exclusive, in UTC.
 * Writes runs.json, batches.json, sightings.json and jobs.json under `--out`.
 * Refuses a remote database unless `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import { createDatabaseClient } from 'src/database';
import {
  HOURLY_EXPORT_USAGE,
  parseHourlyExportArgs,
  toExport,
  type JobRow,
} from './hourly-export-sql';

async function main(): Promise<void> {
  const logger = new Logger('HourlyExport');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  let args;
  try {
    args = parseHourlyExportArgs(process.argv.slice(2));
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${HOURLY_EXPORT_USAGE}`,
    );
  }
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(env), logger);
  try {
    const { raw } = db;
    const text = 'pg/text@1';
    const json = 'pg/jsonb@1';
    const date = 'pg/timestamptz-date@1';
    const from = args.from;
    const to = args.to;

    const runs = await db.query(
      raw.sql`SELECT to_jsonb(r) AS row
        FROM search_segment_runs r
        WHERE r.channel = 'LINKEDIN_JOB_BOARD'
          AND r."startedAt" >= ${from}::timestamp AT TIME ZONE 'UTC'
          AND r."startedAt" < ${to}::timestamp AT TIME ZONE 'UTC'
        ORDER BY r."startedAt", r.id`
        .returnsRow({ row: json })
        .build(),
    );
    const batches = await db.query(
      raw.sql`SELECT to_jsonb(b) AS row
        FROM collection_batches b
        JOIN search_segment_runs r ON r.id = b."segmentRunId"
        WHERE r.channel = 'LINKEDIN_JOB_BOARD'
          AND r."startedAt" >= ${from}::timestamp AT TIME ZONE 'UTC'
          AND r."startedAt" < ${to}::timestamp AT TIME ZONE 'UTC'
        ORDER BY b."observedAt", b.id`
        .returnsRow({ row: json })
        .build(),
    );
    const sightings = await db.query(
      raw.sql`SELECT s."batchId"::text AS "batchId",
          s."rawItemId"::text AS "rawItemId", s."queryId"::text AS "queryId",
          s.rank AS rank, s."observedAt" AS "observedAt"
        FROM raw_item_sightings s
        JOIN collection_batches b ON b.id = s."batchId"
        JOIN search_segment_runs r ON r.id = b."segmentRunId"
        WHERE r.channel = 'LINKEDIN_JOB_BOARD'
          AND r."startedAt" >= ${from}::timestamp AT TIME ZONE 'UTC'
          AND r."startedAt" < ${to}::timestamp AT TIME ZONE 'UTC'
        ORDER BY s."observedAt", s."batchId", s."rawItemId"`
        .returnsRow({
          batchId: text,
          rawItemId: text,
          queryId: text,
          rank: 'pg/int4@1',
          observedAt: date,
        })
        .build(),
    );
    // One row per sighted raw item; a raw item that fed several jobs (a merge)
    // takes the job that was not merged away, then the oldest.
    const jobRows = (await db.query(
      raw.sql`SELECT i.id::text AS "rawItemId", i."sourceKey" AS "sourceKey",
          i."firstSeenAt" AS "rawFirstSeenAt", j.id::text AS "jobId",
          j."firstSeenAt" AS "jobFirstSeenAt", j."postedAt" AS "normalizedPostedAt",
          v.payload->>'postedDate' AS "payloadPostedDate"
        FROM raw_items i
        LEFT JOIN raw_item_versions v ON v.id = i."latestVersionId"
        LEFT JOIN LATERAL (
          SELECT nj.id, nj."firstSeenAt", nj."postedAt"
          FROM normalized_job_sources ns
          JOIN normalized_jobs nj ON nj.id = ns."jobId"
          WHERE ns."rawItemId" = i.id
          ORDER BY (nj."mergedIntoId" IS NULL) DESC, nj."firstSeenAt", nj.id
          LIMIT 1
        ) j ON true
        WHERE i.id IN (
          SELECT s."rawItemId"
          FROM raw_item_sightings s
          JOIN collection_batches b ON b.id = s."batchId"
          JOIN search_segment_runs r ON r.id = b."segmentRunId"
          WHERE r.channel = 'LINKEDIN_JOB_BOARD'
            AND r."startedAt" >= ${from}::timestamp AT TIME ZONE 'UTC'
            AND r."startedAt" < ${to}::timestamp AT TIME ZONE 'UTC')
        ORDER BY i."firstSeenAt", i.id`
        .returnsRow({
          rawItemId: text,
          sourceKey: text,
          rawFirstSeenAt: date,
          jobId: text,
          jobFirstSeenAt: date,
          normalizedPostedAt: date,
          payloadPostedDate: text,
        })
        .build(),
    )) as JobRow[];
    const matches = (await db.query(
      raw.sql`SELECT m."jobId"::text AS "jobId", m.outcome AS outcome
        FROM job_matches m
        WHERE m.outcome IN ('qualified', 'review')
          AND m."jobId" IN (
            SELECT ns."jobId"
            FROM raw_item_sightings s
            JOIN collection_batches b ON b.id = s."batchId"
            JOIN search_segment_runs r ON r.id = b."segmentRunId"
            JOIN normalized_job_sources ns ON ns."rawItemId" = s."rawItemId"
            WHERE r.channel = 'LINKEDIN_JOB_BOARD'
              AND r."startedAt" >= ${from}::timestamp AT TIME ZONE 'UTC'
              AND r."startedAt" < ${to}::timestamp AT TIME ZONE 'UTC')`
        .returnsRow({ jobId: text, outcome: text })
        .build(),
    )) as { jobId: string; outcome: string }[];

    const out = toExport({
      runs: runs.map((r) => r.row),
      batches: batches.map((r) => r.row),
      sightings,
      jobs: jobRows,
      matches,
    });
    mkdirSync(args.out, { recursive: true });
    for (const [name, rows] of Object.entries(out)) {
      writeFileSync(
        join(args.out, `${name}.json`),
        `${JSON.stringify(rows, null, 2)}\n`,
      );
      logger.log(`Wrote ${rows.length} rows to ${join(args.out, name)}.json`);
    }
  } finally {
    await db.close();
  }
}

if (process.argv[1]?.endsWith('hourly-export.ts'))
  main().catch((error: unknown) => {
    Logger.error(
      error instanceof Error ? error.message : String(error),
      undefined,
      'HourlyExport',
    );
    process.exit(1);
  });
