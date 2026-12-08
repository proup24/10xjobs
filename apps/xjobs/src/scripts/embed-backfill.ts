/**
 * Embeds and scores the listings and posts first seen in the last `--days` (at most
 * 30) that have no job vector for the model, oldest first, so the shadow report has
 * history from day one. Profiles are embedded first. Each model's rows sit side by
 * side, so the four models can be compared:
 *
 *   pnpm --filter @xjobs/xjobs db:embed-backfill -- [--days 30] [--model <name>] [--dry-run]
 *
 * The model defaults to `EMBED_MODEL`; it runs locally and is downloaded to
 * `EMBED_MODEL_CACHE_DIR` on first use. A job that fails is logged and counted; the
 * exit code is then 1. Refuses a remote database unless `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import { loadDatabaseEnvironment, toDatabaseConfig } from 'src/config';
import { createDatabaseClient, type DatabaseService } from 'src/database';
import { DEFAULT_MODEL } from 'src/modules/embeddings/models/models';
import { TransformersEmbedder } from 'src/modules/embeddings/models/transformers.embedder';
import { GateReportRepository } from 'src/modules/embeddings/report/report.repository';
import { PrismaEmbeddingsRepository } from 'src/modules/embeddings/repositories/embeddings.repository';
import {
  type EmbedOutcome,
  EmbedService,
} from 'src/modules/embeddings/services/embed.service';
import { envModel, parseGateArgs } from './gate-args';

const USAGE =
  'usage: db:embed-backfill -- [--days 30] [--model <name>] [--dry-run]';
const PROGRESS_EVERY = 100;

async function main(): Promise<void> {
  const logger = new Logger('EmbedBackfill');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const databaseEnv = loadDatabaseEnvironment();
  let args;
  try {
    args = parseGateArgs(
      process.argv.slice(2),
      envModel(process.env, DEFAULT_MODEL),
      ['--dry-run'],
    );
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    logger.error(USAGE);
    process.exit(1);
  }
  assertLocalDatabase({ DATABASE_URL: databaseEnv.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(databaseEnv), logger);
  let failed = 0;
  try {
    const database = { db } as DatabaseService;
    const since = new Date(Date.now() - args.days * 86_400_000);
    const ids = await new GateReportRepository(database).listBackfill(
      args.model,
      since,
    );
    logger.log(
      `${ids.length} jobs first seen in the last ${args.days} days have no ${args.model} vector`,
    );
    if (args.dryRun) return;

    const loadStart = Date.now();
    const embedder = await TransformersEmbedder.load(
      args.model,
      process.env.EMBED_MODEL_CACHE_DIR || undefined,
    );
    logger.log(`Loaded ${args.model} in ${seconds(Date.now() - loadStart)}`);
    const service = new EmbedService(
      new PrismaEmbeddingsRepository(database),
      embedder,
    );
    logger.log(`Embedded ${await service.refreshProfiles()} profiles`);

    const outcomes: Record<EmbedOutcome, number> = {
      embedded: 0,
      unchanged: 0,
      out_of_scope: 0,
    };
    const start = Date.now();
    for (const [i, id] of ids.entries()) {
      try {
        outcomes[await service.embedJob(id)] += 1;
      } catch (error) {
        failed += 1;
        logger.warn(
          `Job ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if ((i + 1) % PROGRESS_EVERY === 0)
        logger.log(
          `${i + 1}/${ids.length} · ${perMinute(i + 1, Date.now() - start)} jobs/min`,
        );
    }
    const elapsed = Date.now() - start;
    const done = ids.length - failed;
    logger.log(
      `Done ${done} jobs (embedded ${outcomes.embedded}, unchanged ${outcomes.unchanged}, ` +
        `out of scope ${outcomes.out_of_scope}, failed ${failed}) in ${seconds(elapsed)} · ` +
        `${perMinute(done, elapsed)} jobs/min`,
    );
  } finally {
    await db.close();
  }
  if (failed > 0) process.exit(1);
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const perMinute = (n: number, ms: number) =>
  ms > 0 ? ((n * 60_000) / ms).toFixed(1) : '–';

main().catch((error: unknown) => {
  Logger.error(
    error instanceof Error ? error.message : String(error),
    undefined,
    'EmbedBackfill',
  );
  process.exit(1);
});
