/**
 * Compares the stored posting languages with the current detector on the same text, for
 * the merge gate of a detector change. Read-only: it runs SELECTs only.
 *
 *   pnpm --filter @xjobs/xjobs db:language-compare -- [--days <n>] [--out <dir>]
 *
 * Reads listings and post roles whose facts are older than FACTS_VERSION, were updated in
 * the last n days (default 14) and were built from the job's current text, detects their
 * description again, and prints how many changed, grouped by `<kind>: <stored> → <detected>`.
 * Writes up to 20 samples per group to `<out>/<group>.json` and the counts to
 * `<out>/summary.json` (default `tmp/language-compare`). Run it before merging, while the
 * database still holds the old facts. Refuses a remote database unless
 * `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import { createDatabaseClient } from 'src/database';
import { FACTS_VERSION } from 'src/modules/facts/config/facts.config';
import type { PostingLanguages } from 'src/modules/facts/rules/posting-language';
import {
  compareLanguages,
  type CompareRow,
  LANGUAGE_COMPARE_USAGE,
  parseLanguageCompareArgs,
} from './language-compare-report';

const PAGE = 500;
/** Before every uuid, so the first page starts at the beginning. */
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

function json<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

/** A file name for a group key: `post_role: fr+en → not confident` → `post_role-fr+en-to-not-confident`. */
function slug(key: string): string {
  return key
    .replace(/→/g, 'to')
    .replace(/[^\p{L}\p{N}+_]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

async function main(): Promise<void> {
  const logger = new Logger('LanguageCompare');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  let args;
  try {
    args = parseLanguageCompareArgs(process.argv.slice(2));
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${LANGUAGE_COMPARE_USAGE}`,
    );
  }
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(env), logger);
  try {
    const { raw } = db;
    const text = 'pg/text@1';
    const rows: CompareRow[] = [];
    let after = FIRST_ID;
    for (;;) {
      const page = (await db.query(
        raw.sql`SELECT f."jobId", n.kind, n."descriptionText" AS text,
            f.facts->'postingLanguages' AS stored
          FROM job_facts f JOIN normalized_jobs n ON n.id = f."jobId"
          WHERE n.kind IN ('job', 'post_role')
            AND f."factsVersion" < ${FACTS_VERSION}::int
            AND f."inputVersion" = n."factsInputVersion"
            AND f."updatedAt" >= now() - make_interval(days => ${args.days}::int)
            AND f."jobId" > ${after}::uuid
          ORDER BY f."jobId"
          LIMIT ${PAGE}::int`
          .returnsRow({
            jobId: 'pg/uuid@1',
            kind: text,
            text,
            stored: 'pg/jsonb@1',
          })
          .build(),
      )) as {
        jobId: string;
        kind: string;
        text: string | null;
        stored: unknown;
      }[];
      for (const row of page)
        rows.push({
          jobId: String(row.jobId),
          kind: row.kind as CompareRow['kind'],
          // A null description reads as '', as combine.ts does.
          text: row.text ?? '',
          stored: json<PostingLanguages>(row.stored),
        });
      if (page.length < PAGE) break;
      after = String(page[page.length - 1].jobId);
    }

    const report = compareLanguages(rows);
    mkdirSync(args.out, { recursive: true });
    for (const group of report.groups)
      writeFileSync(
        join(args.out, `${slug(group.key)}.json`),
        `${JSON.stringify(
          group.samples.map((s) => ({
            jobId: s.jobId,
            kind: s.kind,
            stored: s.stored,
            detected: s.detected,
            text: s.text,
          })),
          null,
          2,
        )}\n`,
      );
    writeFileSync(
      join(args.out, 'summary.json'),
      `${JSON.stringify(
        {
          days: args.days,
          factsVersion: FACTS_VERSION,
          compared: report.compared,
          unchanged: report.unchanged,
          groups: report.groups.map((g) => ({
            key: g.key,
            count: g.count,
            file: `${slug(g.key)}.json`,
          })),
        },
        null,
        2,
      )}\n`,
    );
    const lines = [
      `compared ${report.compared}, unchanged ${report.unchanged}`,
      ...report.groups.map((g) => `${String(g.count).padStart(7)}  ${g.key}`),
      `samples in ${args.out}`,
    ];
    console.log(lines.join('\n'));
  } finally {
    await db.close();
  }
}

if (process.argv[1]?.endsWith('language-compare.ts'))
  main().catch((error: unknown) => {
    Logger.error(
      error instanceof Error ? error.message : String(error),
      undefined,
      'LanguageCompare',
    );
    process.exit(1);
  });
