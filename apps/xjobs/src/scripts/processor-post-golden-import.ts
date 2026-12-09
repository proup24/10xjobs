/**
 * Builds `modules/processor/golden/posts/cases.json` from the labelled post
 * sample:
 *
 *   pnpm --filter @xjobs/xjobs processor:post-golden-import
 *
 * Each payload goes through the ingest posts mapper's own detail builder, so
 * Extract sees what production sees. Posts the drop rules would stop are kept,
 * since they test Extract too. Roles stay empty until the label session.
 * This was the one-off first import. The owner's labels, roles and rulings
 * since then live only in `cases.json` (the verdict map below is the first
 * import's, out of date), so the script refuses to overwrite an existing file
 * unless `--force` is passed: a forced re-run erases every review.
 *
 * Adding posts from the database (read-only SELECTs; a remote database needs
 * `XJOBS_ALLOW_REMOTE_DB=1`):
 *
 *   pnpm --filter @xjobs/xjobs processor:post-golden-import -- --add <postJobId> [--add <postJobId> ...]
 *
 * looks up each post job's raw item, builds its sources with the same detail
 * builder, and appends an unreviewed hiring case with no roles at the end of
 * `cases.json` (case numbers stay), unless the raw item is already there.
 * Existing cases are never rewritten. The file is written as plain JSON:
 * run prettier on it afterwards.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import { createDatabaseClient } from 'src/database';
import { cleanPostText } from 'src/modules/ingest/normalize/posts/clean';
import { readPostPayload } from 'src/modules/ingest/normalize/posts/payload';
import { postDetailOf } from 'src/modules/ingest/normalize/mappers/linkedin-post.mapper';
import { httpUrl } from 'src/modules/ingest/normalize/linkedin';
import sample from 'src/modules/ingest/normalize/posts/sample/sample.json';
import {
  POST_GOLDEN_FILE,
  type PostGoldenCase,
} from 'src/modules/processor/golden/posts/golden-posts';

type Entry = {
  rawItemId: string;
  payload: Record<string, unknown>;
  label: 'hiring' | 'not_hiring' | 'unsure';
  note: string;
};

type Verdict = PostGoldenCase['verdict'];

/** Owner-noted rows: the verdict each owner note supports (reviewed). */
const OWNER: Record<number, Omit<Verdict, 'reviewed'>> = {
  11: { value: 'junk', reason: 'no_clear_employer' },
  13: { value: 'junk', reason: 'messaging_group' },
  16: { value: 'junk', reason: 'funnel' },
  32: { value: 'junk', reason: 'many_roles_across_companies' },
  63: { value: 'not_hiring', reason: 'job_digest' },
  81: { value: 'junk', reason: 'funnel' },
  86: { value: 'junk', reason: 'funnel' },
  105: { value: 'hiring', reason: 'hiring' },
  106: { value: 'junk', reason: 'no_clear_employer' },
  113: { value: 'hiring', reason: 'hiring' },
};

/** The reason a not-hiring pre-label note most plainly supports. */
function notHiringReason(note: string): string {
  // Bench-sales hotlists have no listed reason of their own.
  if (/bench sales|hotlist/i.test(note)) return 'other';
  if (
    /open to|opentowork|exploring|seeking|looking for|recherche d|candidate promo/i.test(
      note,
    )
  )
    return 'open_to_work';
  if (/digest|job-platform|job platform|aggregat/i.test(note))
    return 'job_digest';
  if (/course|training|bootcamp/i.test(note)) return 'course_or_training_ad';
  if (/advice|commentary|opinion|tips|reflection/i.test(note))
    return 'advice_or_commentary';
  return 'other';
}

function verdictOf(i: number, e: Entry): Verdict {
  const owner = OWNER[i];
  if (owner) return { ...owner, reviewed: true };
  if (e.note.startsWith('owner:'))
    throw new Error(`owner-noted row #${i} has no mapping`);
  if (e.label === 'hiring')
    return { value: 'hiring', reason: 'hiring', reviewed: false };
  if (e.label === 'not_hiring')
    return {
      value: 'not_hiring',
      reason: notHiringReason(e.note),
      reviewed: false,
    };
  throw new Error(`unsure row #${i} has no mapping`);
}

/** The post as Extract sees it, from one raw payload (`row` names it in errors). */
function sourcesOf(
  payload: Record<string, unknown>,
  row: string,
): PostGoldenCase['sources'] {
  const raw = readPostPayload(payload);
  const url = raw.url ? httpUrl(raw.url)?.toString() : null;
  if (!raw.id || !url) throw new Error(`${row} has no id or link`);
  const ownText = cleanPostText(raw.text ?? '');
  const originalText = raw.original
    ? cleanPostText(raw.original.text ?? '')
    : '';
  return [postDetailOf(raw, raw.id, url, ownText, originalText)];
}

