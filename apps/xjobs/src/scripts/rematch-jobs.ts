/**
 * Asks for jobs to be decided again with `force`, so each is decided against
 * every published profile. Run after a rule change, after bumping
 * `MATCHER_VERSION`:
 *
 *   pnpm --filter @xjobs/xjobs db:rematch -- --all
 *   ... --days <n>
 *   ... --job <id> [--job <id> ...]
 *
 * `--all` is every matchable job; `--days <n>` (1–7) those first seen in the
 * last n days. Each job gets a line in `match_requests`, which the engine that
 * reads the table runs even if Redis loses the message, and a Redis message,
 * which any match worker runs. Opens the client and the queue directly, like
 * `reprocess-jobs.ts`. Refuses a remote database unless `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { Logger } from '@nestjs/common';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import {
  loadDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseConfig,
  type RedisConfig,
} from 'src/config';
import { redisEnvironmentSchema } from 'src/config/environment.validation';
import { createDatabaseClient, type DatabaseService } from 'src/database';
import { MatchQueue } from 'src/infrastructure/jobs/steps/match';
import { PrismaRatesRepository } from 'src/modules/rates/rates.repository';
import { PrismaMatcherRepository } from 'src/modules/matcher/repositories/matcher.repository';
import {
  AFTER_FRESH,
  type MatchRequestsRepository,
  PrismaMatchRequestsRepository,
} from 'src/modules/matcher/requests/match-requests.repository';
import { parseRematchArgs, REMATCH_USAGE } from './rematch-args';

/**
 * Writes a forced line for every job that exists, then sends the messages: a job whose message
 * is lost still has its line. The lines are logged before the messages, which wait forever when
 * Redis is unreachable.
 */
export async function rematch(
  jobIds: string[],
  deps: {
    requests: Pick<MatchRequestsRepository, 'requestJobs'>;
    queue: Pick<MatchQueue, 'enqueue'>;
    log: (message: string) => void;
  },
): Promise<void> {
  const lines = await deps.requests.requestJobs(jobIds, {
    reason: 'rematch',
    force: true,
    priority: AFTER_FRESH,
  });
  deps.log(
    `Wrote ${lines} match requests: the engine that reads the table runs them. Sending ${jobIds.length} Redis messages (without Redis this waits; Ctrl-C is safe)`,
  );
  for (const jobId of jobIds) await deps.queue.enqueue(jobId, { force: true });
  deps.log(`Enqueued ${jobIds.length} jobs`);
}

/** Loads the env files; throws on a remote database without the shell's opt-in. */
export function databaseConfig(): DatabaseConfig {
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  return toDatabaseConfig(env);
}

async function main(): Promise<void> {
  const logger = new Logger('Rematch');
  let selector;
  try {
    selector = parseRematchArgs(process.argv.slice(2));
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    logger.error(REMATCH_USAGE);
    process.exit(1);
  }
  const database = databaseConfig();
  const redis = redisEnvironmentSchema.parse(process.env);
  const settings: RedisConfig = {
    url: redis.REDIS_URL,
    cacheUrl: redis.REDIS_CACHE_URL,
    prefix: redis.REDIS_PREFIX,
    commandTimeoutMs: redis.REDIS_COMMAND_TIMEOUT_MS,
    cacheTtlSeconds: redis.CACHE_TTL_SECONDS,
    jobsConcurrency: redis.JOBS_CONCURRENCY,
  };
  const db = createDatabaseClient(database, logger);
  const queue = new MatchQueue(settings);
  try {
    const repo = new PrismaMatcherRepository(
      { db } as DatabaseService,
      new PrismaRatesRepository({ db } as DatabaseService),
    );
    const jobIds =
      'all' in selector
        ? await repo.listMatchableJobs()
        : 'days' in selector
          ? await repo.listMatchableJobs(selector.days)
          : selector.jobIds;
    await rematch(jobIds, {
      requests: new PrismaMatchRequestsRepository({ db } as DatabaseService),
      queue,
      log: (message) => logger.log(message),
    });
  } finally {
    await queue.onApplicationShutdown();
    await db.close();
  }
}

if (process.argv[1]?.endsWith('rematch-jobs.ts'))
  main().catch((error: unknown) => {
    Logger.error(
      error instanceof Error ? error.message : String(error),
      undefined,
      'Rematch',
    );
    process.exit(1);
  });
