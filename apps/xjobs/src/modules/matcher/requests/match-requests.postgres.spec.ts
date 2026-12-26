import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  createDatabaseClient,
  type DatabaseClient,
  processorListsSeed,
} from '@xjobs/database';
import { Channel } from 'src/common/enums';
import type { SeedEnvironmentVariables } from 'src/config';
import type { DatabaseService } from 'src/database';
import {
  processMatchJob,
  runRequest,
} from 'src/infrastructure/jobs/steps/match';
import { FACTS_VERSION } from 'src/modules/facts/config/facts.config';
import { EXTRACTION_SCHEMA_VERSION } from 'src/modules/processor/schema';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { createMatcher } from '../check/run-check';
import { MATCHER_VERSION } from '../config/matcher.config';
import {
  type ClaimedRequest,
  PrismaMatchRequestsRepository,
} from './match-requests.repository';
import { MATCH_REQUESTS } from './requests.config';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-11-01T08:00:00Z');

interface Line {
  id: string;
  kind: string;
  target: string;
  reason: string;
  priority: number;
  position: number;
  force: boolean;
  seq: number;
  attempts: number;
  lastError: string | null;
  notBefore: string | null;
  failedAt: string | null;
  claimedUntil: string | null;
}

describe.skipIf(!url)('match requests in PostgreSQL', () => {
  let db: DatabaseClient;
  /** Another worker, or a user, on its own connections. */
  let other: DatabaseClient;
  const config = {
    url: url!,
    connectionTimeoutMs: 3000,
    idleTimeoutMs: 1000,
    slowQueryMs: 60000,
    logQueries: false,
  };
  const repository = (client = db) =>
    new PrismaMatchRequestsRepository({ db: client } as DatabaseService);
  const engine = () =>
    createMatcher({ db } as DatabaseService, () => new Date());

  /** Runs statements in one transaction; with `quietly`, no trigger sees them. */
  async function run(statements: string[], quietly = false): Promise<void> {
    await db.transaction(async (tx) => {
      const all = quietly
        ? ['SET LOCAL session_replication_role = replica', ...statements]
        : statements;
      for (const statement of all)
        await tx.execute(
          tx.raw
            .sql(Object.assign([statement], { raw: [statement] }))
            .affectedCount()
            .build(),
        );
    });
  }

  async function profile(): Promise<{ id: string; userId: string }> {
    const userId = randomUUID();
    await run([
      `INSERT INTO auth.users (id, aud, role, email) VALUES ('${userId}', 'authenticated', 'authenticated', '${userId}@example.com')`,
      `INSERT INTO users (id, "createdAt", "updatedAt") VALUES ('${userId}', now(), now()) ON CONFLICT (id) DO NOTHING`,
    ]);
    const row = await db.orm.public.Profile.create({
      userId,
      position: 'backend_engineer',
      yearsOfExperience: 6,
      timezoneCurrent: 60,
      timezoneMin: -60,
      timezoneMax: 180,
      engagements: ['employee'],
      seniorities: ['senior'],
      noticePeriodDays: 30,
      contractTypes: ['full_time'],
      locations: { remote: [], hybrid: [], onsite: [] },
      remoteAlsoOk: [{ kind: 'region', code: 'EMEA' }],
      languages: [{ lang: 'en', level: 'fluent' }],
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
      acceptsAnyCurrency: true,
      acceptedCurrencies: [],
      state: 'published',
      publishedAt: new Date(),
    } as never);
    await db.orm.public.ProfileSkill.create({
      userId,
      profileId: row.id,
      technology: 'nodejs',
      isMain: true,
    } as never);
    return { id: row.id, userId };
  }

  /** A processed active LinkedIn listing with a current extraction. */
  async function job(): Promise<string> {
    const { id: jobId } = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: 'job',
      status: 'active',
      mergedIntoId: null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      location: 'Berlin, Germany',
      descriptionText: 'We build things.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: false,
      fieldSources: {},
      firstSeenAt: t0,
      lastSeenAt: new Date(),
      processingStatus: 'processed',
      processingRequestedAt: t0,
      normalizerVersion: 1,
    } as never);
    const channel = Channel.LINKEDIN_JOB_BOARD;
    const segment = await db.orm.public.SearchSegmentRun.create({
      channel,
      segmentKey: 'k',
      segmentHash: randomUUID(),
      queryIds: [],
      windowStart: t0,
      windowEnd: new Date(t0.getTime() + 3_600_000),
      startedAt: t0,
      finishedAt: t0,
      status: 'succeeded',
      fetched: 0,
      costMicroUsd: null,
      capped: false,
      truncatedQueryIds: [],
      perQuery: {},
      error: null,
    });
    const batch = await db.orm.public.CollectionBatch.create({
      channel,
      segmentRunId: segment.id,
      storageKey: `${channel}/x/${segment.id}.json`,
      formatVersion: 1,
      observedAt: t0,
      itemCount: 1,
      actor: 'test',
      apifyRunId: null,
      status: 'ingested',
    });
    const item = await db.orm.public.RawItem.create({
      channel,
      sourceKey: randomUUID(),
      kind: 'job',
      firstSeenAt: t0,
      lastSeenAt: t0,
      latestVersionId: null,
    });
    const version = await db.orm.public.RawItemVersion.create({
      rawItemId: item.id,
      contentHash: randomUUID(),
      payload: {},
      firstBatchId: batch.id,
      firstSeenAt: t0,
      lastSeenAt: t0,
    });
    const normalized = await db.orm.public.NormalizedVersion.create({
      rawVersionId: version.id,
      normalizerVersion: 1,
      status: 'valid',
      reason: null,
      record: {},
      jobKey: randomUUID(),
    });
    await db.orm.public.NormalizedJobSource.create({
      jobId,
      rawItemId: item.id,
      normalizedVersionId: normalized.id,
      linkedAt: t0,
    });
    const extraction = await db.orm.public.JobExtraction.create({
      jobId,
      inputHash: randomUUID(),
      schemaVersion: EXTRACTION_SCHEMA_VERSION,
      promptHash: 'p',
      decisionModel: 'd',
      extractionModel: 'e',
      data: fixtureDocument() as never,
      needsReview: false,
      worldwide: false,
      regionCodes: [],
      countryCodes: [],
      cityIds: [],
      techTags: [],
      mainStackTags: [],
      requiredTags: [],
      niceTags: [],
      costUsd: '0',
    } as never);
    await db.orm.public.NormalizedJob.where({ id: jobId }).updateAll({
      currentExtractionId: extraction.id,
    });
    return jobId;
  }

  /** Rows of a query, each read as JSON. */
  async function rows<T>(text: string): Promise<T[]> {
    const query = `SELECT to_jsonb(t)::text AS v FROM (${text}) t`;
    const found = await db.query(
      db.raw
        .sql(Object.assign([query], { raw: [query] }))
        .returnsRow({ v: 'pg/text@1' })
        .build(),
    );
    return found.map((r) => JSON.parse(r.v as string) as T);
  }

  const lines = () =>
    rows<Line>(
      `SELECT * FROM match_requests ORDER BY priority, "position", target`,
    );
  const line = async (id: string) =>
    (await rows<Line>(`SELECT * FROM match_requests WHERE id = '${id}'`))[0];
  const noLines = () => run([`DELETE FROM match_requests`]);

  /** A job that is only there to be asked for. */
  const plainJob = async (over: Record<string, unknown> = {}) =>
    (
      await db.orm.public.NormalizedJob.create({
        jobKey: randomUUID(),
        kind: 'job',
        status: 'active',
        mergedIntoId: null,
        title: 'Backend Engineer',
        companyName: 'Acme',
        location: 'Berlin, Germany',
        descriptionText: 'We build things.',
        postingUrl: `https://example.com/${randomUUID()}`,
        closed: false,
        fieldSources: {},
        firstSeenAt: t0,
        lastSeenAt: new Date(),
        processingStatus: null,
        normalizerVersion: 1,
        ...over,
      } as never)
    ).id;

  const requestSql = (
    kind: string,
    target: string | null,
    { priority = 0, force = false, reason = 'test' } = {},
  ) =>
    `SELECT request_match('${kind}', ${target ? `'${target}'` : 'NULL'}, '${reason}', ${priority}, ${force})`;
  const request = (...args: Parameters<typeof requestSql>) =>
    run([requestSql(...args)]);

  /** A line for a new plain job; returns the job. */
  async function requested(
    set?: string,
    opts?: Parameters<typeof requestSql>[2],
  ): Promise<string> {
    const jobId = await plainJob();
    await request('job', jobId, opts);
    if (set)
      await run([`UPDATE match_requests SET ${set} WHERE target = '${jobId}'`]);
    return jobId;
  }

  async function claimed(client = db): Promise<ClaimedRequest> {
    const found = await repository(client).claim();
    if (!found) throw new Error('no line was ready');
    return found;
  }

  /** A worker died: the lease of every line it held has run out. */
  const leasesRunOut = () =>
    run([
      `UPDATE match_requests SET "claimedUntil" = now() - interval '1 second' WHERE "claimedUntil" IS NOT NULL`,
    ]);

  const editProfile = (id: string) =>
    `UPDATE profiles SET "yearsOfExperience" = "yearsOfExperience" + 1 WHERE id = '${id}'`;

  /** Waits until `waiting` statements on this database wait for a lock. */
  async function someoneWaits(waiting = 1): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const [{ n }] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (n >= waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('too few statements wait for a lock');
  }

  /** Runs `during` while another transaction, having run `statement`, is still open. */
  async function whileOpen(
    statement: string,
    during: () => Promise<void>,
  ): Promise<void> {
    await other.transaction(async (tx) => {
      await tx.execute(
        tx.raw
          .sql(Object.assign([statement], { raw: [statement] }))
          .affectedCount()
          .build(),
      );
      await during();
    });
  }

  beforeAll(async () => {
    const target = new URL(url!);
    if (
      target.hostname !== '127.0.0.1' ||
      target.pathname !== '/processor_test'
    )
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient(config);
    other = createDatabaseClient(config);
    await run([
      `TRUNCATE processing_attempts, job_extractions, cities, region_countries, tech_tags, regions, countries, role_kinds, seniorities, arrangements, contract_types, engagements, junk_flags CASCADE`,
    ]);
    await db.transaction((tx) =>
      processorListsSeed.run(tx, {} as SeedEnvironmentVariables),
    );
    await run([
      `INSERT INTO iso_languages (code, label) VALUES ('en', 'English') ON CONFLICT (code) DO NOTHING`,
    ]);
  }, 120_000);
  afterAll(async () => {
    await other?.close();
    await db?.close();
  });
  beforeEach(async () => {
    await run([
      `TRUNCATE match_rules, match_requests, webhook_deliveries, webhooks, job_matches, job_fact_conflicts, job_facts, profile_skills, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`,
    ]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('claim', () => {
    it('takes priority, then position, then age', async () => {
      const late = await requested(`priority = 1, "position" = 2`);
      const younger = await requested(
        `priority = 1, "position" = 1, "createdAt" = now() - interval '1 minute'`,
      );
      const older = await requested(
        `priority = 1, "position" = 1, "createdAt" = now() - interval '2 minutes'`,
      );
      const fresh = await requested(`"position" = 9`);
      const order = [];
      for (let i = 0; i < 4; i++) order.push((await claimed()).jobId);
      expect(order).toEqual([fresh, older, younger, late]);
      expect(await repository().claim()).toBeNull();
    });

    it('returns the line as it is stored', async () => {
      const p = await profile();
      await noLines();
      await request('profile', p.id, { force: true });
      const found = await claimed();
      const stored = await line(found.id);
      expect(found).toEqual({
        id: stored.id,
        kind: 'profile',
        jobId: null,
        profileId: p.id,
        force: true,
        seq: 1,
        attempts: 1,
        claimedUntil: new Date(stored.claimedUntil!),
      });
      // To the millisecond: it is the claim's token.
      expect(
        await rows(
          `SELECT id FROM match_requests WHERE "claimedUntil" = '${found.claimedUntil.toISOString()}'`,
        ),
      ).toHaveLength(1);
      const lease = found.claimedUntil.getTime() - Date.now();
      expect(Math.abs(lease - MATCH_REQUESTS.leaseMs)).toBeLessThan(5_000);
    });

    it('two workers never take the same line', async () => {
      for (let i = 0; i < 20; i++) await requested();
      const taken: string[] = [];
      const work = async (client: DatabaseClient) => {
        for (;;) {
          const found = await repository(client).claim();
          // Null while others hold the locks of the last lines, so look again.
          if (found) taken.push(found.id);
          else if (taken.length >= 20) return;
        }
      };
      await Promise.all([work(db), work(other), work(db), work(other)]);
      expect(taken).toHaveLength(20);
      expect(new Set(taken).size).toBe(20);
    });

    it('leaves a line whose notBefore is ahead, a leased one and a failed one', async () => {
      await requested(`"notBefore" = now() + interval '1 minute'`);
      await requested(`"claimedUntil" = now() + interval '1 minute'`);
      await requested(`"failedAt" = now()`);
      expect(await repository().claim()).toBeNull();
      const ready = await requested(
        `"notBefore" = now() - interval '1 second'`,
      );
      expect((await claimed()).jobId).toBe(ready);
    });

    it('takes a line whose lease ran out, and counts the attempt', async () => {
      await requested();
      const first = await claimed();
      expect(first.attempts).toBe(1);
      await leasesRunOut();
      const second = await claimed();
      expect(second).toMatchObject({ id: first.id, seq: 1, attempts: 2 });
    });

    it('a lease that runs out on the fifth attempt fails the line', async () => {
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const jobId = await requested(
        `attempts = 5, "claimedUntil" = now() - interval '1 second'`,
      );
      await requested(
        `attempts = 5, "claimedUntil" = now() - interval '1 second', "lastError" = 'boom'`,
      );
      expect(await repository().claim()).toBeNull();
      const failed = await lines();
      expect(failed.map((l) => l.lastError).sort()).toEqual([
        'boom',
        'the lease ran out',
      ]);
      for (const l of failed)
        expect(l).toMatchObject({
          attempts: 5,
          claimedUntil: null,
          failedAt: expect.any(String),
        });
      expect(logged).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls.flat().join()).toContain(jobId);
      // Never the stored error: it may quote a posting.
      expect(logged.mock.calls.flat().join()).not.toContain('boom');
    });

    it('a fifth attempt that is still running is left alone', async () => {
      await requested(
        `attempts = 5, "claimedUntil" = now() + interval '1 minute'`,
      );
      expect(await repository().claim()).toBeNull();
      expect((await lines())[0].failedAt).toBeNull();
    });

    it('a role waits while its post is processing, and is taken when it is processed', async () => {
      const post = await plainJob({
        kind: 'post',
        processingStatus: 'processing',
      });
      const role = await plainJob({
        kind: 'post_role',
        parentJobId: post,
        roleKey: 'r1',
      });
      await noLines();
      await request('job', role);
      expect(await repository().claim()).toBeNull();
      await run([
        `UPDATE normalized_jobs SET "processingStatus" = 'processed' WHERE id = '${post}'`,
      ]);
      expect((await claimed()).jobId).toBe(role);
    });
  });

  describe('finish and fail', () => {
    it('deletes an unchanged line', async () => {
      await requested();
      expect(await repository().finish(await claimed())).toBe(true);
      expect(await lines()).toEqual([]);
    });

    it('keeps a line asked for again and ends its lease', async () => {
      const jobId = await requested();
      const first = await claimed();
      await request('job', jobId);
      expect((await line(first.id)).claimedUntil).not.toBeNull();
      expect(await repository().finish(first)).toBe(false);
      expect(await line(first.id)).toMatchObject({
        seq: 2,
        attempts: 0,
        claimedUntil: null,
      });
      expect(await claimed()).toMatchObject({ id: first.id, seq: 2 });
    });

    it('waits for a request that is not committed yet, and keeps the line', async () => {
      const jobId = await requested();
      const first = await claimed();
      let finished: Promise<boolean> | undefined;
      await whileOpen(requestSql('job', jobId), async () => {
        finished = repository().finish(first);
        await someoneWaits();
      });
      expect(await finished).toBe(false);
      expect(await line(first.id)).toMatchObject({
        seq: 2,
        claimedUntil: null,
      });
    });

    it("a worker that lost its lease does not end the other's", async () => {
      const jobId = await requested();
      const lost = await claimed();
      await leasesRunOut();
      const current = await claimed(other);
      const before = await line(current.id);

      expect(await repository().fail(lost, 'late')).toBe('retry');
      expect(await line(current.id)).toEqual(before);

      await request('job', jobId);
      const asked = await line(current.id);
      expect(await repository().fail(lost, 'late')).toBe('requested_again');
      expect(await repository().finish(lost)).toBe(false);
      expect(await line(current.id)).toEqual(asked);
      expect(asked.claimedUntil).toBe(before.claimedUntil);
    });

    it('sets the delays 30 s, 2 min, 10 min, 30 min, then fails', async () => {
      await requested();
      for (const seconds of [30, 120, 600, 1800]) {
        const found = await claimed();
        const start = Date.now();
        expect(await repository().fail(found, 'boom')).toBe('retry');
        const stored = await line(found.id);
        expect(stored).toMatchObject({
          lastError: 'boom',
          failedAt: null,
          claimedUntil: null,
        });
        // Within 5 s.
        expect(
          (new Date(stored.notBefore!).getTime() - start) / 1000,
        ).toBeCloseTo(seconds, -1);
        expect(await repository().claim()).toBeNull();
        await run([`UPDATE match_requests SET "notBefore" = now()`]);
      }
      const last = await claimed();
      expect(last.attempts).toBe(5);
      expect(await repository().fail(last, 'boom')).toBe('failed');
      expect(await line(last.id)).toMatchObject({
        attempts: 5,
        lastError: 'boom',
        failedAt: expect.any(String),
        claimedUntil: null,
      });
      expect(await repository().claim()).toBeNull();
    });

    it('stores at most 500 characters of an error, without the NUL Postgres refuses', async () => {
      await requested();
      const found = await claimed();
      await repository().fail(found, `\u0000${'x'.repeat(600)}`);
      expect((await line(found.id)).lastError).toBe('x'.repeat(500));
    });

    it('a request during a failing run is not marked failed', async () => {
      const jobId = await requested(`attempts = 4`);
      const last = await claimed();
      expect(last.attempts).toBe(5);
      await request('job', jobId);
      expect(await repository().fail(last, 'boom')).toBe('requested_again');
      expect(await line(last.id)).toMatchObject({
        seq: 2,
        attempts: 0,
        lastError: null,
        notBefore: null,
        failedAt: null,
        claimedUntil: null,
      });
      expect((await claimed()).attempts).toBe(1);
    });

    it('asking for a failed line makes it ready again', async () => {
      const jobId = await requested(`attempts = 4`);
      const last = await claimed();
      expect(await repository().fail(last, 'boom')).toBe('failed');
      await request('job', jobId);
      expect(await claimed()).toMatchObject({
        id: last.id,
        seq: 2,
        attempts: 1,
      });
    });
  });

  describe('expand', () => {
    /** Asks for the profile or for all, and claims that line. */
    async function claimedExpansion(
      kind: 'profile' | 'all',
      target: string | null,
    ): Promise<ClaimedRequest> {
      await request(kind, target, { reason: 'why' });
      const found = await claimed();
      expect(found.kind).toBe(kind);
      return found;
    }

    it('a profile line becomes one line per job without a current decision, last seen first', async () => {
      const old = await job();
      const recent = await job();
      await run([
        `UPDATE normalized_jobs SET "lastSeenAt" = now() - interval '2 days' WHERE id = '${old}'`,
      ]);
      const p = await profile();
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      expect(await repository().expand(found)).toBe(2);
      const expected = {
        kind: 'job',
        reason: 'why',
        priority: 1,
        force: false,
      };
      expect(await lines()).toMatchObject([
        { ...expected, target: recent, position: 1, seq: 1, attempts: 0 },
        { ...expected, target: old, position: 2, seq: 1, attempts: 0 },
      ]);
      expect((await claimed()).jobId).toBe(recent);
    });

    it('leaves out a job already decided, an expired one and one unseen for 8 days', async () => {
      const p = await profile();
      await engine().matchJob(await job());
      const expired = await job();
      const unseen = await job();
      const missing = await job();
      await run([
        `UPDATE normalized_jobs SET "expiresAt" = now() - interval '1 minute' WHERE id = '${expired}'`,
        `UPDATE normalized_jobs SET "lastSeenAt" = now() - interval '8 days' WHERE id = '${unseen}'`,
      ]);
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      expect(await repository().expand(found)).toBe(1);
      expect((await lines()).map((l) => l.target)).toEqual([missing]);
    });

    it("leaves out a closed job, and another profile's missing decision", async () => {
      const p = await profile();
      const second = await profile();
      const closed = await job();
      const missing = await job();
      await engine().matchJob(closed);
      await engine().matchJob(missing);
      await run(
        [
          `UPDATE job_facts SET closed = true WHERE "jobId" = '${closed}'`,
          `DELETE FROM job_matches WHERE "jobId" = '${closed}'`,
          `DELETE FROM job_matches WHERE "profileId" = '${second.id}'`,
        ],
        true,
      );
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      expect(await repository().expand(found)).toBe(0);
      const other = await claimedExpansion('profile', second.id);
      expect(await repository().expand(other)).toBe(1);
      expect((await lines()).map((l) => l.target)).toEqual([missing]);
    });

    it('raises seq on a line that is running', async () => {
      const p = await profile();
      const jobId = await job();
      await engine().matchJob(jobId);
      await noLines();
      await request('job', jobId);
      const running = await claimed();
      const lease = (await line(running.id)).claimedUntil;

      // The profile changes while the job is decided on the old one.
      await run([
        editProfile(p.id),
        // One edit asks for both, and which is claimed first is not defined.
        `DELETE FROM match_requests WHERE kind = 'searches'`,
      ]);
      const profileLine = await claimed();
      expect(profileLine).toMatchObject({ kind: 'profile', profileId: p.id });
      expect(await repository().expand(profileLine)).toBe(1);
      expect(await line(running.id)).toMatchObject({
        seq: 2,
        attempts: 0,
        claimedUntil: lease,
      });

      expect(await repository().finish(running)).toBe(false);
      expect(await claimed()).toMatchObject({ jobId, seq: 2 });
    });

    it('keeps priority 0 and force on an existing line', async () => {
      const p = await profile();
      const jobId = await job();
      await noLines();
      await request('job', jobId, { force: true });
      await run([
        `UPDATE match_requests SET attempts = 5, "failedAt" = now(), "lastError" = 'boom', "notBefore" = now()`,
      ]);
      const found = await claimedExpansion('profile', p.id);
      expect(await repository().expand(found)).toBe(1);
      expect(await lines()).toMatchObject([
        {
          target: jobId,
          priority: 0,
          position: 0,
          force: true,
          seq: 2,
          attempts: 0,
          failedAt: null,
          lastError: null,
          notBefore: null,
        },
      ]);
    });

    // `expand` repeats what `request_match` does on a line that is there already.
    it.each([
      [
        'failed',
        `priority = 2, attempts = 5, "failedAt" = now(), "lastError" = 'boom', "notBefore" = now()`,
      ],
      [
        'leased',
        `priority = 1, attempts = 1, "claimedUntil" = '2099-01-01T00:00:00Z'`,
      ],
      ['at priority 0 with force', `priority = 0, force = true`],
    ])(
      'changes a line that is %s as request_match does',
      async (_name, state) => {
        const p = await profile();
        const jobId = await job();
        /** The job's line in that state, long unchanged, and what `ask` makes of it. */
        const after = async (ask: () => Promise<unknown>) => {
          await noLines();
          await request('job', jobId, { reason: 'before' });
          await run([
            `UPDATE match_requests SET ${state}, seq = 3, "position" = 5,
              "createdAt" = '2026-11-01T08:00:00Z', "updatedAt" = '2026-11-01T08:00:00Z'`,
          ]);
          const [before] = await lines();
          await ask();
          const [{ id, position, updatedAt, ...rest }, ...others] = await rows<
            Line & { updatedAt: string }
          >(`SELECT * FROM match_requests WHERE kind = 'job'`);
          expect(others).toEqual([]);
          expect(id).toBe(before.id);
          return {
            position,
            // Every other column, so a new one is compared too.
            line: {
              ...rest,
              touched: Date.now() - Date.parse(updatedAt) < 60_000,
            },
          };
        };

        const expanded = await after(async () => {
          // Asked for by hand, so its own claim cannot take the job's line.
          await request('profile', p.id, { reason: 'why' });
          const own = (await lines()).find((l) => l.kind === 'profile')!;
          expect(
            await repository().expand({
              id: own.id,
              kind: 'profile',
              jobId: null,
              profileId: p.id,
              force: false,
              seq: own.seq,
              attempts: 1,
              claimedUntil: new Date(),
            }),
          ).toBe(1);
        });
        const requestedAgain = await after(() =>
          request('job', jobId, { reason: 'why', priority: 1 }),
        );
        expect(expanded.line).toEqual(requestedAgain.line);
        expect(expanded.line).toMatchObject({ seq: 4, touched: true });
        // The place in its run, and the front.
        expect([expanded.position, requestedAgain.position]).toEqual([1, 0]);
      },
    );

    it('an unpublished profile expands to nothing and its line goes', async () => {
      const p = await profile();
      await job();
      await run([`UPDATE profiles SET state = 'draft' WHERE id = '${p.id}'`]);
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      expect(await repository().expand(found)).toBe(0);
      expect(await lines()).toEqual([]);
    });

    it("a deleted profile's line is gone and finish does nothing", async () => {
      const p = await profile();
      await job();
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      await run([`DELETE FROM profiles WHERE id = '${p.id}'`]);
      expect(await lines()).toEqual([]);
      expect(await repository().expand(found)).toBe(0);
      expect(await repository().finish(found)).toBe(false);
      expect(await repository().fail(found, 'boom')).toBe('retry');
      expect(await lines()).toEqual([]);
    });

    it("all covers stale facts and any profile's missing decision", async () => {
      await profile();
      const second = await profile();
      const current = await job();
      const staleFacts = await job();
      const undecided = await job();
      for (const id of [current, staleFacts, undecided])
        await engine().matchJob(id);
      await run(
        [
          `UPDATE normalized_jobs SET "factsInputVersion" = "factsInputVersion" + 1 WHERE id = '${staleFacts}'`,
          `DELETE FROM job_matches WHERE "jobId" = '${undecided}' AND "profileId" = '${second.id}'`,
        ],
        true,
      );
      await noLines();
      const found = await claimedExpansion('all', null);
      expect(await repository().expand(found)).toBe(2);
      expect((await lines()).map((l) => l.target).sort()).toEqual(
        [staleFacts, undecided].sort(),
      );
    });

    it('a profile edited during the expansion keeps its line', async () => {
      const p = await profile();
      const jobId = await job();
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      let expanded: Promise<number> | undefined;
      // The expansion stops at the job someone else holds. The edit does not wait for it.
      await whileOpen(
        `SELECT id FROM normalized_jobs WHERE id = '${jobId}' FOR UPDATE`,
        async () => {
          expanded = repository().expand(found);
          await someoneWaits();
          await run([editProfile(p.id)]);
        },
      );
      expect(await expanded).toBe(1);
      expect(await line(found.id)).toMatchObject({
        kind: 'profile',
        seq: 2,
        claimedUntil: null,
      });
      expect((await lines()).map((l) => l.kind).sort()).toEqual([
        'job',
        'profile',
        'searches',
      ]);
    });

    it('waits for a job before it holds any line, so ingest can ask for that job', async () => {
      const p = await profile();
      const jobId = await job();
      await noLines();
      const found = await claimedExpansion('profile', p.id);
      let expanded: Promise<number> | undefined;
      await other.transaction(async (tx) => {
        const query = async (text: string) =>
          tx.execute(
            tx.raw
              .sql(Object.assign([text], { raw: [text] }))
              .affectedCount()
              .build(),
          );
        await query(
          `SELECT id FROM normalized_jobs WHERE id = '${jobId}' FOR UPDATE`,
        );
        expanded = repository().expand(found);
        await someoneWaits();
        // Fails here when the expansion holds the job's line already: that is a deadlock.
        await query(`SET LOCAL lock_timeout = '300ms'`);
        await query(requestSql('job', jobId));
      });
      expect(await expanded).toBe(1);
      expect(await lines()).toMatchObject([
        { target: jobId, priority: 0, seq: 2 },
      ]);
    });
  });

  describe('rules', () => {
    const stored = () =>
      rows<{ matcherVersion: number; factsVersion: number }>(
        `SELECT "matcherVersion", "factsVersion" FROM match_rules`,
      );
    const now = {
      matcherVersion: MATCHER_VERSION,
      factsVersion: FACTS_VERSION,
    };
    const lastRequested = (matcher: number, facts: number) =>
      run([
        `INSERT INTO match_rules (id, "matcherVersion", "factsVersion") VALUES (1, ${matcher}, ${facts})
          ON CONFLICT (id) DO UPDATE SET "matcherVersion" = ${matcher}, "factsVersion" = ${facts}`,
      ]);

    it.each([
      ['first start requests all', null],
      ['a higher matcher version', [MATCHER_VERSION - 1, FACTS_VERSION]],
      ['a higher facts version', [MATCHER_VERSION, FACTS_VERSION - 1]],
      [
        'one version higher and one lower',
        [MATCHER_VERSION - 1, FACTS_VERSION + 1],
      ],
    ] as const)('%s', async (_name, versions) => {
      if (versions) await lastRequested(versions[0], versions[1]);
      expect(await repository().requestNewRules()).toBe('requested');
      expect(await lines()).toMatchObject([
        {
          kind: 'all',
          target: 'all',
          reason: 'new_rules',
          priority: 0,
          force: false,
          seq: 1,
        },
      ]);
      expect(await stored()).toEqual([now]);
    });

    it.each([
      [MATCHER_VERSION + 1, FACTS_VERSION],
      [MATCHER_VERSION, FACTS_VERSION + 1],
    ])(
      'a rollback saves and requests nothing (from %i, %i)',
      async (matcher, facts) => {
        await lastRequested(matcher, facts);
        expect(await repository().requestNewRules()).toBe('rolled_back');
        expect(await lines()).toEqual([]);
        expect(await stored()).toEqual([now]);
      },
    );

    it('coming back requests again', async () => {
      await lastRequested(MATCHER_VERSION + 1, FACTS_VERSION);
      expect(await repository().requestNewRules()).toBe('rolled_back');
      // The newer code starts again: for it, the stored version is the lower one.
      await lastRequested(MATCHER_VERSION - 1, FACTS_VERSION);
      expect(await repository().requestNewRules()).toBe('requested');
      expect(await lines()).toHaveLength(1);
    });

    it('the same versions do nothing', async () => {
      await lastRequested(MATCHER_VERSION, FACTS_VERSION);
      expect(await repository().requestNewRules()).toBe('current');
      expect(await lines()).toEqual([]);
    });

    it('two workers starting at once request once', async () => {
      const results = await Promise.all([
        repository().requestNewRules(),
        repository(other).requestNewRules(),
      ]);
      expect(results.sort()).toEqual(['current', 'requested']);
      expect(await lines()).toMatchObject([{ kind: 'all', seq: 1 }]);
    });
  });

  describe('requests', () => {
    it('requestJobs ignores an unknown id and, with skipFailed, a failed line', async () => {
      const failed = await requested(`"failedAt" = now()`);
      const fresh = await plainJob();
      const ids = [failed, randomUUID(), fresh, fresh];
      const opts = { reason: 'check', force: true, priority: 1 };
      expect(
        await repository().requestJobs(ids, { ...opts, skipFailed: true }),
      ).toBe(1);
      expect(await lines()).toMatchObject([
        { target: failed, seq: 1, failedAt: expect.any(String) },
        {
          target: fresh,
          reason: 'check',
          force: true,
          priority: 1,
          seq: 1,
        },
      ]);
      expect(await repository().requestJobs(ids, opts)).toBe(2);
      expect((await lines()).map((l) => [l.target, l.seq, l.failedAt])).toEqual(
        [
          [failed, 2, null],
          [fresh, 2, null],
        ],
      );
      expect(await repository().requestJobs([], opts)).toBe(0);
    });

    it('requestSearches asks for the profiles that exist', async () => {
      const p = await profile();
      await noLines();
      expect(
        await repository().requestSearches([p.id, randomUUID()], 'check'),
      ).toBe(1);
      expect(await lines()).toMatchObject([
        { kind: 'searches', target: p.id, reason: 'check', priority: 1 },
      ]);
    });

    it('peek reads a line without claiming it, and deleteIfUnchanged minds seq', async () => {
      expect(await repository().peek(randomUUID())).toBeNull();
      const jobId = await requested(undefined, { force: true });
      const seen = await repository().peek(jobId);
      const [stored] = await lines();
      expect(seen).toEqual({ id: stored.id, seq: 1, force: true });
      expect(stored).toMatchObject({ attempts: 0, claimedUntil: null });
      await request('job', jobId);
      expect(await repository().deleteIfUnchanged(stored.id, 1)).toBe(false);
      expect(await repository().deleteIfUnchanged(stored.id, 2)).toBe(true);
      expect(await lines()).toEqual([]);
    });
  });

  describe('a Redis run and a claimed run of one job at once', () => {
    // Sending was switched on once but is off now: an email row is created, and nothing sends.
    beforeEach(() =>
      run([
        `TRUNCATE email_sends, gmail_connections CASCADE`,
        `UPDATE email_runtime SET "sendingOn" = false, "firstOnAt" = now() - interval '30 days' WHERE id = 1`,
      ]),
    );
    afterAll(() =>
      run([
        `TRUNCATE email_sends, gmail_connections CASCADE`,
        `UPDATE email_runtime SET "sendingOn" = false, "firstOnAt" = NULL WHERE id = 1`,
      ]),
    );

    /** A published profile with post search on, whose role emails can be sent. */
    async function sender(): Promise<{ id: string; userId: string }> {
      const p = await profile();
      await run([
        `UPDATE profiles SET "postSearch" = true WHERE id = '${p.id}'`,
        `UPDATE profiles SET "postSearchOnAt" = now() - interval '1 day' WHERE id = '${p.id}'`,
        `INSERT INTO gmail_connections
            ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", "expiresAt",
             status, "sendingSince", "createdAt", "updatedAt")
          VALUES ('${p.userId}', 'me@gmail.test', 'not-a-token', '{}', now() - interval '30 days',
            now() + interval '6 days', 'connected', now() - interval '30 days', now(), now())`,
      ]);
      return p;
    }

    /** A role of a hiring post with a contact email, which `sender` qualifies for. */
    async function role(): Promise<string> {
      const postId = await plainJob({
        kind: 'post',
        processingStatus: 'processed',
        postSources: {
          sources: [
            { author: { key: 'profile:jane', name: 'Jane' }, original: null },
          ],
        },
      });
      const extraction = async (over: Record<string, unknown>) =>
        (
          await db.orm.public.JobExtraction.create({
            jobId: postId,
            inputHash: randomUUID(),
            schemaVersion: EXTRACTION_SCHEMA_VERSION,
            promptHash: 'p',
            decisionModel: 'd',
            extractionModel: 'e',
            data: fixtureDocument() as never,
            needsReview: false,
            worldwide: false,
            regionCodes: [],
            countryCodes: [],
            cityIds: [],
            techTags: [],
            mainStackTags: [],
            requiredTags: [],
            niceTags: [],
            costUsd: '0',
            ...over,
          } as never)
        ).id;
      await db.orm.public.NormalizedJob.where({ id: postId }).updateAll({
        currentExtractionId: await extraction({
          schemaVersion: 1,
          data: {
            roles: [{ roleKey: 'r1', howToApply: { email: 'jobs@acme.test' } }],
          },
          docType: 'post',
          verdict: 'hiring',
          verdictReason: 'hiring',
          verdictConfidence: 'sure',
        }),
      });
      const document = fixtureDocument();
      return plainJob({
        kind: 'post_role',
        parentJobId: postId,
        roleKey: 'r1',
        location: null,
        firstSeenAt: new Date(),
        postedAt: new Date(Date.now() - 86_400_000),
        processingStatus: 'processed',
        currentExtractionId: await extraction({
          data: {
            ...document,
            position: {
              ...document.position,
              value: {
                roleKind: 'backend_engineer',
                title: 'Backend Engineer',
              },
            },
            openings: document.openings.map((opening) => ({
              ...opening,
              scope: { kind: 'anywhere', places: [], quote: 'Remote' },
            })),
          },
        }),
      });
    }

    /**
     * Starts both runs and, once each has read its inputs and waits to save, runs `meanwhile`
     * in the transaction that holds the job. Returns what the claimed run said.
     */
    async function both(jobId: string, meanwhile?: string) {
      const queues = {
        webhooks: { enqueue: vi.fn(async () => undefined) },
        emails: { enqueue: vi.fn(async (_id: string) => undefined) },
      };
      const found = await claimed();
      expect(found.jobId).toBe(jobId);
      let runs!: Promise<[unknown, string]>;
      await other.transaction(async (tx) => {
        const query = (statement: string) =>
          tx.execute(
            tx.raw
              .sql(Object.assign([statement], { raw: [statement] }))
              .affectedCount()
              .build(),
          );
        await query(
          `SELECT id FROM normalized_jobs WHERE id = '${jobId}' FOR UPDATE`,
        );
        runs = Promise.all([
          processMatchJob({ name: 'match-job', data: { jobId } }, {
            ...queues,
            requests: repository(),
            service: engine(),
          } as never),
          runRequest(found, {
            ...queues,
            requests: repository(),
            service: engine(),
            searches: { applyOne: vi.fn() },
          }),
        ]);
        // A run that fails before it waits is reported by the await below.
        runs.catch(() => undefined);
        await someoneWaits(2);
        if (meanwhile) await query(meanwhile);
      });
      const [outcome, result] = await runs;
      expect(outcome).toMatchObject({ status: 'matched' });
      return { result, handedOn: queues.emails.enqueue.mock.calls };
    }

    /** Each decision of the job, and whether it was made on what is current now. */
    const decisions = (jobId: string) =>
      rows(
        `SELECT m."profileId", m.outcome,
            m."profileVersion" = p."matchVersion" AND m."matcherVersion" = ${MATCHER_VERSION}
              AND m."factsHash" = f."factsHash" AND m."extractionId" = j."currentExtractionId"
              AND f."inputVersion" = j."factsInputVersion" AS current
          FROM job_matches m JOIN profiles p ON p.id = m."profileId"
          JOIN normalized_jobs j ON j.id = m."jobId" JOIN job_facts f ON f."jobId" = j.id
          WHERE m."jobId" = '${jobId}'`,
      );
    const emails = () =>
      rows<{ id: string; userId: string }>(
        `SELECT id, "userId" FROM email_sends`,
      );

    it('leave one row per profile, one email row and no line', async () => {
      const mails = await sender();
      const plain = await profile();
      const jobId = await role();
      await noLines();
      await request('job', jobId);

      const { result, handedOn } = await both(jobId);

      // Never a failure; whichever run ends first deletes the line.
      expect(['done', 'requested_again']).toContain(result);
      const stored = await decisions(jobId);
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining(
          [mails.id, plain.id].map((profileId) => ({
            profileId,
            outcome: 'qualified',
            current: true,
          })),
        ),
      );
      const sent = await emails();
      expect(sent).toMatchObject([{ userId: mails.userId }]);
      expect(handedOn).toEqual([[sent[0].id]]);
      expect(await lines()).toEqual([]);
    });

    it('decide on a change made meanwhile, and keep its line for one more run', async () => {
      await sender();
      const jobId = await role();
      await noLines();
      await request('job', jobId);

      const { result } = await both(
        jobId,
        `UPDATE normalized_jobs SET "factsInputVersion" = "factsInputVersion" + 1 WHERE id = '${jobId}'`,
      );

      expect(result).toBe('requested_again');
      expect(await decisions(jobId)).toMatchObject([{ current: true }]);
      expect(await emails()).toHaveLength(1);
      expect(await lines()).toMatchObject([
        { target: jobId, seq: 2, claimedUntil: null, failedAt: null },
      ]);
    });
  });
});
