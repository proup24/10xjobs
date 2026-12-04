import { randomUUID } from 'node:crypto';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';
import { PrismaEmailSendsRepository } from './email-sends.repository';

const TEXT = 'pg/text@1';
const INT = 'pg/int4@1';
const BOOL = 'pg/bool@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMPTZ = 'pg/timestamptz-date@1';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on 127.0.0.1,
 * migrated to the current contract (the email_* functions). Truncates its tables and writes
 * the single email_runtime row.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const GATE = { promptHash: 'ph', schemaVersion: 1, model: 'm' };
const POST_TEXT = 'We are hiring. Write to Jobs@Acme.test with your CV.';

describe.skipIf(!url)('email sends repository in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaEmailSendsRepository;

  async function exec(statement: ReturnType<DatabaseClient['raw']['sql']>) {
    await db.execute(statement.affectedCount().build());
  }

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
    repo = new PrismaEmailSendsRepository({ db } as unknown as DatabaseService);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await exec(
      db.raw
        .sql`TRUNCATE email_questions, email_sends, post_rescues, email_templates, email_settings, gmail_connections, contacts, job_decisions, webhook_deliveries, job_matches, job_facts, job_extractions, profile_skills, profiles, normalized_jobs CASCADE`,
    );
    await exec(
      db.raw
        .sql`UPDATE email_runtime SET "sendingOn" = false, "gatePromptHash" = NULL,
        "gateSchemaVersion" = NULL, "gateModel" = NULL, "firstOnAt" = NULL WHERE id = 1`,
    );
  });

  /**
   * A user who can hand-send: name, LinkedIn contact, Gmail connected, a published profile
   * with a resume, and a live Junk rescue of a post stating Jobs@Acme.test. Returns the ids
   * and a pending hand row due now.
   */
  async function seedHandRow(
    opts: { template?: boolean; source?: 'auto' | 'hand' } = {},
  ) {
    const userId = randomUUID();
    await exec(
      db.raw
        .sql`INSERT INTO auth.users (id, aud, role, email) VALUES (${userId}::uuid, 'authenticated', 'authenticated', ${`${userId}@example.com`})`,
    );
    await exec(
      db.raw.sql`INSERT INTO users (id, name, "createdAt", "updatedAt")
        VALUES (${userId}::uuid, '  Sam Sender ', now(), now())
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
    );
    await exec(
      db.raw
        .sql`INSERT INTO contacts (id, "userId", kind, value, "isPrimary", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), ${userId}::uuid, 'linkedin', 'https://www.linkedin.com/in/old', false, now() - interval '1 day', now()),
               (gen_random_uuid(), ${userId}::uuid, 'linkedin', 'https://www.linkedin.com/in/sam', true, now(), now())`,
    );
    await exec(
      db.raw.sql`INSERT INTO gmail_connections
          ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", status, "createdAt", "updatedAt")
        VALUES (${userId}::uuid, 'sam@gmail.com', 'cipher', '{}', now(), 'connected', now(), now())`,
    );
    const profileId = randomUUID();
    await exec(
      db.raw.sql`INSERT INTO profiles
          (id, "userId", position, "yearsOfExperience", "timezoneCurrent", "timezoneMin", "timezoneMax",
           engagements, seniorities, "noticePeriodDays", "contractTypes", locations, languages,
           state, "publishedAt", "resumeKey", "resumeFilename", "createdAt", "updatedAt")
        VALUES (${profileId}::uuid, ${userId}::uuid, 'backend_engineer', 6, 60, -60, 180,
          '{employee}', '{senior}', 30, '{full_time}',
          '{"remote":[{"kind":"region","code":"EMEA"}],"hybrid":[],"onsite":[]}'::jsonb, '[{"lang":"en","level":"fluent"}]'::jsonb,
          'published', now(), ${`${userId}/${profileId}/resume.pdf`}, 'sam.pdf', now(), now())`,
    );
    if (opts.template)
      await exec(
        db.raw
          .sql`INSERT INTO email_templates ("userId", "profileId", subject, body, "createdAt", "updatedAt")
          VALUES (${userId}::uuid, NULL, 'User {role}', 'User body {name}', now(), now()),
                 (${userId}::uuid, ${profileId}::uuid, 'Profile {role}', 'Profile body {name}', now(), now())`,
      );
    const postId = randomUUID();
    await exec(
      db.raw.sql`INSERT INTO normalized_jobs
          (id, "jobKey", kind, status, "postingUrl", "descriptionText", closed, "fieldSources",
           "firstSeenAt", "lastSeenAt", "postedAt", "normalizerVersion", "postSources")
        VALUES (${postId}::uuid, ${`test:post:${postId}`}, 'post', 'active',
          ${`https://www.linkedin.com/posts/${postId}`}, ${POST_TEXT}, false, '{}'::jsonb,
          now(), now(), now() - interval '1 hour', 1, '{"sources":[]}'::jsonb)`,
    );
    await exec(
      db.raw.sql`INSERT INTO post_rescues ("userId", "jobId", origin, snapshot)
        VALUES (${userId}::uuid, ${postId}::uuid, 'junk', '{}'::jsonb)`,
    );
    const id = randomUUID();
    await exec(
      db.raw.sql`INSERT INTO email_sends
          (id, "userId", "profileId", "jobId", "postJobId", source, status, "toAddress", "toNormalized",
           "roleTitle", "titleKey", "dueAt", "createdAt", "updatedAt")
        VALUES (${id}::uuid, ${userId}::uuid, ${profileId}::uuid, ${postId}::uuid, ${postId}::uuid,
          ${opts.source ?? 'hand'}, 'pending', 'Jobs@Acme.test', normalize_email_address('Jobs@Acme.test'),
          'Senior Backend Engineer', email_title_key('Senior Backend Engineer'),
          now() - interval '1 second', now() - interval '31 seconds', now())`,
    );
    return { userId, profileId, postId, id };
  }

  async function rowOf(id: string) {
    const [r] = await db.query(
      db.raw
        .sql`SELECT status, attempts, "lastError", "maybeSent", subject, body,
          "attachmentFilename", "gmailMessageId", "gmailThreadId", "matchReasons", "dueAt", "sentAt"
        FROM email_sends WHERE id = ${id}::uuid`
        .returnsRow({
          status: TEXT,
          attempts: INT,
          lastError: TEXT,
          maybeSent: BOOL,
          subject: TEXT,
          body: TEXT,
          attachmentFilename: TEXT,
          gmailMessageId: TEXT,
          gmailThreadId: TEXT,
          matchReasons: JSONB,
          dueAt: TIMESTAMPTZ,
          sentAt: TIMESTAMPTZ,
        })
        .build(),
    );
    return r;
  }

  it('syncRuntime: on writes the gate fields and sendingSince once; off keeps them', async () => {
    const s = await seedHandRow();
    await repo.syncRuntime({ on: true, gate: GATE });
    const read = async () => {
      const [r] = await db.query(
        db.raw
          .sql`SELECT r."sendingOn", r."gatePromptHash", r."gateSchemaVersion", r."gateModel",
            r."firstOnAt", g."sendingSince"
          FROM email_runtime r, gmail_connections g WHERE r.id = 1 AND g."userId" = ${s.userId}::uuid`
          .returnsRow({
            sendingOn: BOOL,
            gatePromptHash: TEXT,
            gateSchemaVersion: INT,
            gateModel: TEXT,
            firstOnAt: TIMESTAMPTZ,
            sendingSince: TIMESTAMPTZ,
          })
          .build(),
      );
      return r;
    };
    const first = await read();
    expect(first).toMatchObject({
      sendingOn: true,
      gatePromptHash: 'ph',
      gateSchemaVersion: 1,
      gateModel: 'm',
    });
    expect(first.firstOnAt).toBeInstanceOf(Date);
    expect(first.sendingSince).toBeInstanceOf(Date);
    await repo.syncRuntime({ on: true, gate: GATE });
    const second = await read();
    expect(second.firstOnAt).toEqual(first.firstOnAt);
    expect(second.sendingSince).toEqual(first.sendingSince);
    await repo.syncRuntime({ on: false });
    expect(await read()).toEqual({ ...first, sendingOn: false });
  });

  it('syncRuntime on skips revoked connections', async () => {
    const s = await seedHandRow();
    await exec(
      db.raw
        .sql`UPDATE gmail_connections SET status = 'revoked' WHERE "userId" = ${s.userId}::uuid`,
    );
    await repo.syncRuntime({ on: true, gate: GATE });
    const [r] = await db.query(
      db.raw
        .sql`SELECT "sendingSince" FROM gmail_connections WHERE "userId" = ${s.userId}::uuid`
        .returnsRow({ sendingSince: TIMESTAMPTZ })
        .build(),
    );
    expect(r.sendingSince).toBeNull();
  });

  it('claim off skips a hand row; claim on sends; loadForSend reads the send input; recordSent records it', async () => {
    const s = await seedHandRow();
    expect(await repo.listDue(10)).toEqual([s.id]);
    expect(await repo.nextDue(s.userId)).toBe(s.id);
    // Off: a hand row is skipped sending_off, never held.
    expect(await repo.claim(s.id, false)).toEqual({
      result: 'skipped',
      reason: 'sending_off',
      userId: s.userId,
    });
    expect((await rowOf(s.id)).status).toBe('skipped');
    // Put it back as a fresh pending row for the rest of the test.
    await exec(
      db.raw
        .sql`UPDATE email_sends SET status = 'pending', reason = NULL, "dueAt" = now() - interval '1 second' WHERE id = ${s.id}::uuid`,
    );
    // email_hand_block reads email_sending_on(): the runtime must be on too.
    await repo.syncRuntime({ on: true, gate: GATE });
    expect(await repo.loadForSend(s.id)).toBeNull(); // not sending yet
    expect(await repo.claim(s.id, true)).toEqual({
      result: 'sending',
      reason: null,
      userId: s.userId,
    });
    expect(await repo.claim(s.id, true)).toMatchObject({ result: 'none' });
    const input = await repo.loadForSend(s.id);
    expect(input).toMatchObject({
      id: s.id,
      userId: s.userId,
      source: 'hand',
      toAddress: 'Jobs@Acme.test',
      roleTitle: 'Senior Backend Engineer',
      attempts: 1,
      from: 'sam@gmail.com',
      refreshTokenCiphertext: 'cipher',
      template: DEFAULT_TEMPLATE,
      values: {
        name: 'Sam Sender',
        linkedin: 'https://www.linkedin.com/in/sam',
      },
      resume: {
        key: `${s.userId}/${s.profileId}/resume.pdf`,
        filename: 'sam.pdf',
      },
      matchReasons: null,
    });
    expect(input?.firstDueAt).toBeInstanceOf(Date);
    expect(input?.postedAt).toBeInstanceOf(Date);

    await repo.recordSent(s.id, {
      subject: 'Application to Senior Backend Engineer',
      body: 'Body',
      filename: 'sam.pdf',
      messageId: 'mid',
      threadId: 'tid',
      matchReasons: null,
    });
    expect(await rowOf(s.id)).toMatchObject({
      status: 'sent',
      subject: 'Application to Senior Backend Engineer',
      body: 'Body',
      attachmentFilename: 'sam.pdf',
      gmailMessageId: 'mid',
      gmailThreadId: 'tid',
      maybeSent: false,
    });
    const [d] = await db.query(
      db.raw
        .sql`SELECT status, source FROM job_decisions WHERE "userId" = ${s.userId}::uuid AND "jobId" = ${s.postId}::uuid`
        .returnsRow({ status: TEXT, source: TEXT })
        .build(),
    );
    expect(d).toEqual({ status: 'applied', source: 'email' });
    expect(await repo.listDue(10)).toEqual([]);
    expect(await repo.nextDue(s.userId)).toBeNull();
  });

  it('loadForSend: the profile template wins over the user template; no profile, no resume', async () => {
    const s = await seedHandRow({ template: true });
    await repo.syncRuntime({ on: true, gate: GATE });
    await repo.claim(s.id, true);
    expect((await repo.loadForSend(s.id))?.template).toEqual({
      subject: 'Profile {role}',
      body: 'Profile body {name}',
    });
    await exec(
      db.raw
        .sql`UPDATE email_sends SET "profileId" = NULL WHERE id = ${s.id}::uuid`,
    );
    const input = await repo.loadForSend(s.id);
    expect(input?.template).toEqual({
      subject: 'User {role}',
      body: 'User body {name}',
    });
    expect(input?.resume).toBeNull();
    // Only the English template is read here; another language never wins.
    await exec(
      db.raw.sql`INSERT INTO email_templates ("userId", language, subject, body)
        SELECT "userId", 'fr', 'FR {role}', 'FR {name}' FROM email_sends WHERE id = ${s.id}::uuid`,
    );
    expect((await repo.loadForSend(s.id))?.template.subject).toBe(
      'User {role}',
    );
    await exec(
      db.raw.sql`UPDATE normalized_jobs SET "companyName" = 'Acme'
        WHERE id = (SELECT "jobId" FROM email_sends WHERE id = ${s.id}::uuid)`,
    );
    expect((await repo.loadForSend(s.id))?.company).toBe('Acme');
  });

  it('recordFailure with a retry: pending again; without: failed', async () => {
    const s = await seedHandRow();
    await repo.syncRuntime({ on: true, gate: GATE });
    await repo.claim(s.id, true);
    const retryAt = new Date(Date.now() + 60_000);
    await repo.recordFailure(s.id, 'gmail 503', retryAt);
    const r = await rowOf(s.id);
    expect(r).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'gmail 503',
    });
    expect(Math.abs(r.dueAt.getTime() - retryAt.getTime())).toBeLessThan(1000);
    await exec(
      db.raw
        .sql`UPDATE email_sends SET "dueAt" = now() - interval '1 second' WHERE id = ${s.id}::uuid`,
    );
    await repo.claim(s.id, true);
    await repo.recordFailure(s.id, 'gmail 400', null);
    expect(await rowOf(s.id)).toMatchObject({
      status: 'failed',
      attempts: 2,
      lastError: 'gmail 400',
    });
  });

  it('recordEngineRetry gives the attempt back and makes the row due in a minute', async () => {
    const s = await seedHandRow();
    await repo.syncRuntime({ on: true, gate: GATE });
    await repo.claim(s.id, true);
    await repo.recordEngineRetry(s.id, 'engine error');
    const r = await rowOf(s.id);
    expect(r).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: 'engine error',
      maybeSent: false,
    });
    expect(r.dueAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    const [c] = await db.query(
      db.raw.sql`SELECT "claimedAt" FROM email_sends WHERE id = ${s.id}::uuid`
        .returnsRow({ claimedAt: TIMESTAMPTZ })
        .build(),
    );
    expect(c.claimedAt).toBeNull();
    // Only a sending row: a second call changes nothing.
    await repo.recordEngineRetry(s.id, 'again');
    expect((await rowOf(s.id)).lastError).toBe('engine error');
  });

  it('holdNoGmail gives the attempt back and makes the row due in a minute', async () => {
    const s = await seedHandRow();
    await repo.syncRuntime({ on: true, gate: GATE });
    await repo.claim(s.id, true);
    await repo.holdNoGmail(s.id);
    const r = await rowOf(s.id);
    expect(r).toMatchObject({ status: 'pending', attempts: 0 });
    expect(r.dueAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('recoverStuck: a row sending for over 5 minutes is failed and maybe sent', async () => {
    const s = await seedHandRow();
    await repo.syncRuntime({ on: true, gate: GATE });
    await repo.claim(s.id, true);
    expect(await repo.recoverStuck()).toBe(0);
    await exec(
      db.raw
        .sql`UPDATE email_sends SET "claimedAt" = now() - interval '6 minutes' WHERE id = ${s.id}::uuid`,
    );
    expect(await repo.recoverStuck()).toBe(1);
    expect(await rowOf(s.id)).toMatchObject({
      status: 'failed',
      maybeSent: true,
      lastError: 'may have been sent, check Gmail',
    });
    // A late recordSent of that row still records it as sent: it did go out.
    await repo.recordSent(s.id, {
      subject: 's',
      body: 'b',
      filename: 'sam.pdf',
      messageId: 'mid',
      threadId: 'tid',
      matchReasons: [{ rule: 'x' }],
    });
    expect(await rowOf(s.id)).toMatchObject({
      status: 'sent',
      maybeSent: false,
      matchReasons: [{ rule: 'x' }],
    });
  });

  it('the sweeps run against the real functions', async () => {
    await seedHandRow();
    expect(await repo.sweepEnqueue(200)).toBe(0);
    expect(await repo.sweepSettle()).toBe(0);
    expect(await repo.claim(randomUUID(), true)).toEqual({
      result: 'none',
      reason: null,
      userId: null,
    });
  });

  describe('no mail server', () => {
    async function cols(id: string) {
      const [r] = await db.query(
        db.raw
          .sql`SELECT status, reason, "claimedAt" IS NULL AS "unclaimed", attempts,
            (SELECT count(*)::int FROM webhook_deliveries d WHERE d."emailSendId" = ${id}::uuid) AS deliveries
          FROM email_sends WHERE id = ${id}::uuid`
          .returnsRow({
            status: TEXT,
            reason: TEXT,
            unclaimed: BOOL,
            attempts: INT,
            deliveries: INT,
          })
          .build(),
      );
      return r;
    }
    const sending = (id: string) =>
      exec(
        db.raw
          .sql`UPDATE email_sends SET status = 'sending', "claimedAt" = now(), attempts = 1 WHERE id = ${id}::uuid`,
      );
    const skip = (id: string, reason: string) =>
      exec(db.raw.sql`SELECT email_record_skipped(${id}::uuid, ${reason})`);

    it('email_record_held holds a sending automatic row for no_mail_server', async () => {
      const s = await seedHandRow({ source: 'auto' });
      await sending(s.id);
      await exec(
        db.raw.sql`SELECT email_record_held(${s.id}::uuid, 'no_mail_server')`,
      );
      expect(await cols(s.id)).toMatchObject({
        status: 'held',
        reason: 'no_mail_server',
        unclaimed: true,
      });
    });

    it('email_record_skipped skips a sending hand row and makes no delivery', async () => {
      const s = await seedHandRow();
      await sending(s.id);
      await skip(s.id, 'no_mail_server');
      expect(await cols(s.id)).toEqual({
        status: 'skipped',
        reason: 'no_mail_server',
        unclaimed: true,
        attempts: 1,
        deliveries: 0,
      });
    });

    it('email_record_skipped leaves a pending hand row and a sending automatic row alone', async () => {
      const pending = await seedHandRow();
      await skip(pending.id, 'no_mail_server');
      expect(await cols(pending.id)).toMatchObject({
        status: 'pending',
        reason: null,
      });
      const auto = await seedHandRow({ source: 'auto' });
      await sending(auto.id);
      await skip(auto.id, 'no_mail_server');
      expect(await cols(auto.id)).toMatchObject({
        status: 'sending',
        reason: null,
      });
    });

    it('email_record_skipped refuses any other reason', async () => {
      const s = await seedHandRow();
      await sending(s.id);
      await expect(skip(s.id, 'other')).rejects.toThrow(/unknown skip reason/);
    });
  });

  describe('drafting', () => {
    const SLOTS = {
      company: 'Acme',
      title: 'Senior Backend Engineer',
      requiredSubject: null,
      fit: 'I build TypeScript services.',
      tech: ['TypeScript'],
    };

    async function draftCols(id: string) {
      const [r] = await db.query(
        db.raw
          .sql`SELECT status, reason, "draftLanguage", "draftSlots", "draftAttempts", "lastError",
            "draftedAt" IS NOT NULL AS drafted,
            abs(extract(epoch FROM "dueAt" - (now() + interval '5 minutes'))) < 2 AS "inFive"
          FROM email_sends WHERE id = ${id}::uuid`
          .returnsRow({
            status: TEXT,
            reason: TEXT,
            draftLanguage: TEXT,
            draftSlots: JSONB,
            draftAttempts: INT,
            lastError: TEXT,
            drafted: BOOL,
            inFive: BOOL,
          })
          .build(),
      );
      return r;
    }

    it('needsDraft, recordDraft, then loadForSend reads the draft', async () => {
      const s = await seedHandRow({ source: 'auto' });
      expect(await repo.needsDraft(s.id)).toBe(true);
      await repo.recordDraft(s.id, 'fr', SLOTS, [
        { quote: 'Salary?', required: 'unsure', why: 'asked' },
      ]);
      expect(await repo.needsDraft(s.id)).toBe(false);
      expect(await draftCols(s.id)).toMatchObject({
        status: 'pending',
        draftLanguage: 'fr',
        draftSlots: SLOTS,
        drafted: true,
      });
      const [q] = await db.query(
        db.raw
          .sql`SELECT count(*)::int AS n FROM email_questions WHERE "emailSendId" = ${s.id}::uuid`
          .returnsRow({ n: INT })
          .build(),
      );
      expect(q?.n).toBe(1);
      await exec(
        db.raw
          .sql`UPDATE email_sends SET status = 'sending' WHERE id = ${s.id}::uuid`,
      );
      const input = await repo.loadForSend(s.id);
      expect(input).toMatchObject({
        source: 'auto',
        profileId: s.profileId,
        profile: { yearsOfExperience: 6, noticePeriodDays: 30 },
        draft: { language: 'fr', slots: SLOTS },
        otherLanguages: 'translate',
        templateFromProfile: false,
      });
      expect(input?.profile?.position).toBeTruthy();
    });

    it('a row not yet due needs no draft yet', async () => {
      const s = await seedHandRow({ source: 'auto' });
      await exec(
        db.raw
          .sql`UPDATE email_sends SET "dueAt" = now() + interval '1 minute' WHERE id = ${s.id}::uuid`,
      );
      expect(await repo.needsDraft(s.id)).toBe(false);
      expect(await repo.loadForDraft(s.id)).toBeNull();
    });

    it('loadForTranslation: a drafted row, its language, profile and en template', async () => {
      const s = await seedHandRow({ source: 'auto', template: true });
      expect(await repo.loadForTranslation(s.id)).toBeNull();
      await repo.recordDraft(s.id, 'fr', SLOTS, []);
      // email_profile_for finds no qualified match here: the row's profile.
      expect(await repo.loadForTranslation(s.id)).toEqual({
        id: s.id,
        userId: s.userId,
        language: 'fr',
        profileId: s.profileId,
        otherLanguages: 'translate',
        template: { subject: 'Profile {role}', body: 'Profile body {name}' },
        templateFromProfile: true,
      });
      await exec(
        db.raw
          .sql`UPDATE email_sends SET "profileId" = NULL WHERE id = ${s.id}::uuid`,
      );
      expect(await repo.loadForTranslation(s.id)).toMatchObject({
        profileId: null,
        template: { subject: 'User {role}', body: 'User body {name}' },
        templateFromProfile: false,
      });
    });

    it('a hand row never needs a draft and loads none', async () => {
      const s = await seedHandRow();
      expect(await repo.needsDraft(s.id)).toBe(false);
      expect(await repo.loadForDraft(s.id)).toBeNull();
    });

    it('recordDraft with a hold holds the row', async () => {
      const s = await seedHandRow({ source: 'auto' });
      await repo.recordDraft(s.id, 'en', SLOTS, [], 'needs_answers');
      expect(await draftCols(s.id)).toMatchObject({
        status: 'held',
        reason: 'needs_answers',
        drafted: true,
      });
    });

    it('deferDraft counts, delayDraft does not; recordHeld holds', async () => {
      const s = await seedHandRow({ source: 'auto' });
      expect(await repo.deferDraft(s.id, 'TransientModelError')).toBe(1);
      expect(await repo.deferDraft(s.id, 'TransientModelError')).toBe(2);
      await repo.delayDraft(s.id, 'UsageLimitError');
      expect(await draftCols(s.id)).toMatchObject({
        status: 'pending',
        draftAttempts: 2,
        lastError: 'UsageLimitError',
        inFive: true,
      });
      await repo.recordHeld(s.id, 'draft_failed');
      expect(await draftCols(s.id)).toMatchObject({
        status: 'held',
        reason: 'draft_failed',
      });
      expect(await repo.deferDraft(s.id, 'x')).toBe(0);
    });

    it('findTemplate: the profile override, else user-wide, else none; saveTranslation keeps an existing one', async () => {
      const s = await seedHandRow({ source: 'auto' });
      expect(await repo.findTemplate(s.userId, s.profileId, 'fr')).toBeNull();
      await repo.saveTranslation(s.userId, null, 'fr', {
        subject: 'Candidature {role}',
        body: 'Bonjour {name}',
      });
      expect(await repo.findTemplate(s.userId, s.profileId, 'fr')).toEqual({
        template: { subject: 'Candidature {role}', body: 'Bonjour {name}' },
        language: 'fr',
      });
      await repo.saveTranslation(s.userId, s.profileId, 'fr', {
        subject: 'Profil {role}',
        body: 'Profil {name}',
      });
      expect(
        (await repo.findTemplate(s.userId, s.profileId, 'fr'))?.template,
      ).toEqual({ subject: 'Profil {role}', body: 'Profil {name}' });
      expect(
        (await repo.findTemplate(s.userId, null, 'fr'))?.template.subject,
      ).toBe('Candidature {role}');
      // A second save is a no-op: the first one stays.
      await repo.saveTranslation(s.userId, null, 'fr', {
        subject: 'Autre {role}',
        body: 'Autre {name}',
      });
      const rows = await db.query(
        db.raw.sql`SELECT subject, translated FROM email_templates
            WHERE "userId" = ${s.userId}::uuid AND language = 'fr' ORDER BY subject`
          .returnsRow({ subject: TEXT, translated: BOOL })
          .build(),
      );
      expect(rows).toEqual([
        { subject: 'Candidature {role}', translated: true },
        { subject: 'Profil {role}', translated: true },
      ]);
      await exec(
        db.raw
          .sql`UPDATE email_sends SET status = 'sending' WHERE id = ${s.id}::uuid`,
      );
      await exec(
        db.raw
          .sql`INSERT INTO email_templates ("userId", "profileId", subject, body)
          VALUES (${s.userId}::uuid, ${s.profileId}::uuid, 'P {role}', 'P {name}')`,
      );
      expect((await repo.loadForSend(s.id))?.templateFromProfile).toBe(true);
    });

    it('loadForDraft: null while a rule blocks the row', async () => {
      const s = await seedHandRow({ source: 'auto' });
      // Sending off (and no match): post_email_block answers a code.
      expect(await repo.loadForDraft(s.id)).toBeNull();
    });

    /**
     * With the rules passing: post_email_block and email_profile_for are stubbed for the test
     * (their own db specs cover them) and restored after it.
     */
    it('loadForDraft: the facts, the profile, its skills and the vocabulary', async () => {
      const s = await seedHandRow({ source: 'auto' });
      // Set aside (renamed, definition and grants kept), restored in finally.
      await exec(
        db.raw
          .sql`ALTER FUNCTION public.post_email_block(uuid, uuid) RENAME TO post_email_block_t7`,
      );
      await exec(
        db.raw
          .sql`ALTER FUNCTION public.email_profile_for(uuid, uuid) RENAME TO email_profile_for_t7`,
      );
      try {
        await exec(
          db.raw
            .sql`CREATE OR REPLACE FUNCTION public.post_email_block(p_user uuid, p_job uuid)
            RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$`,
        );
        await exec(
          db.raw
            .sql`CREATE OR REPLACE FUNCTION public.email_profile_for(p_user uuid, p_job uuid)
            RETURNS uuid LANGUAGE sql AS $$
              SELECT id FROM public.profiles WHERE "userId" = p_user LIMIT 1 $$`,
        );
        const extractionId = randomUUID();
        await exec(
          db.raw.sql`INSERT INTO job_extractions
              (id, "jobId", "inputHash", "schemaVersion", "promptHash", "extractionModel", data,
               "needsReview", "docType", worldwide, "regionCodes", "countryCodes", "cityIds",
               "techTags", "mainStackTags", "costUsd")
            VALUES (${extractionId}::uuid, ${s.postId}::uuid, 'h', 1, 'ph', 'm', '{}'::jsonb,
              false, 'post', false, '{}', '{}', '{}', '{}', '{}', 0)`,
        );
        const facts = {
          techStack: {
            value: {
              requirements: [
                {
                  technology: { code: 'typescript', text: 'TypeScript' },
                  kind: 'main',
                  importance: 9,
                },
              ],
              groups: [],
            },
          },
          postingLanguages: { codes: ['fr'], closeCalls: [], confident: true },
        };
        await exec(
          db.raw.sql`INSERT INTO job_facts
              ("jobId", "extractionId", "factsVersion", "factsHash", facts, closed, "builtAt",
               "createdAt", "updatedAt")
            VALUES (${s.postId}::uuid, ${extractionId}::uuid, 1, 'fh',
              ${JSON.stringify(facts)}::jsonb, false, now(), now(), now())`,
        );
        await exec(
          db.raw.sql`INSERT INTO profile_skills
              (id, "userId", "profileId", technology, domain, mastery, "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), ${s.userId}::uuid, ${s.profileId}::uuid, 'typescript',
              'backend', 8, now(), now())`,
        );
        await exec(
          db.raw.sql`INSERT INTO email_settings ("userId", "otherLanguages")
            VALUES (${s.userId}::uuid, 'as_is')
            ON CONFLICT ("userId") DO UPDATE SET "otherLanguages" = 'as_is'`,
        );
        const d = await repo.loadForDraft(s.id);
        expect(d).toMatchObject({
          id: s.id,
          userId: s.userId,
          jobId: s.postId,
          postJobId: s.postId,
          profileId: s.profileId,
          // No post extraction role: the row's title.
          extractedTitle: 'Senior Backend Engineer',
          techRequirements: facts.techStack.value.requirements,
          postingLanguages: { codes: ['fr'], confident: true },
          skills: [{ technology: 'typescript', mastery: 8 }],
          yearsOfExperience: 6,
          otherLanguages: 'as_is',
        });
        expect(d?.position).toBeTruthy();
        expect(d?.techLabels.get('typescript')).toBe('TypeScript');
        // Drafted: nothing to load any more.
        await repo.recordDraft(s.id, 'en', SLOTS, []);
        expect(await repo.loadForDraft(s.id)).toBeNull();
      } finally {
        await exec(
          db.raw
            .sql`DROP FUNCTION IF EXISTS public.post_email_block(uuid, uuid)`,
        );
        await exec(
          db.raw
            .sql`DROP FUNCTION IF EXISTS public.email_profile_for(uuid, uuid)`,
        );
        await exec(
          db.raw
            .sql`ALTER FUNCTION public.post_email_block_t7(uuid, uuid) RENAME TO post_email_block`,
        );
        await exec(
          db.raw
            .sql`ALTER FUNCTION public.email_profile_for_t7(uuid, uuid) RENAME TO email_profile_for`,
        );
      }
    });
  });
});
