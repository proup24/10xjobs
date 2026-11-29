import { randomUUID } from 'node:crypto';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';
import { gmailConnectionsContract } from './gmail-connections.contract.testing';
import { PrismaGmailConnectionsRepository } from './gmail-connections.repository';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on 127.0.0.1,
 * migrated to the current contract, which includes `gmail_connections`. Truncates it.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;

describe.skipIf(!url)('gmail connections repository in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaGmailConnectionsRepository;

  beforeAll(() => {
    const target = new URL(url!);
    if (
      target.hostname !== '127.0.0.1' ||
      target.pathname !== '/processor_test'
    )
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient({
      url: url!,
      connectionTimeoutMs: 3000,
      idleTimeoutMs: 1000,
      slowQueryMs: 60000,
      logQueries: false,
    });
    repo = new PrismaGmailConnectionsRepository({
      db,
    } as unknown as DatabaseService);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.execute(
      db.raw.sql`TRUNCATE gmail_connections`.affectedCount().build(),
    );
  });

  async function seedUser(): Promise<string> {
    const userId = randomUUID();
    await db.execute(
      db.raw
        .sql`INSERT INTO auth.users (id, aud, role, email) VALUES (${userId}::uuid, 'authenticated', 'authenticated', ${`${userId}@example.com`})`
        .affectedCount()
        .build(),
    );
    await db.execute(
      db.raw
        .sql`INSERT INTO users (id, "createdAt", "updatedAt") VALUES (${userId}::uuid, now(), now()) ON CONFLICT (id) DO NOTHING`
        .affectedCount()
        .build(),
    );
    return userId;
  }

  gmailConnectionsContract(() => repo, seedUser);
});
