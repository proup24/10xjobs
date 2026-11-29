import { randomUUID } from 'node:crypto';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';
import { PrismaSendingStatusRepository } from './sending-status.repository';
import {
  sendingStatusContract,
  type SendingStatusSeed,
} from './sending-status.contract.testing';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on 127.0.0.1,
 * migrated to the current contract. Truncates the email tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;

describe.skipIf(!url)('sending status repository in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaSendingStatusRepository;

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
    repo = new PrismaSendingStatusRepository({
      db,
    } as unknown as DatabaseService);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.execute(
      db.raw.sql`TRUNCATE email_settings, email_templates, contacts`
        .affectedCount()
        .build(),
    );
  });

  async function seed(s: SendingStatusSeed): Promise<string> {
    const userId = randomUUID();
    await db.execute(
      db.raw
        .sql`INSERT INTO auth.users (id, aud, role, email) VALUES (${userId}::uuid, 'authenticated', 'authenticated', ${`${userId}@example.com`})`
        .affectedCount()
        .build(),
    );
    // A trigger on auth.users may already have made the row; either way set the name.
    await db.execute(
      db.raw
        .sql`INSERT INTO users (id, name, "createdAt", "updatedAt") VALUES (${userId}::uuid, NULL, now(), now()) ON CONFLICT (id) DO NOTHING`
        .affectedCount()
        .build(),
    );
    if (s.name != null)
      await db.execute(
        db.raw
          .sql`UPDATE users SET name = ${s.name}::text WHERE id = ${userId}::uuid`
          .affectedCount()
          .build(),
      );
    if (s.settings)
      await db.execute(
        db.raw
          .sql`INSERT INTO email_settings ("userId", paused, "pausedReason", "createdAt", "updatedAt")
            VALUES (${userId}::uuid, ${s.settings.paused}::boolean, NULLIF(${s.settings.pausedReason ?? ''}::text, ''), now(), now())`
          .affectedCount()
          .build(),
      );
    for (const t of s.templates ?? [])
      await db.execute(
        db.raw
          .sql`INSERT INTO email_templates ("userId", subject, body, "createdAt", "updatedAt")
            VALUES (${userId}::uuid, ${t.subject}::text, ${t.body}::text, now(), now())`
          .affectedCount()
          .build(),
      );
    if (s.linkedin)
      await db.execute(
        db.raw
          .sql`INSERT INTO contacts (id, "userId", kind, value, "isPrimary", "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), ${userId}::uuid, 'linkedin', 'https://linkedin.com/in/sam', true, now(), now())`
          .affectedCount()
          .build(),
      );
    return userId;
  }

  sendingStatusContract(() => repo, seed);
});
