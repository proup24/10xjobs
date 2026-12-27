import { randomUUID } from 'node:crypto';
import {
  createDatabaseClient,
  type DatabaseClient,
  processorListsSeed,
} from '@xjobs/database';
import { Channel } from 'src/common/enums';
import type { SeedEnvironmentVariables } from 'src/config';
import type { DatabaseService } from 'src/database';
import { EXTRACTION_SCHEMA_VERSION } from 'src/modules/processor/schema';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { PrismaCheckRunsRepository } from './check-runs.repository';
import { checkMatches, createMatcher } from './run-check';
import { ScheduledMatchCheck } from './scheduled-check';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-11-01T08:00:00Z');

describe.skipIf(!url)('scheduled match check in PostgreSQL', () => {
  let db: DatabaseClient;
  const config = {
    url: url!,
    connectionTimeoutMs: 3000,
    idleTimeoutMs: 1000,
    slowQueryMs: 60000,
    logQueries: false,
  };
  /** The scheduled check; `between` runs after the read-only check and before it acts. */
  const scheduled = (between?: () => Promise<unknown>) => {
    const database = { db } as DatabaseService;
    return new ScheduledMatchCheck(
      database,
      new PrismaCheckRunsRepository(database),
      async (client, opts) => {
        const report = await checkMatches(client, opts);
        await between?.();
        return report;
      },
    );
  };
  /** The engine's matcher, on the real clock. */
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

  /** Everything changed 10 minutes ago, and no line is open. */
  const settle = () =>
    run(
      [
        `DELETE FROM match_requests`,
        ...['normalized_jobs', 'profiles', 'users', 'job_facts'].map(
          (t) => `UPDATE ${t} SET "updatedAt" = now() - interval '10 minutes'`,
        ),
        `UPDATE profiles SET "searchesVersion" = "matchVersion"`,
      ],
      true,
    );

  /** A profile and a job decided for it, both settled. */
  async function decided() {
    const p = await profile();
    const jobId = await job();
    await engine().matchJob(jobId);
    await settle();
    return { p, jobId };
  }

  /** An input of the job changed and no trigger noticed. */
  const changeUnseen = (jobId: string) =>
    run(
      [
        `UPDATE normalized_jobs SET "factsInputVersion" = "factsInputVersion" + 1 WHERE id = '${jobId}'`,
      ],
      true,
    );

  beforeAll(async () => {
    const target = new URL(url!);
    if (
      target.hostname !== '127.0.0.1' ||
      target.pathname !== '/processor_test'
    )
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient(config);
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
    await db?.close();
  });
  beforeEach(async () => {
    await run([
      `TRUNCATE match_check_runs, match_requests, webhook_deliveries, webhooks, job_matches, job_fact_conflicts, job_facts, profile_skills, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`,
    ]);
  });

  /** The rows of a query, as JSON. */
  async function read<T>(query: string): Promise<T[]> {
    const text = `SELECT to_jsonb(q) AS v FROM (${query}) q`;
    const rows = await db.query(
      db.raw
        .sql(Object.assign([text], { raw: [text] }))
        .returnsRow({ v: 'pg/jsonb@1' })
        .build(),
    );
    return rows.map((r) => r.v as unknown as T);
  }

  interface Run {
    kind: string;
    startedAt: string;
    finishedAt: string | null;
    clean: boolean | null;
    counts: Record<string, number> | null;
    examples: Record<string, unknown>[] | null;
    error: string | null;
  }
  const runs = () =>
    read<Run>(`SELECT * FROM match_check_runs ORDER BY "startedAt"`);
  const lines = () =>
    read<Record<string, unknown>>(
      `SELECT kind, target, reason, priority, force, seq, "failedAt" IS NOT NULL AS failed
        FROM match_requests ORDER BY kind, target`,
    );
  const matches = () =>
    read<{ jobId: string }>(`SELECT "jobId" FROM job_matches`);

  const flipOutcomes = `UPDATE job_matches SET outcome = CASE outcome WHEN 'rejected' THEN 'qualified' ELSE 'rejected' END`;

  const zeros = {
    stale: 0,
    searchesBehind: 0,
    failed: 0,
    waiting: 0,
    asked: 0,
    sampled: 0,
    recomputed: 0,
    dropped: 0,
    notComputed: 0,
    differences: 0,
    rates: 0,
    newCity: 0,
    requestedJobs: 0,
    requestedSearches: 0,
    deletedMatches: 0,
  };

  it('stores a clean run', async () => {
    await decided();
    expect(await scheduled().run('stale')).toEqual({
      clean: true,
      counts: zeros,
    });
    const [run] = await runs();
    expect(run).toMatchObject({
      kind: 'stale',
      clean: true,
      counts: zeros,
      examples: [],
      error: null,
    });
    expect(Date.parse(run.finishedAt!)).toBeGreaterThanOrEqual(
      Date.parse(run.startedAt),
    );
    expect(await lines()).toEqual([]);
  });

  it('records a planted stale job and requests it', async () => {
    const { jobId } = await decided();
    await changeUnseen(jobId);
    const counts = { ...zeros, stale: 1, requestedJobs: 1 };
    expect(await scheduled().run('stale')).toEqual({ clean: false, counts });
    expect(await runs()).toMatchObject([
      {
        kind: 'stale',
        clean: false,
        counts,
        examples: [{ found: 'stale', jobId, test: 'facts_inputs' }],
        error: null,
      },
    ]);
    expect(await lines()).toEqual([
      {
        kind: 'job',
        target: jobId,
        reason: 'check_stale',
        priority: 1,
        force: false,
        seq: 1,
        failed: false,
      },
    ]);
  });

  it('records a changed outcome and requests it with force', async () => {
    const { p, jobId } = await decided();
    await run([flipOutcomes]);
    const { clean, counts } = await scheduled().run('recompute');
    expect(clean).toBe(false);
    expect(counts).toEqual({
      ...zeros,
      asked: 500,
      sampled: 1,
      recomputed: 1,
      differences: 1,
      requestedJobs: 1,
    });
    expect((await runs())[0]).toMatchObject({
      kind: 'recompute',
      clean: false,
      examples: [
        {
          found: 'difference',
          jobId,
          profileId: p.id,
          kind: 'decision',
          fields: ['outcome'],
        },
      ],
    });
    expect(await lines()).toMatchObject([
      {
        kind: 'job',
        target: jobId,
        reason: 'check_difference',
        priority: 1,
        force: true,
      },
    ]);
  });

  it('requests a job once when two profiles differ', async () => {
    await profile();
    const { jobId } = await decided();
    await run([flipOutcomes]);
    const { counts } = await scheduled().run('recompute');
    expect(counts).toMatchObject({ differences: 2, requestedJobs: 1 });
    expect(await lines()).toMatchObject([{ target: jobId, seq: 1 }]);
  });

  it('requests the searches of a profile that is behind', async () => {
    const { p } = await decided();
    await run([`UPDATE profiles SET "searchesVersion" = NULL`], true);
    const { clean, counts } = await scheduled().run('stale');
    expect(clean).toBe(false);
    expect(counts).toEqual({
      ...zeros,
      searchesBehind: 1,
      requestedSearches: 1,
    });
    expect((await runs())[0].examples).toEqual([
      { found: 'searches_behind', profileId: p.id },
    ]);
    expect(await lines()).toMatchObject([
      { kind: 'searches', target: p.id, reason: 'check_searches', priority: 1 },
    ]);
  });

  it('lists a new city apart, stays clean, and requests the job', async () => {
    await profile();
    const jobId = await job();
    const places = [{ rawItemId: 'r1', countryCode: 'DE', city: 'Berlin' }];
    await run(
      [`UPDATE normalized_jobs SET places = '${JSON.stringify(places)}'`],
      true,
    );
    await engine().matchJob(jobId);
    await settle();
    try {
      await run([
        `INSERT INTO cities (id, name, "nameKey", "countryCode", aliases, status, occurrences, "firstSeenAt")
          VALUES ('${randomUUID()}', 'Berlin', 'berlin', 'DE', '{}', 'proposed', 1, now())`,
      ]);
      const { clean, counts } = await scheduled().run('recompute');
      expect(clean).toBe(true);
      expect(counts).toMatchObject({
        differences: 0,
        newCity: 1,
        requestedJobs: 1,
      });
      expect((await runs())[0]).toMatchObject({
        clean: true,
        examples: [{ found: 'new_city', jobId, fields: ['factsHash'] }],
      });
      expect(await lines()).toMatchObject([
        { target: jobId, reason: 'check_difference', force: true },
      ]);
    } finally {
      await run([`DELETE FROM cities`]);
    }
  });

  it('deletes leftover matches, but not of a job active again', async () => {
    const { jobId: merged } = await decided();
    const again = await job();
    await engine().matchJob(again);
    await settle();
    await run(
      [`UPDATE normalized_jobs SET "processingStatus" = 'archived'`],
      true,
    );
    const { clean, counts } = await scheduled(() =>
      run(
        [
          `UPDATE normalized_jobs SET "processingStatus" = 'processed' WHERE id = '${again}'`,
        ],
        true,
      ),
    ).run('stale');
    expect(clean).toBe(false);
    expect(counts).toEqual({ ...zeros, stale: 2, deletedMatches: 1 });
    expect(await matches()).toEqual([{ jobId: again }]);
    expect((await runs())[0].examples).toEqual(
      [merged, again]
        .sort()
        .map((jobId) => ({ found: 'stale', jobId, test: 'leftover_matches' })),
    );
    expect(await lines()).toEqual([]);
  });

  it("deletes an archived job's matches and requests a stale job in one run", async () => {
    const { jobId: archived } = await decided();
    const stale = await job();
    await engine().matchJob(stale);
    await settle();
    await run(
      [
        `UPDATE normalized_jobs SET "processingStatus" = 'archived' WHERE id = '${archived}'`,
      ],
      true,
    );
    await changeUnseen(stale);
    const { counts } = await scheduled().run('stale');
    expect(counts).toEqual({
      ...zeros,
      stale: 2,
      requestedJobs: 1,
      deletedMatches: 1,
    });
    expect(await matches()).toEqual([{ jobId: stale }]);
    expect(await lines()).toMatchObject([
      { kind: 'job', target: stale, reason: 'check_stale', seq: 1 },
    ]);
  });

  it('does not request a job whose line failed', async () => {
    const { jobId } = await decided();
    await changeUnseen(jobId);
    const failedLine = () =>
      run([
        `SELECT request_match('job', '${jobId}', 'test', 0, false)`,
        `UPDATE match_requests SET "failedAt" = now(), "lastError" = 'boom'`,
      ]);
    const untouched = [{ target: jobId, reason: 'test', seq: 1, failed: true }];
    // Failed between the check and what it asks for.
    const late = await scheduled(failedLine).run('stale');
    expect(late.counts).toMatchObject({ stale: 1, requestedJobs: 0 });
    expect(await lines()).toMatchObject(untouched);
    // Failed before the check.
    const { clean, counts } = await scheduled().run('stale');
    expect(clean).toBe(false);
    expect(counts).toEqual({ ...zeros, failed: 1 });
    expect((await runs())[1].examples).toEqual([
      { found: 'failed', kind: 'job', target: jobId },
    ]);
    expect(await lines()).toMatchObject(untouched);
  });

  it('records a waiting line and leaves it alone', async () => {
    const { jobId } = await decided();
    await run([
      `SELECT request_match('job', '${jobId}', 'test', 0, false)`,
      `UPDATE match_requests SET "updatedAt" = now() - interval '16 minutes'`,
    ]);
    const { counts } = await scheduled().run('stale');
    expect(counts).toEqual({ ...zeros, waiting: 1 });
    expect((await runs())[0].examples).toEqual([
      { found: 'waiting', kind: 'job', target: jobId },
    ]);
    expect(await lines()).toMatchObject([{ reason: 'test', seq: 1 }]);
  });

  it('an exchange-rate difference requests nothing', async () => {
    const setRates = (perUsd: number) =>
      run([
        `INSERT INTO exchange_rates (currency, "perUsd", "fetchedAt") VALUES ('EUR', ${perUsd}, now()), ('USD', 1, now())
          ON CONFLICT (currency) DO UPDATE SET "perUsd" = EXCLUDED."perUsd", "fetchedAt" = now()`,
      ]);
    await profile();
    await run([
      `UPDATE profiles SET "salaryMin" = 100000, "salaryCurrency" = 'USD', "salaryPeriod" = 'year'`,
    ]);
    const jobId = await job();
    try {
      await setRates(0.5);
      await engine().matchJob(jobId);
      await settle();
      await setRates(2);
      const { clean, counts } = await scheduled().run('recompute');
      expect(clean).toBe(true);
      expect(counts).toMatchObject({
        differences: 0,
        rates: 1,
        requestedJobs: 0,
      });
      expect((await runs())[0].examples).toEqual([]);
      expect(await lines()).toEqual([]);
    } finally {
      await run([`DELETE FROM exchange_rates`]);
    }
  });

  it('keeps 50 examples and the full count', async () => {
    await profile();
    for (let n = 0; n < 51; n++) await job();
    await settle();
    const { counts } = await scheduled().run('stale');
    expect(counts).toEqual({ ...zeros, stale: 51, requestedJobs: 51 });
    expect((await runs())[0].examples).toHaveLength(50);
    expect(await lines()).toHaveLength(51);
  }, 30_000);

  it('a check that throws is stored with its error and is not clean', async () => {
    const thrown = new TypeError('boom');
    await expect(
      scheduled(() => Promise.reject(thrown)).run('stale'),
    ).rejects.toBe(thrown);
    expect(await runs()).toMatchObject([
      {
        kind: 'stale',
        finishedAt: expect.any(String),
        clean: false,
        counts: null,
        examples: null,
        error: 'TypeError',
      },
    ]);
  });

  it('a run that cannot store its result repairs nothing', async () => {
    const { jobId } = await decided();
    await changeUnseen(jobId);
    await expect(
      scheduled(() => run([`DELETE FROM match_check_runs`])).run('stale'),
    ).rejects.toThrow(/no open run/);
    expect(await lines()).toEqual([]);
    expect(await runs()).toEqual([]);
  });

  it("no example or error holds a posting's text", async () => {
    const { jobId } = await decided();
    const failing = await job();
    await settle();
    await run(
      [`UPDATE normalized_jobs SET title = 'SECRET', location = 'SECRET'`],
      true,
    );
    await run([flipOutcomes]);
    await run([
      `SELECT request_match('job', '${failing}', 'test', 0, false)`,
      `UPDATE match_requests SET "failedAt" = now(), "lastError" = 'cannot read SECRET'`,
    ]);
    await scheduled().run('recompute');
    await expect(
      scheduled(() => Promise.reject(new Error('cannot read SECRET'))).run(
        'stale',
      ),
    ).rejects.toThrow('SECRET');
    const stored = await runs();
    expect(stored[0].examples).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ found: 'difference', jobId }),
        { found: 'failed', kind: 'job', target: failing },
      ]),
    );
    expect(stored[1].error).toBe('Error');
    expect(JSON.stringify(stored)).not.toContain('SECRET');
  });
});
