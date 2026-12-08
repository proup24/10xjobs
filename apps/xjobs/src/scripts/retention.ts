/**
 * The data-retention sweep, by hand:
 *
 *   pnpm --filter @xjobs/xjobs db:retention -- --sizes     table sizes (read-only)
 *   pnpm --filter @xjobs/xjobs db:retention -- --dry-run   counts per step (read-only)
 *   pnpm --filter @xjobs/xjobs db:retention                runs the sweep, no budget,
 *                                                          no file catch-up bound,
 *                                                          whatever `enabled` says
 *
 * Refuses a remote database unless `XJOBS_ALLOW_REMOTE_DB=1`.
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
import { RetentionService, type RetentionReport } from 'src/modules/retention';
import { PrismaRetentionRepository } from 'src/modules/retention/retention.repository';
import { StorageService } from 'src/modules/storage';
import { SupabaseStorageService } from 'src/modules/storage/services/supabase-storage.service';

export function parseRetentionArgs(argv: string[]): {
  sizes: boolean;
  dryRun: boolean;
} {
  let sizes = false;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg === '--sizes') sizes = true;
    else if (arg === '--dry-run') dryRun = true;
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (sizes && dryRun)
    throw new Error('--sizes and --dry-run cannot be combined');
  return { sizes, dryRun };
}

function mb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

export function formatReport(report: RetentionReport): string[] {
  const verb = report.dryRun ? 'would delete' : 'deleted';
  const lines = report.steps.map(
    (s) =>
      `${s.step.padEnd(20)} ${verb} ${String(s.deleted).padStart(8)}  ${s.ms} ms`,
  );
  if (report.dryRun)
    lines.push(
      'dry run: nothing was deleted',
      'dry run: a low count: orphanRawItems, batches and segmentRuns also take what units frees, and the versions it frees go the next day',
    );
  else if (report.budgetHit) lines.push('budget hit: the sweep stopped early');
  else lines.push('done: every step ran to the end');
  return lines;
}

/** Storage built outside Nest, only for a real (non-dry) run. */
function createStorage(): StorageService {
  const { supabaseUrl, serviceRoleKey } = getStorageConfig({
    get: (key: string) => process.env[key] || undefined,
  } as never);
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
  const logger = new Logger('Retention');
  // Snapshot the opt-in before any env file loads.
  const optIn = captureRemoteOptIn(process.env);
  const { sizes, dryRun } = parseRetentionArgs(process.argv.slice(2));
  const env = loadDatabaseEnvironment();
  assertLocalDatabase({ DATABASE_URL: env.DATABASE_URL }, optIn);
  const db = createDatabaseClient(toDatabaseConfig(env), logger);
  try {
    const repository = new PrismaRetentionRepository({
      db,
    } as DatabaseService);
    if (sizes) {
      for (const r of await repository.sizes())
        logger.log(
          r.table === 'batch files'
            ? `${r.table.padEnd(24)} ${String(r.rows).padStart(10)} files ${mb(r.bytes)}`
            : `${r.table.padEnd(24)} ${String(r.rows).padStart(10)} rows  ${mb(r.bytes)}`,
        );
      return;
    }
    // A dry run never touches storage.
    const storage = dryRun ? (undefined as never) : createStorage();
    const service = new RetentionService(repository, storage);
    const report = await service.run({
      now: new Date(),
      dryRun,
      budgetMs: null,
      fileCatchUpDays: null,
    });
    for (const line of formatReport(report)) logger.log(line);
  } finally {
    await db.close();
  }
}

if (process.argv[1]?.endsWith('retention.ts'))
  main().catch((error: unknown) => {
    Logger.error(
      error instanceof Error ? error.message : String(error),
      undefined,
      'Retention',
    );
    process.exit(1);
  });
