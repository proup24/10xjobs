/**
 * Checks that no stored match decision is out of date or wrong without an
 * explanation. Runs in one READ ONLY transaction.
 *
 *   pnpm --filter @xjobs/xjobs db:match-check -- [--recompute <n>]
 *
 * It lists the jobs that are out of date, and the merged or archived jobs with
 * matches left, that no open line of `match_requests` explains; the published
 * profiles whose searches are behind; and the failed lines. `--recompute <n>`
 * also decides n random jobs again in memory and compares them with what is
 * stored. Prints ids and field names only. Exits 1 when it finds anything but
 * differences that come from exchange rates, or when it was asked to decide jobs
 * again and could compare none. Refuses a remote database unless
 * `XJOBS_ALLOW_REMOTE_DB=1`.
 *
 * A post's age is read at the time of the run. A role decided just before its
 * post turned 30 days old would differ in `postAge`; a job is only checked while
 * seen within the last 7 days, which makes that very unlikely.
 *
 * It builds its services by hand, as `publish-drafts.ts` does.
 */
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import {
  createDatabaseClient,
  type DatabaseClient,
  type DatabaseService,
} from 'src/database';
import { PrismaPlaceVocabularyRepository } from 'src/modules/facts/places/place-vocabulary.repository';
import { PrismaFactsRepository } from 'src/modules/facts/repositories/facts.repository';
import { FactsService } from 'src/modules/facts/services/facts.service';
import { PrismaMatchCheckRepository } from 'src/modules/matcher/check/match-check.repository';
import {
  comparedNothing,
  isClean,
  MatchCheckService,
  type CheckReport,
} from 'src/modules/matcher/check/match-check.service';
import { inReadOnlyTransaction } from 'src/modules/matcher/check/read-only';
import { PrismaMatcherRepository } from 'src/modules/matcher/repositories/matcher.repository';
import { MatcherService } from 'src/modules/matcher/services/matcher.service';
import { PrismaRatesRepository } from 'src/modules/rates/rates.repository';
import { MATCH_CHECK_USAGE, parseMatchCheckArgs } from './match-check-args';

/** Findings printed per section; the summary has the totals. */
const MAX_LINES = 50;

const matcherRepository = (database: DatabaseService) =>
  new PrismaMatcherRepository(database, new PrismaRatesRepository(database));

/** A matcher that reads the time from `now` everywhere. */
export const createMatcher = (
  database: DatabaseService,
  now: () => Date,
): MatcherService => {
  const vocabulary = new PrismaPlaceVocabularyRepository(database);
  return new MatcherService(
    matcherRepository(database),
    new FactsService(new PrismaFactsRepository(database), vocabulary, now),
    vocabulary,
    () => now().getTime(),
  );
};

/** `now`: the time SQL's `now()` gives on `database`, so both agree on what has expired. */
export const createMatchCheck = (
  database: DatabaseService,
  now: Date,
): MatchCheckService =>
  new MatchCheckService(
    new PrismaMatchCheckRepository(database, matcherRepository(database)),
    () => createMatcher(database, () => now),
  );

export const checkMatches = (
  db: DatabaseClient,
  opts: { recompute: number },
): Promise<CheckReport> =>
  inReadOnlyTransaction(db, (database, now) =>
    createMatchCheck(database, now).run(opts),
  );

/** One line per finding, then the summary. */
export function formatReport(report: CheckReport): string[] {
  const { stale, searchesBehind, failed } = report;
  const rates = report.differences.filter((d) => d.kind === 'rates');
  const differences = report.differences.filter((d) => d.kind !== 'rates');
  const at = (d: { jobId: string; profileId: string | null }) =>
    `job=${d.jobId}${d.profileId === null ? '' : ` profile=${d.profileId}`}`;
  const sections = [
    stale.map((m) => `stale job=${m.jobId} test=${m.test}`),
    searchesBehind.map((id) => `searches behind profile=${id}`),
    // An error text may quote a posting or a profile, so it is not printed.
    failed.map(
      (l) =>
        `failed line kind=${l.kind} target=${l.target} (see match_requests."lastError")`,
    ),
    differences.map(
      (d) => `difference ${at(d)} kind=${d.kind} fields=${d.fields.join(',')}`,
    ),
    rates.map((d) => `exchange rates ${at(d)} fields=${d.fields.join(',')}`),
  ];
  const { asked, sampled, recomputed, dropped, notComputed } = report;
  const summary = [
    `${stale.length} stale`,
    `${searchesBehind.length} with searches behind`,
    `${failed.length} failed lines`,
    ...(asked > 0
      ? [
          `${differences.length} differences`,
          `${rates.length} more from exchange rates only`,
          recomputed === asked
            ? `recomputed ${recomputed} jobs`
            : `recomputed ${recomputed} of the ${asked} jobs asked for (${sampled} sampled, ${dropped} dropped because they changed during the run, ${notComputed} could not be computed)`,
        ]
      : []),
  ].join(', ');
  return [
    ...sections.flatMap((lines) =>
      lines.length > MAX_LINES
        ? [
            ...lines.slice(0, MAX_LINES),
            `... and ${lines.length - MAX_LINES} more`,
          ]
        : lines,
    ),
    ...(comparedNothing(report)
      ? [
          'no job was compared: the recompute check says nothing about the stored decisions',
        ]
      : []),
    `${isClean(report) ? 'Clean' : 'Not clean'}: ${summary}`,
  ];
}

async function main(): Promise<void> {
  const logger = new Logger('MatchCheck');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  let recompute;
  try {
    ({ recompute } = parseMatchCheckArgs(process.argv.slice(2)));
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    logger.error(MATCH_CHECK_USAGE);
    process.exit(1);
  }
  const databaseEnv = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: databaseEnv.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(databaseEnv), logger);
  try {
    const report = await checkMatches(db, { recompute });
    for (const line of formatReport(report)) logger.log(line);
    if (!isClean(report)) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

if (process.argv[1]?.endsWith('match-check.ts'))
  main().catch((error: unknown) => {
    Logger.error(
      error instanceof Error ? error.message : String(error),
      undefined,
      'MatchCheck',
    );
    process.exit(1);
  });
