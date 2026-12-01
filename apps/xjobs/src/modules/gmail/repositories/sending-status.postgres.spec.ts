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
      db.raw
        .sql`TRUNCATE email_sends, email_settings, email_templates, contacts, profiles, normalized_jobs CASCADE`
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
    // email_runtime is one global row: each seed sets firstOnAt for the read that follows.
    await db.execute(
      db.raw
        .sql`UPDATE email_runtime SET "firstOnAt" = CASE WHEN ${s.everOn ?? false}::boolean THEN now() END WHERE id = 1`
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
          .sql`INSERT INTO email_settings ("userId", paused, "pausedReason", "resumedAt", "createdAt", "updatedAt")
            VALUES (${userId}::uuid, ${s.settings.paused}::boolean, NULLIF(${s.settings.pausedReason ?? ''}::text, ''),
              CASE WHEN ${s.settings.resumedHoursAgo ?? -1}::int >= 0
                   THEN now() - make_interval(hours => ${s.settings.resumedHoursAgo ?? 0}::int) END, now(), now())`
          .affectedCount()
          .build(),
      );
    for (const t of s.templates ?? [])
      await db.execute(
        db.raw
          .sql`INSERT INTO email_templates ("userId", language, subject, body, "createdAt", "updatedAt")
            VALUES (${userId}::uuid, ${t.language ?? 'en'}::text, ${t.subject}::text, ${t.body}::text, now(), now())`
          .affectedCount()
          .build(),
      );
    for (const c of s.contacts ?? [])
      await db.execute(
        db.raw
          .sql`INSERT INTO contacts (id, "userId", kind, value, "isPrimary", "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), ${userId}::uuid, 'linkedin', ${c.value}::text, ${c.isPrimary}::boolean,
              now() - make_interval(days => ${c.ageDays}::int), now())`
          .affectedCount()
          .build(),
      );
    if (s.sends?.length || s.profiles?.length) {
      const insertSend = async (
        status: string,
        maybeSent: boolean,
        ageHours: number,
        profileId: string,
      ) => {
        const jobId = randomUUID();
        await db.execute(
          db.raw.sql`INSERT INTO normalized_jobs
              (id, "jobKey", kind, status, "postingUrl", "descriptionText", closed, "fieldSources",
               "firstSeenAt", "lastSeenAt", "postedAt", "normalizerVersion", "postSources")
            VALUES (${jobId}::uuid, ${`test:post:${jobId}`}, 'post', 'active',
              ${`https://www.linkedin.com/posts/${jobId}`}, 'x', false, '{}'::jsonb,
              now(), now(), now(), 1, '{"sources":[]}'::jsonb)`
            .affectedCount()
            .build(),
        );
        await db.execute(
          db.raw.sql`INSERT INTO email_sends
              (id, "userId", "profileId", "jobId", "postJobId", source, status, "maybeSent", "toAddress",
               "toNormalized", "sentAt", "claimedAt", "dueAt", "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), ${userId}::uuid, NULLIF(${profileId}::text, '')::uuid, ${jobId}::uuid, ${jobId}::uuid,
              'auto', ${status}::text, ${maybeSent}::boolean, 'a@b.test', 'a@b.test',
              CASE WHEN ${status}::text = 'sent' THEN now() - make_interval(hours => ${ageHours}::int) END,
              now() - make_interval(hours => ${ageHours}::int), now(), now(), now())`
            .affectedCount()
            .build(),
        );
      };
      for (const e of s.sends ?? [])
        await insertSend(e.status, e.maybeSent ?? false, e.ageHours, '');
      for (const p of s.profiles ?? []) {
        const profileId = randomUUID();
        await db.execute(
          db.raw.sql`INSERT INTO profiles
              (id, "userId", position, "yearsOfExperience", "timezoneCurrent", "timezoneMin", "timezoneMax",
               engagements, seniorities, "noticePeriodDays", "contractTypes", locations, languages,
               state, "publishedAt", "resumeKey", "resumeFilename", "createdAt", "updatedAt")
            VALUES (${profileId}::uuid, ${userId}::uuid, ${p.position}::text, 6, 60, -60, 180,
              '{employee}', '{senior}', 30, '{full_time}',
              '{"remote":[{"kind":"region","code":"EMEA"}],"hybrid":[],"onsite":[]}'::jsonb, '[{"lang":"en","level":"fluent"}]'::jsonb,
              ${p.state}::text, now(),
              NULLIF(${p.resume ? `${userId}/${profileId}/resume.pdf` : ''}::text, ''),
              NULLIF(${p.resume ? 'cv.pdf' : ''}::text, ''), now(), now())`
            .affectedCount()
            .build(),
        );
        if (p.pending) await insertSend('pending', false, 0, profileId);
      }
    }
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
