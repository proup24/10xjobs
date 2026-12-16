/**
 * How many listings the role fold rule would merge. Read-only: it only runs
 * SELECTs.
 *
 *   pnpm --filter @xjobs/xjobs db:role-folds -- --days 14
 *
 * Reads the current normalized record of every source of the active
 * `kind = 'job'` jobs first seen in the last N days (default 14) and prints
 * the jobs now and after folding, the biggest merged groups, and same-title
 * roles the rule still keeps apart (with the words that differ).
 * Refuses a remote database unless `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { parseArgs } from 'node:util';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import { createDatabaseClient } from 'src/database';
import { normalizedRecordSchema } from 'src/modules/ingest/normalize/record';
import type { FoldSource } from 'src/modules/ingest/normalize/role-fold';
import { foldReport, type FoldMeta } from './role-folds/logic';

function parseDays(value: string | undefined): number {
  const days = Number(value ?? '14');
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error('--days needs a positive whole number');
  }
  return days;
}

async function main(): Promise<void> {
  const logger = new Logger('RoleFolds');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const { values } = parseArgs({
    // pnpm forwards a literal `--` separator.
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: { days: { type: 'string' } },
  });
  const days = parseDays(values.days);
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(env), logger);
  try {
    const { raw } = db;
    const rows = await db.query(
      raw.sql`SELECT s."rawItemId"::text AS "rawItemId", j.id::text AS "jobId",
          v."jobKey" AS "jobKey", v.record AS record
        FROM normalized_jobs j
        JOIN normalized_job_sources s ON s."jobId" = j.id
        JOIN normalized_versions v ON v.id = s."normalizedVersionId"
        WHERE j.kind = 'job' AND j.status = 'active'
          AND j."firstSeenAt" >= now() - make_interval(days => ${days}::int)
          AND v.status = 'valid'`
        .returnsRow({
          rawItemId: 'pg/text@1',
          jobId: 'pg/text@1',
          jobKey: 'pg/text@1',
          record: 'pg/jsonb@1',
        })
        .build(),
    );
    const sources: FoldSource[] = [];
    const meta = new Map<string, FoldMeta>();
    let unreadable = 0;
    for (const row of rows) {
      const parsed = normalizedRecordSchema.safeParse(row.record);
      if (!parsed.success || parsed.data.kind !== 'job') {
        unreadable += 1;
        continue;
      }
      const rawItemId = String(row.rawItemId);
      sources.push({
        rawItemId,
        jobKey: String(row.jobKey),
        record: parsed.data,
      });
      meta.set(rawItemId, {
        jobId: String(row.jobId),
        location: parsed.data.location,
      });
    }
    const report = foldReport(sources, meta);
    console.log(`Role folds: jobs first seen in the last ${days} days`);
    console.log(
      `sources ${report.sources} (unreadable ${unreadable}), jobs now ${report.jobsNow}, jobs after ${report.jobsAfter}, merged groups ${report.groups}`,
    );
    console.log('\nLargest groups');
    console.table(report.largest);
    console.log('\nSame company and title, still split');
    console.table(report.stillSplit.slice(0, 50));
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
