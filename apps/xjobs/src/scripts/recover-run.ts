/**
 * Fetches a failed LinkedIn job-board run's rows from Apify again and stores
 * them as that run's pending batch. The run stays failed with its error and
 * cursors do not move; on the hosted engine the ingest sweeper ingests the
 * batch within `staleAfterMs` (about 10 minutes). Dry-run first:
 *
 *   pnpm --filter @xjobs/xjobs db:recover-run -- --run <segmentRunId> [--dry-run]
 *
 * Both modes read APIFY_TOKEN: a dry run also reads the dataset to count its
 * rows, which costs nothing (the run already happened; Apify keeps unnamed
 * datasets about 7 days). Only a real run needs storage (SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY). Refuses a remote database unless
 * `XJOBS_ALLOW_REMOTE_DB=1`.
 */
import { Logger } from '@nestjs/common';
import { createClient } from '@supabase/supabase-js';
import { assertLocalDatabase, captureRemoteOptIn } from '@xjobs/database/env';
import {
  getStorageConfig,
  loadDatabaseEnvironment,
  toDatabaseConfig,
} from 'src/config';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient } from 'src/database';
import {
  RecoverRefusal,
  recoverRun,
} from 'src/infrastructure/jobs/steps/collect/recover-run';
import {
  ApifyActorProvider,
  LinkedinJobBoardCollector,
} from 'src/modules/collectors';
import { PrismaSearchSegmentsRepository } from 'src/modules/segments/repositories/segments.repository';
import type { StorageService } from 'src/modules/storage';
import { SupabaseStorageService } from 'src/modules/storage/services/supabase-storage.service';

export function parseRecoverArgs(argv: string[]): {
  runId: string;
  dryRun: boolean;
} {
  let runId: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--run') runId = argv[++i];
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (!runId || runId.startsWith('--'))
    throw new Error('--run <segmentRunId> is required');
  return { runId, dryRun };
}

/** Reads settings from the process environment, as the engine's config would. */
const envConfig = {
  get: (key: string) => process.env[key] || undefined,
} as never;

function createStorage(): StorageService {
  const { supabaseUrl, serviceRoleKey } = getStorageConfig(envConfig);
  if (!supabaseUrl || !serviceRoleKey)
    throw new Error(
      'Set SUPABASE_URL (or SUPABASE_PUBLIC_URL) and SUPABASE_SERVICE_ROLE_KEY',
    );
  const client = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return new SupabaseStorageService(client.storage);
}

async function main(): Promise<void> {
  const logger = new Logger('RecoverRun');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const { runId, dryRun } = parseRecoverArgs(process.argv.slice(2));
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  if (!process.env.APIFY_TOKEN) throw new Error('Set APIFY_TOKEN');
  const db = createDatabaseClient(toDatabaseConfig(env), logger);
  try {
    const apify = new ApifyActorProvider(envConfig);
    const report = await recoverRun(
      {
        segments: new PrismaSearchSegmentsRepository({
          db,
        } as DatabaseService),
        // A dry run writes nothing, so it needs no storage.
        storage: dryRun ? (undefined as never) : createStorage(),
        apify,
        collector: new LinkedinJobBoardCollector(apify),
      },
      runId,
      { dryRun },
    );
    logger.log(`${dryRun ? 'Dry run: ' : ''}${JSON.stringify(report)}`);
  } finally {
    await db.close();
  }
}

if (process.argv[1]?.endsWith('recover-run.ts'))
  main().catch((error: unknown) => {
    Logger.error(
      error instanceof RecoverRefusal
        ? `Refused: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error),
      undefined,
      'RecoverRun',
    );
    process.exit(1);
  });
