import supabaseRuntimeDescriptor from '@prisma/orm-extension-supabase/runtime';
import postgres, {
  type PostgresClient,
  type PostgresOptions,
} from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import pg from 'pg';
import type { DatabaseConfig } from '../env';
// Generated types are never emitted to dist; this entry resolves to the source.
import type { Contract } from '@xjobs/database/contract';
import contractJson from '../contract/contract.json';
import { consoleLogger, type DatabaseLogger } from './database-logger';
import { queryLogger } from './logger.middleware';
import { forceReadOnly } from './read-only';

export const contract = contractFromJson<Contract>(contractJson);

/**
 * @description Builds the Prisma 8 client. The client connects lazily: the
 * pool opens its first connection on the first query, so this never blocks.
 * A server keeps one client for the process lifetime; scripts must call
 * `close()` when done or Node will not exit.
 */
export function createDatabaseClient(
  config: DatabaseConfig,
  logger: DatabaseLogger = consoleLogger(),
): PostgresClient<Contract> {
  return postgres({
    ...clientOptions(config, logger),
    url: config.url,
    poolOptions: {
      connectionTimeoutMillis: config.connectionTimeoutMs,
      idleTimeoutMillis: config.idleTimeoutMs,
    },
  });
}

/**
 * @description A client that cannot write: its one connection, and any that
 * replaces it, is read-only from its first statement. For scripts that check a
 * live database.
 */
export function createReadOnlyDatabaseClient(
  config: DatabaseConfig,
  logger: DatabaseLogger = consoleLogger(),
): PostgresClient<Contract> {
  const pool = new pg.Pool({
    connectionString: config.url,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    // One connection, kept until close(), so close() can reset the one it used.
    max: 1,
    idleTimeoutMillis: 0,
    onConnect: forceReadOnly,
  });
  // A lost idle connection is replaced on the next query.
  pool.on('error', (error) => logger.warn(error.message));
  const client = postgres({
    ...clientOptions(config, logger),
    // The same class; the client's own types come from an older @types/pg.
    pg: pool as unknown as PostgresOptions<Contract>['pg'],
  });
  return {
    ...client,
    async close() {
      await client.close();
      // A session pooler may hand this server connection to another client.
      if (pool.totalCount > 0)
        await pool
          .query('RESET default_transaction_read_only')
          .catch(() => undefined);
      await pool.end();
    },
  };
}

function clientOptions(config: DatabaseConfig, logger: DatabaseLogger) {
  return {
    contract,
    extensions: [supabaseRuntimeDescriptor],
    middleware: [queryLogger(config, logger)],
    log: {
      info: (event) => logger.log(event),
      warn: (event) => logger.warn(event),
      error: (event) => logger.error(event),
      debug: (event) => logger.debug(event),
    },
  } satisfies Partial<PostgresOptions<Contract>>;
}

export type DatabaseClient = ReturnType<typeof createDatabaseClient>;