/** One post job's raw item, as the database holds it. */
export interface AddedPost {
  jobId: string;
  rawItemId: string;
  payload: Record<string, unknown>;
}

/**
 * `cases` with an unreviewed hiring case appended for each post whose raw
 * item is not there yet; existing cases come back untouched, in order.
 */
export function appendPosts(
  cases: PostGoldenCase[],
  posts: AddedPost[],
): { cases: PostGoldenCase[]; added: string[]; skipped: string[] } {
  const seen = new Set(cases.map((c) => c.rawItemId));
  const out = [...cases];
  const added: string[] = [];
  const skipped: string[] = [];
  for (const p of posts) {
    if (seen.has(p.rawItemId)) {
      skipped.push(p.jobId);
      continue;
    }
    seen.add(p.rawItemId);
    out.push({
      rawItemId: p.rawItemId,
      sources: sourcesOf(p.payload, `post job ${p.jobId}`),
      verdict: { value: 'hiring', reason: 'hiring', reviewed: false },
      roles: [],
      note: `added from post job ${p.jobId}`,
    });
    added.push(p.jobId);
  }
  return { cases: out, added, skipped };
}

/** The post job ids after each `--add`. */
export function addArgs(argv: string[]): string[] {
  const ids: string[] = [];
  argv.forEach((arg, i) => {
    if (arg !== '--add') return;
    const id = argv[i + 1];
    if (!id || id.startsWith('--'))
      throw new Error('--add needs a post job id');
    ids.push(id);
  });
  return ids;
}

async function add(jobIds: string[]): Promise<void> {
  const logger = new Logger('PostGoldenImport');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(env), logger);
  const posts: AddedPost[] = [];
  try {
    const { raw } = db;
    for (const jobId of jobIds) {
      const rows = await db.query(
        raw.sql`SELECT i.id AS "rawItemId", v.payload AS payload
          FROM normalized_jobs j
          JOIN normalized_job_sources s ON s."jobId" = j.id
          JOIN raw_items i ON i.id = s."rawItemId"
          JOIN raw_item_versions v ON v.id = i."latestVersionId"
          WHERE j.id = ${jobId}::uuid AND j.kind = 'post'`
          .returnsRow({ rawItemId: 'pg/uuid@1', payload: 'pg/jsonb@1' })
          .build(),
      );
      if (rows.length !== 1)
        throw new Error(
          `post job ${jobId} has ${rows.length} raw items (want exactly 1; is it a post job still on this database?)`,
        );
      posts.push({
        jobId,
        rawItemId: String(rows[0].rawItemId),
        payload: rows[0].payload as Record<string, unknown>,
      });
    }
  } finally {
    await db.close();
  }
  const existing = JSON.parse(
    readFileSync(POST_GOLDEN_FILE, 'utf8'),
  ) as PostGoldenCase[];
  const { cases, added, skipped } = appendPosts(existing, posts);
  writeFileSync(POST_GOLDEN_FILE, `${JSON.stringify(cases, null, 2)}\n`);
  logger.log(
    `added ${added.length} cases (now ${cases.length}); already there: ${skipped.join(', ') || 'none'}`,
  );
}

function main(): void {
  if (existsSync(POST_GOLDEN_FILE) && !process.argv.includes('--force'))
    throw new Error(
      `${POST_GOLDEN_FILE} exists and holds the reviewed labels; re-running replaces them with the sample's pre-labels. Pass --force to overwrite.`,
    );
  const cases: PostGoldenCase[] = (sample as Entry[]).map((e, i) => ({
    rawItemId: e.rawItemId,
    sources: sourcesOf(e.payload, `row #${i}`),
    verdict: verdictOf(i, e),
    roles: [],
    note: e.note,
  }));
  writeFileSync(POST_GOLDEN_FILE, `${JSON.stringify(cases, null, 2)}\n`);
  console.log(`wrote ${cases.length} cases to ${POST_GOLDEN_FILE}`);
}

if (process.argv[1]?.endsWith('processor-post-golden-import.ts')) {
  const ids = addArgs(process.argv.slice(2));
  if (ids.length === 0) main();
  else
    add(ids).catch((error: unknown) => {
      Logger.error(
        error instanceof Error ? error.message : String(error),
        undefined,
        'PostGoldenImport',
      );
      process.exit(1);
    });
}
