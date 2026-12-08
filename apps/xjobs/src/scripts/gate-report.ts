/**
 * Read-only shadow report of the relevance gate (AI slice 01): over the listings and
 * posts first seen in the last `--days` (at most 30), how many Claude calls a cutoff
 * would save and which qualified or review jobs it would lose. Nothing reads it to
 * skip anything.
 *
 *   pnpm --filter @xjobs/xjobs db:gate-report -- [--days 30] [--model <name>] [--margin 0.05]
 *
 * Each job is judged as of its first-seen time; see the printed header. Exits 1 when
 * any job is lost. Refuses a remote database unless `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import { createDatabaseClient, type DatabaseService } from 'src/database';
import { EMBED_CONFIG } from 'src/modules/embeddings/config/embeddings.config';
import { DEFAULT_MODEL } from 'src/modules/embeddings/models/models';
import {
  buildGateReport,
  type KindCounts,
  type ReportInput,
} from 'src/modules/embeddings/report/report';
import { GateReportRepository } from 'src/modules/embeddings/report/report.repository';
import { envModel, parseGateArgs } from './gate-args';

const USAGE =
  'usage: db:gate-report -- [--days 30] [--model <name>] [--margin 0.05]';
const MB = 1024 * 1024;

/** Bytes of the loaded vectors. */
function vectorBytes(input: ReportInput): number {
  let bytes = 0;
  for (const j of [...input.jobs, ...input.historyJobs]) {
    bytes += j.vector.byteLength;
    for (const c of j.chunks) bytes += c.byteLength;
  }
  return bytes;
}

const round = (n: number | null) => (n === null ? null : Number(n.toFixed(4)));

const kindRow = (kind: string, c: KindCounts) => ({
  kind,
  scored: c.scored,
  'no cutoff': c.noCutoff,
  'would skip': c.wouldSkip,
  // The prefilter already skipped some: no Claude call to save on those.
  'calls saved': c.callsSaved,
  lost: c.lost,
});

async function main(): Promise<void> {
  const logger = new Logger('GateReport');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const databaseEnv = loadDatabaseEnvironment();
  let args;
  try {
    args = parseGateArgs(
      process.argv.slice(2),
      envModel(process.env, DEFAULT_MODEL),
      ['--margin'],
    );
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    logger.error(USAGE);
    process.exit(1);
  }
  assertLocalDatabase({ DATABASE_URL: databaseEnv.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(databaseEnv), logger);
  let lost = 0;
  try {
    const since = new Date(Date.now() - args.days * 86_400_000);
    const repository = new GateReportRepository({ db } as DatabaseService);
    const input = await repository.loadInput(args.model, since);
    const unembedded = await repository.countBackfill(args.model, since);
    const report = buildGateReport(input, {
      margin: args.margin,
      minHistory: EMBED_CONFIG.minHistory,
      historyPerProfile: EMBED_CONFIG.historyPerProfile,
    });
    lost = report.total.lost;

    const bytes = vectorBytes(input);
    const vectorJobs = input.jobs.length + input.historyJobs.length;
    console.log(
      [
        `Gate report · ${args.model} · jobs first seen since ${since.toISOString()} (${args.days} days) · margin ${args.margin}`,
        `Each job is judged as of its first-seen time T: each profile's history (B), its`,
        `scores and the ${EMBED_CONFIG.minHistory}-job minimum use only verdicts decided before T, never the job`,
        `itself, and each history job is scored without itself among its neighbours.`,
        `Limitation: the profile-text score (A) uses each profile's current vector; old profile`,
        `vectors are not kept, so A is not as of T.`,
        `Loaded ${input.jobs.length} jobs, ${input.historyJobs.length} earlier history listings, ` +
          `${input.verdicts.length} history verdicts, ${input.profiles.length} published profiles.`,
        `Not scored: ${unembedded} jobs first seen in the window have no job vector for ` +
          `${args.model}` +
          (unembedded > 0
            ? ` (run db:embed-backfill -- --days ${args.days} --model ${args.model}).`
            : '.'),
        `History verdicts with no vector (left out of every B): ${report.historyWithoutVector}.`,
        `Vectors in memory: ${(bytes / MB).toFixed(1)} MB` +
          (vectorJobs > 0
            ? ` (about ${(((bytes / vectorJobs) * 10_000) / MB).toFixed(0)} MB per 10k jobs)`
            : ' (about 90 MB per 10k jobs at 5 chunks a job)'),
      ].join('\n'),
    );

    console.log('\n== Jobs ==');
    console.table([
      kindRow('listings', report.byKind.job),
      kindRow('posts', report.byKind.post),
      kindRow('total', report.total),
    ]);

    console.log('\n== Lost jobs (the bar is zero) ==');
    if (report.lostJobs.length === 0) console.log('(no rows)');
    else
      console.table(
        report.lostJobs.map((j) => ({
          job: j.jobId,
          kind: j.kind,
          'best score': round(j.bestScore),
          'best profile': j.bestProfileId,
          text: round(j.textScore),
          history: round(j.historyScore),
        })),
      );

    console.log('\n== Profiles (history and cutoff as of now) ==');
    if (report.profiles.length === 0) console.log('(no rows)');
    else
      console.table(
        report.profiles.map((p) => ({
          profile: p.profileId,
          'history size': p.historySize,
          cutoff: round(p.cutoff),
          'would skip': p.wouldSkip,
        })),
      );
  } finally {
    await db.close();
  }
  if (lost > 0) process.exit(1);
}

main().catch((error: unknown) => {
  Logger.error(
    error instanceof Error ? error.message : String(error),
    undefined,
    'GateReport',
  );
  process.exit(1);
});
