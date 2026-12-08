import { randomUUID } from 'node:crypto';
import { Channel } from 'src/common/enums';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';
import { EXTRACTION_SCHEMA_VERSION } from '../processor/schema';
import { fixtureDocument } from '../processor/schema/fixture.testing';
import { PrismaRetentionRepository } from './retention.repository';
import { retentionCutoffs, type RetentionStep } from './retention.types';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const now = new Date('2026-12-08T00:00:00Z');
const DAY = 86_400_000;
const OLD = new Date(now.getTime() - 40 * DAY);
const RECENT = new Date(now.getTime() - 5 * DAY);
const cutoffs = retentionCutoffs(now);

describe.skipIf(!url)('PrismaRetentionRepository history steps', () => {
  let db: DatabaseClient;
  let repo: PrismaRetentionRepository;

  async function sql(statement: TemplateStringsArray): Promise<void> {
    await db.execute(db.raw.sql(statement).affectedCount().build());
  }

  async function batch(
    observedAt: Date,
    channel: Channel = Channel.LINKEDIN_JOB_BOARD,
    status: 'pending' | 'ingested' | 'failed' = 'ingested',
  ) {
    const run = await db.orm.public.SearchSegmentRun.create({
      channel,
      segmentKey: 'k',
      segmentHash: randomUUID(),
      queryIds: [],
      windowStart: observedAt,
      windowEnd: new Date(observedAt.getTime() + 3_600_000),
      startedAt: observedAt,
      finishedAt: observedAt,
      status: 'succeeded',
      fetched: 0,
      costMicroUsd: null,
      capped: false,
      truncatedQueryIds: [],
      perQuery: {},
      error: null,
    });
    return db.orm.public.CollectionBatch.create({
      channel,
      segmentRunId: run.id,
      storageKey: `${channel}/x/${run.id}.json`,
      formatVersion: 1,
      observedAt,
      itemCount: 1,
      actor: 'a',
      apifyRunId: null,
      status,
    });
  }

  async function rawItem(lastSeenAt: Date = OLD) {
    return db.orm.public.RawItem.create({
      channel: Channel.LINKEDIN_JOB_BOARD,
      sourceKey: randomUUID(),
      kind: 'job',
      firstSeenAt: OLD,
      lastSeenAt,
      latestVersionId: null,
    });
  }

  async function version(rawItemId: string, batchId: string, lastSeenAt: Date) {
    return db.orm.public.RawItemVersion.create({
      rawItemId,
      contentHash: randomUUID(),
      payload: {},
      firstBatchId: batchId,
      firstSeenAt: lastSeenAt,
      lastSeenAt,
    });
  }

  let normalizerSeq = 0;
  async function normalized(rawVersionId: string, createdAt: Date) {
    const row = await db.orm.public.NormalizedVersion.create({
      rawVersionId,
      normalizerVersion: ++normalizerSeq,
      status: 'valid',
      reason: null,
      record: {},
      jobKey: randomUUID(),
    });
    await db.execute(
      db.raw
        .sql`UPDATE normalized_versions SET "createdAt" = ${createdAt.toISOString()}::timestamptz WHERE id = ${row.id}::uuid`
        .affectedCount()
        .build(),
    );
    return row;
  }

  async function job(
    over: {
      kind?: 'job' | 'post' | 'post_role';
      parentJobId?: string;
      lastSeenAt?: Date;
    } = {},
  ) {
    return db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: over.kind ?? 'job',
      parentJobId: over.parentJobId ?? null,
      status: 'active',
      mergedIntoId: null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      location: 'Berlin, Germany',
      contractType: null,
      experienceLevel: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      descriptionText: 'We build things.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: false,
      fieldSources: {},
      firstSeenAt: new Date(now.getTime() - 400 * DAY),
      lastSeenAt: over.lastSeenAt ?? now,
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: OLD,
      processingError: null,
      normalizerVersion: 1,
    } as never);
  }

  async function link(jobId: string, rawItemId: string, nvId: string) {
    await db.orm.public.NormalizedJobSource.create({
      jobId,
      rawItemId,
      normalizedVersionId: nvId,
      linkedAt: OLD,
    });
  }

  async function extraction(jobId: string, createdAt: Date): Promise<string> {
    const row = await db.orm.public.JobExtraction.create({
      jobId,
      inputHash: randomUUID(),
      schemaVersion: EXTRACTION_SCHEMA_VERSION,
      promptHash: 'p',
      decisionModel: 'd',
      extractionModel: 'e',
      data: fixtureDocument() as never,
      needsReview: false,
      arrangement: null,
      seniority: null,
      roleKind: null,
      contractType: null,
      engagement: null,
      isSoftwareEngineeringRole: null,
      worldwide: false,
      regionCodes: [],
      countryCodes: [],
      cityIds: [],
      techTags: [],
      mainStackTags: [],
      requiredTags: [],
      niceTags: [],
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      costUsd: '0',
    });
    await db.execute(
      db.raw
        .sql`UPDATE job_extractions SET "createdAt" = ${createdAt.toISOString()}::timestamptz WHERE id = ${row.id}::uuid`
        .affectedCount()
        .build(),
    );
    return row.id;
  }

  /** A user with a published profile. */
  async function userWithProfile() {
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
    const profile = await db.orm.public.Profile.create({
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
      locations: {
        remote: [{ kind: 'region', code: 'EMEA' }],
        hybrid: [],
        onsite: [],
      },
      languages: [{ lang: 'en', level: 'fluent' }],
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
      acceptsAnyCurrency: true,
      acceptedCurrencies: [],
      state: 'published',
      publishedAt: now,
    } as never);
    return { userId, profile };
  }

  async function match(
    userId: string,
    profile: { id: string; matchVersion: number },
    jobId: string,
    extractionId: string,
  ) {
    await db.orm.public.JobMatch.create({
      userId,
      profileId: profile.id,
      jobId,
      extractionId,
      factsHash: 'h1',
      matcherVersion: 1,
      outcome: 'qualified',
      unverified: false,
      reviewRule: null,
      reviewField: null,
      stackScore: '0.5',
      checks: [],
      decidedAt: now,
      profileVersion: profile.matchVersion,
      eligibilityVersion: 0,
    } as never);
  }

  const idsOf = {
    raw_item_versions: () => db.orm.public.RawItemVersion.all(),
    normalized_versions: () => db.orm.public.NormalizedVersion.all(),
    normalized_job_sources: () => db.orm.public.NormalizedJobSource.all(),
    job_extractions: () => db.orm.public.JobExtraction.all(),
    processing_attempts: () => db.orm.public.ProcessingAttempt.all(),
  };
  async function ids(table: keyof typeof idsOf): Promise<string[]> {
    return (await idsOf[table]()).map((r: { id: string }) => r.id);
  }

  async function sweep(step: RetentionStep, limit = 500) {
    const counted = await repo.count(step, cutoffs);
    const deleted = await repo.deleteSome(step, cutoffs, limit);
    return { counted, deleted };
  }

  beforeAll(async () => {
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
    repo = new PrismaRetentionRepository({ db } as DatabaseService);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await sql`TRUNCATE job_matches, work_authorizations, job_fact_conflicts, job_facts, profile_skills, profiles, processing_attempts, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_sightings, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`;
  });

  /** A sighting of its own raw item in `b`, observed at `at`. */
  async function sighting(b: { id: string }, at: Date, rank: number | null) {
    const item = await rawItem();
    const v = await version(item.id, b.id, at);
    await db.orm.public.RawItemSighting.create({
      batchId: b.id,
      rawItemId: item.id,
      versionId: v.id,
      queryId: null,
      attribution: 'none',
      rank,
      observedAt: at,
    } as never);
    return item.id;
  }

  it('sightings: deletes old ones by their batch, keeps recent ones', async () => {
    const oldBatch = await batch(OLD);
    const recentBatch = await batch(RECENT);
    await sighting(oldBatch, OLD, null);
    await sighting(oldBatch, OLD, null);
    const kept = await sighting(recentBatch, RECENT, null);
    expect(await sweep('sightings')).toEqual({ counted: 2, deleted: 2 });
    const left = await db.orm.public.RawItemSighting.all();
    expect(left.map((x) => x.rawItemId)).toEqual([kept]);
  });

  it('rawVersions: deletes unreferenced old, keeps latest and source-reached', async () => {
    const item = await rawItem();
    const b = await batch(OLD);
    const gone = await version(item.id, b.id, OLD);
    const latest = await version(item.id, b.id, OLD);
    const reached = await version(item.id, b.id, OLD);
    const recent = await version(item.id, b.id, RECENT);
    await db.orm.public.RawItem.where({ id: item.id }).updateAll({
      latestVersionId: latest.id,
    });
    const nv = await normalized(reached.id, OLD);
    await link((await job()).id, item.id, nv.id);
    expect(await sweep('rawVersions')).toEqual({ counted: 1, deleted: 1 });
    const left = await ids('raw_item_versions');
    expect(left).not.toContain(gone.id);
    expect(left.sort()).toEqual([latest.id, reached.id, recent.id].sort());
    expect(await ids('normalized_job_sources')).toHaveLength(1);
  });

  it('normalizedVersions: deletes old unreferenced, keeps pointed-at and recent', async () => {
    const item = await rawItem();
    const b = await batch(OLD);
    const v = await version(item.id, b.id, RECENT);
    const gone = await normalized(v.id, OLD);
    const pointed = await normalized(v.id, OLD);
    const recent = await normalized(v.id, RECENT);
    await link((await job()).id, item.id, pointed.id);
    expect(await sweep('normalizedVersions')).toEqual({
      counted: 1,
      deleted: 1,
    });
    const left = await ids('normalized_versions');
    expect(left).not.toContain(gone.id);
    expect(left.sort()).toEqual([pointed.id, recent.id].sort());
  });

  it('extractions: keeps current, referenced and recent ones', async () => {
    const j = await job();
    const gone = await extraction(j.id, OLD);
    const current = await extraction(j.id, OLD);
    const matched = await extraction(j.id, OLD);
    const factual = await extraction(j.id, OLD);
    const conflicted = await extraction(j.id, OLD);
    const recent = await extraction(j.id, RECENT);
    await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
      currentExtractionId: current,
    });
    const { userId, profile } = await userWithProfile();
    await match(userId, profile, j.id, matched);
    await db.execute(
      db.raw
        .sql`INSERT INTO job_facts ("jobId", "extractionId", facts, "factsHash", "factsVersion", closed, "builtAt") VALUES (${j.id}::uuid, ${factual}::uuid, '{}'::jsonb, 'h', 1, false, now())`
        .affectedCount()
        .build(),
    );
    await db.execute(
      db.raw
        .sql`INSERT INTO job_fact_conflicts (id, "jobId", "extractionId", field, "listingValue", "descriptionValue", quote, winner) VALUES (gen_random_uuid(), ${j.id}::uuid, ${conflicted}::uuid, 'f', '1'::jsonb, '2'::jsonb, 'q', 'listing')`
        .affectedCount()
        .build(),
    );
    expect(await sweep('extractions')).toEqual({ counted: 1, deleted: 1 });
    const left = await ids('job_extractions');
    expect(left).not.toContain(gone);
    expect(left.sort()).toEqual(
      [current, matched, factual, conflicted, recent].sort(),
    );
  });

  it('attempts: deletes old rows, eval or not, keeps recent ones', async () => {
    const j = await job();
    for (const [at, ev] of [
      [OLD, false],
      [OLD, true],
      [RECENT, false],
      [RECENT, true],
    ] as const)
      await db.execute(
        db.raw
          .sql`INSERT INTO processing_attempts (id, "jobId", step, outcome, model, "inputTokens", "cachedInputTokens", "outputTokens", "latencyMs", "costUsd", eval, "createdAt") VALUES (gen_random_uuid(), ${j.id}::uuid, 'decision', 'ok', 'm', 0, 0, 0, 0, 0, ${ev}::boolean, ${at.toISOString()}::timestamptz)`
          .affectedCount()
          .build(),
      );
    expect(await sweep('attempts')).toEqual({ counted: 2, deleted: 2 });
    expect(await ids('processing_attempts')).toHaveLength(2);
  });

  it('deleteSome deletes at most the limit', async () => {
    const oldBatch = await batch(OLD);
    for (let i = 0; i < 3; i++) await sighting(oldBatch, OLD, null);
    expect(await repo.deleteSome('sightings', cutoffs, 2)).toBe(2);
    expect(await repo.count('sightings', cutoffs)).toBe(1);
  });

  it('orphanRawItems: deletes an old unsourced item with its versions and sightings', async () => {
    const b = await batch(OLD);
    const gone = await rawItem();
    const v = await version(gone.id, b.id, OLD);
    await db.orm.public.RawItemSighting.create({
      batchId: b.id,
      rawItemId: gone.id,
      versionId: v.id,
      queryId: null,
      attribution: 'none',
      rank: null,
      observedAt: OLD,
    } as never);
    const sourced = await rawItem();
    const sv = await version(sourced.id, b.id, OLD);
    const nv = await normalized(sv.id, OLD);
    await link((await job()).id, sourced.id, nv.id);
    const recent = await rawItem(RECENT);
    expect(await sweep('orphanRawItems')).toEqual({ counted: 1, deleted: 1 });
    const left = (await db.orm.public.RawItem.all()).map((r) => r.id).sort();
    expect(left).toEqual([sourced.id, recent.id].sort());
    expect(await db.orm.public.RawItemVersion.all()).toHaveLength(1);
    expect(await db.orm.public.RawItemSighting.all()).toHaveLength(0);
  });

  it('orphanRawItems: keeps an item whose version a source still reaches', async () => {
    const b = await batch(OLD);
    const other = await rawItem(RECENT);
    const item = await rawItem();
    const v = await version(item.id, b.id, OLD);
    const nv = await normalized(v.id, OLD);
    await link((await job()).id, other.id, nv.id);
    expect(await sweep('orphanRawItems')).toEqual({ counted: 0, deleted: 0 });
  });

  it('batches and segmentRuns: delete an old unreferenced batch, then its run', async () => {
    const old = await batch(OLD);
    const recent = await batch(RECENT);
    expect(await sweep('batches')).toEqual({ counted: 1, deleted: 1 });
    expect(await sweep('segmentRuns')).toEqual({ counted: 1, deleted: 1 });
    const runs = (await db.orm.public.SearchSegmentRun.all()).map((r) => r.id);
    expect(runs).toEqual([recent.segmentRunId]);
    expect(runs).not.toContain(old.segmentRunId);
    expect(await db.orm.public.CollectionBatch.all()).toHaveLength(1);
  });

  it('batches: keeps an old batch a version or a sighting points at, and its run', async () => {
    const byVersion = await batch(OLD);
    const bySighting = await batch(OLD);
    const holder = await rawItem(RECENT);
    await version(holder.id, byVersion.id, RECENT);
    await sighting(bySighting, OLD, null);
    // The sighting's own version is first seen in its batch too.
    expect(await sweep('batches')).toEqual({ counted: 0, deleted: 0 });
    expect(await sweep('segmentRuns')).toEqual({ counted: 0, deleted: 0 });
  });

  it('batchFileFolders: distinct (channel, UTC day) in [from, window)', async () => {
    const d = (iso: string) => new Date(iso);
    await batch(d('2026-10-01T23:30:00Z'));
    await batch(d('2026-10-01T01:00:00Z'));
    await batch(d('2026-10-02T00:00:00Z'));
    await batch(d('2026-10-02T05:00:00Z'), Channel.LINKEDIN_POSTS);
    await batch(RECENT);
    const all = await repo.batchFileFolders(cutoffs, null);
    expect(all).toEqual(
      [
        { channel: Channel.LINKEDIN_JOB_BOARD, day: '2026-10-01' },
        { channel: Channel.LINKEDIN_JOB_BOARD, day: '2026-10-02' },
        { channel: Channel.LINKEDIN_POSTS, day: '2026-10-02' },
      ].sort((a, b) =>
        a.channel === b.channel
          ? a.day.localeCompare(b.day)
          : a.channel.localeCompare(b.channel),
      ),
    );
    const from = await repo.batchFileFolders(
      cutoffs,
      d('2026-10-02T00:00:00Z'),
    );
    expect(from.map((f) => f.day)).toEqual(['2026-10-02', '2026-10-02']);
  });

  it('batches: keeps a pending batch, however old, and its run', async () => {
    const pending = await batch(OLD, Channel.LINKEDIN_JOB_BOARD, 'pending');
    await batch(OLD, Channel.LINKEDIN_JOB_BOARD, 'failed');
    expect(await sweep('batches')).toEqual({ counted: 1, deleted: 1 });
    expect(await sweep('segmentRuns')).toEqual({ counted: 1, deleted: 1 });
    const left = await db.orm.public.CollectionBatch.all();
    expect(left.map((b) => b.id)).toEqual([pending.id]);
  });

  it('batchFileFolders: leaves out a folder that still holds a pending batch', async () => {
    const d = (iso: string) => new Date(iso);
    await batch(d('2026-10-01T01:00:00Z'));
    await batch(
      d('2026-10-01T09:00:00Z'),
      Channel.LINKEDIN_JOB_BOARD,
      'pending',
    );
    await batch(d('2026-10-02T01:00:00Z'));
    await batch(d('2026-10-01T01:00:00Z'), Channel.LINKEDIN_POSTS, 'pending');
    expect(await repo.batchFileFolders(cutoffs, null)).toEqual([
      { channel: Channel.LINKEDIN_JOB_BOARD, day: '2026-10-02' },
    ]);
  });

  it("batchFileFolders and batches: nothing from the cutoff's own UTC day", async () => {
    const d = (iso: string) => new Date(iso);
    // The sweep runs at 04:30 UTC, so its cutoff falls inside a day.
    const c = { window: d('2026-11-08T04:30:00Z'), hold: cutoffs.hold };
    const before = await batch(d('2026-11-07T23:00:00Z'));
    await batch(d('2026-11-08T01:00:00Z'));
    await batch(d('2026-11-08T06:00:00Z'));
    await batch(RECENT);
    expect(await repo.batchFileFolders(c, null)).toEqual([
      { channel: Channel.LINKEDIN_JOB_BOARD, day: '2026-11-07' },
    ]);
    // `from` is taken from the start of its UTC day.
    expect(await repo.batchFileFolders(c, d('2026-11-07T23:30:00Z'))).toEqual([
      { channel: Channel.LINKEDIN_JOB_BOARD, day: '2026-11-07' },
    ]);
    // A batch row goes with its folder: none of the cutoff's day yet.
    expect(await repo.count('batches', c)).toBe(1);
    expect(await repo.deleteSome('batches', c, 500)).toBe(1);
    const left = (await db.orm.public.CollectionBatch.all()).map((b) => b.id);
    expect(left).toHaveLength(3);
    expect(left).not.toContain(before.id);
  });

  /**
   * Runs `work` while another transaction holds `lock`'s row update, and
   * commits that update before `work` can finish: as ingest seeing a row
   * again while the sweep deletes it.
   */
  async function whileUpdated(
    lock: (tx: DatabaseClient) => ReturnType<DatabaseClient['raw']['sql']>,
    work: () => Promise<number>,
  ): Promise<number> {
    let pending: Promise<number> | undefined;
    await db.transaction(async (tx) => {
      const t = tx as unknown as DatabaseClient;
      await t.execute(lock(t).affectedCount().build());
      pending = work();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    if (!pending) throw new Error('work did not start');
    return pending;
  }

  it('rawVersions: a version seen again while it is deleted stays', async () => {
    const item = await rawItem();
    const v = await version(item.id, (await batch(OLD)).id, OLD);
    expect(await repo.count('rawVersions', cutoffs)).toBe(1);
    const deleted = await whileUpdated(
      (tx) =>
        tx.raw
          .sql`UPDATE raw_item_versions SET "lastSeenAt" = ${now.toISOString()}::timestamptz WHERE id = ${v.id}::uuid`,
      () => repo.deleteSome('rawVersions', cutoffs, 500),
    );
    expect(deleted).toBe(0);
    expect(await ids('raw_item_versions')).toEqual([v.id]);
  });

  it('orphanRawItems: an item seen again while it is deleted stays', async () => {
    const item = await rawItem();
    expect(await repo.count('orphanRawItems', cutoffs)).toBe(1);
    const deleted = await whileUpdated(
      (tx) =>
        tx.raw
          .sql`UPDATE raw_items SET "lastSeenAt" = ${now.toISOString()}::timestamptz WHERE id = ${item.id}::uuid`,
      () => repo.deleteSome('orphanRawItems', cutoffs, 500),
    );
    expect(deleted).toBe(0);
    expect((await db.orm.public.RawItem.all()).map((r) => r.id)).toEqual([
      item.id,
    ]);
  });

  const DAYS_AGO = (n: number) => new Date(now.getTime() - n * DAY);

  async function exec(statement: ReturnType<DatabaseClient['raw']['sql']>) {
    await db.execute(statement.affectedCount().build());
  }

  async function mergeInto(id: string, into: string) {
    await exec(
      db.raw
        .sql`UPDATE normalized_jobs SET status = 'merged', "mergedIntoId" = ${into}::uuid WHERE id = ${id}::uuid`,
    );
  }

  async function decide(
    userId: string,
    jobId: string,
    status: 'applied' | 'dismissed',
    at: Date,
  ) {
    await exec(
      db.raw
        .sql`INSERT INTO job_decisions ("userId", "jobId", status, "decidedAt") VALUES (${userId}::uuid, ${jobId}::uuid, ${status}::text, ${at.toISOString()}::timestamptz)`,
    );
  }

  async function attempt(jobId: string, extractionId: string) {
    await exec(
      db.raw
        .sql`INSERT INTO processing_attempts (id, "jobId", "extractionId", step, outcome, model, "inputTokens", "cachedInputTokens", "outputTokens", "latencyMs", "costUsd", eval, "createdAt") VALUES (gen_random_uuid(), ${jobId}::uuid, ${extractionId}::uuid, 'decision', 'ok', 'm', 0, 0, 0, 0, 0, false, now())`,
    );
  }

  async function facts(jobId: string, extractionId: string) {
    await exec(
      db.raw
        .sql`INSERT INTO job_facts ("jobId", "extractionId", facts, "factsHash", "factsVersion", closed, "builtAt") VALUES (${jobId}::uuid, ${extractionId}::uuid, '{}'::jsonb, 'h', 1, false, now())`,
    );
    await exec(
      db.raw
        .sql`INSERT INTO job_fact_conflicts (id, "jobId", "extractionId", field, "listingValue", "descriptionValue", quote, winner) VALUES (gen_random_uuid(), ${jobId}::uuid, ${extractionId}::uuid, 'f', '1'::jsonb, '2'::jsonb, 'q', 'listing')`,
    );
  }

  /** A job with a current extraction, a source, facts and an attempt. */
  async function fullJob(over: Parameters<typeof job>[0] = {}) {
    const j = await job(over);
    const e = await extraction(j.id, OLD);
    await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
      currentExtractionId: e,
    });
    const item = await rawItem();
    const v = await version(item.id, (await batch(OLD)).id, OLD);
    await link(j.id, item.id, (await normalized(v.id, OLD)).id);
    await facts(j.id, e);
    await attempt(j.id, e);
    return { id: j.id, extractionId: e };
  }

  async function jobIds(): Promise<string[]> {
    return (await db.orm.public.NormalizedJob.all()).map((r) => r.id).sort();
  }

  const counts = {
    job_matches: () => db.raw.sql`SELECT count(*)::int4 AS n FROM job_matches`,
    job_decisions: () =>
      db.raw.sql`SELECT count(*)::int4 AS n FROM job_decisions`,
    job_facts: () => db.raw.sql`SELECT count(*)::int4 AS n FROM job_facts`,
    job_fact_conflicts: () =>
      db.raw.sql`SELECT count(*)::int4 AS n FROM job_fact_conflicts`,
    job_extractions: () =>
      db.raw.sql`SELECT count(*)::int4 AS n FROM job_extractions`,
    processing_attempts: () =>
      db.raw.sql`SELECT count(*)::int4 AS n FROM processing_attempts`,
    normalized_job_sources: () =>
      db.raw.sql`SELECT count(*)::int4 AS n FROM normalized_job_sources`,
  };
  async function rowCount(table: keyof typeof counts): Promise<number> {
    const [row] = await db.query(
      counts[table]().returnsRow({ n: 'pg/int4@1' }).build(),
    );
    return Number(row?.n ?? 0);
  }

  it('units: deletes an unseen job with everything that hangs off it', async () => {
    const { userId, profile } = await userWithProfile();
    const j = await fullJob({ lastSeenAt: OLD });
    await match(userId, profile, j.id, j.extractionId);
    await decide(userId, j.id, 'dismissed', DAYS_AGO(10));
    expect(await sweep('units', 10)).toEqual({ counted: 1, deleted: 1 });
    expect(await jobIds()).toEqual([]);
    for (const table of [
      'job_matches',
      'job_decisions',
      'job_facts',
      'job_fact_conflicts',
      'job_extractions',
      'processing_attempts',
      'normalized_job_sources',
    ] as const)
      expect(await rowCount(table)).toBe(0);
  });

  it('units: keeps a job seen in the window', async () => {
    const j = await fullJob({ lastSeenAt: RECENT });
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual([j.id]);
  });

  it('units: an applied decision holds for its 180 days', async () => {
    const { userId } = await userWithProfile();
    const held = await fullJob({ lastSeenAt: OLD });
    const gone = await fullJob({ lastSeenAt: OLD });
    await decide(userId, held.id, 'applied', DAYS_AGO(100));
    await decide(userId, gone.id, 'applied', DAYS_AGO(200));
    expect(await sweep('units')).toEqual({ counted: 1, deleted: 1 });
    expect(await jobIds()).toEqual([held.id]);
  });

  it('units: an email on the post, failed or not, holds the post and its roles', async () => {
    const { userId } = await userWithProfile();
    const post = await job({ kind: 'post', lastSeenAt: OLD });
    const r1 = await job({
      kind: 'post_role',
      parentJobId: post.id,
      lastSeenAt: OLD,
    });
    const r2 = await job({
      kind: 'post_role',
      parentJobId: post.id,
      lastSeenAt: OLD,
    });
    const other = await job({ lastSeenAt: RECENT });
    await exec(
      db.raw
        .sql`INSERT INTO email_sends ("userId", "jobId", "postJobId", source, status, "toAddress", "toNormalized", "createdAt") VALUES (${userId}::uuid, ${other.id}::uuid, ${post.id}::uuid, 'auto', 'failed', 'a@b.c', 'a@b.c', ${DAYS_AGO(100).toISOString()}::timestamptz)`,
    );
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual([post.id, r1.id, r2.id, other.id].sort());
  });

  it('units: a role is kept while its post is seen', async () => {
    const post = await job({ kind: 'post', lastSeenAt: RECENT });
    const role = await fullJob({
      kind: 'post_role',
      parentJobId: post.id,
      lastSeenAt: OLD,
    });
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual([post.id, role.id].sort());
  });

  /** A merged into B; B's role R merged into A's role RA. */
  async function mergedGraph(seen: { r?: Date } = {}) {
    const a = await fullJob({ kind: 'post', lastSeenAt: OLD });
    const b = await fullJob({ kind: 'post', lastSeenAt: OLD });
    const ra = await fullJob({
      kind: 'post_role',
      parentJobId: a.id,
      lastSeenAt: OLD,
    });
    const r = await fullJob({
      kind: 'post_role',
      parentJobId: b.id,
      lastSeenAt: seen.r ?? OLD,
    });
    await mergeInto(a.id, b.id);
    await mergeInto(r.id, ra.id);
    return [a.id, b.id, ra.id, r.id].sort();
  }

  it('units: one held member holds the whole merged graph', async () => {
    const all = await mergedGraph({ r: RECENT });
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual(all);
  });

  it('units: deletes the whole merged graph with no key error', async () => {
    await mergedGraph();
    expect(await sweep('units')).toEqual({ counted: 4, deleted: 4 });
    expect(await jobIds()).toEqual([]);
    expect(await rowCount('job_extractions')).toBe(0);
  });

  it('units: deleteSome deletes at most the limit of units', async () => {
    await fullJob({ lastSeenAt: OLD });
    await fullJob({ lastSeenAt: OLD });
    expect(await repo.deleteSome('units', cutoffs, 1)).toBe(1);
    expect(await repo.count('units', cutoffs)).toBe(1);
    expect(await jobIds()).toHaveLength(1);
  });

  it('units: a merge cycle is held, not looped over', async () => {
    const a = await job({ lastSeenAt: OLD });
    const b = await job({ lastSeenAt: OLD });
    await mergeInto(a.id, b.id);
    await mergeInto(b.id, a.id);
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual([a.id, b.id].sort());
  });

  it('units: a merge across units deletes the pointing unit, then its target', async () => {
    const post = await fullJob({ kind: 'post', lastSeenAt: OLD });
    await fullJob({ kind: 'post_role', parentJobId: post.id, lastSeenAt: OLD });
    const role = await fullJob({
      kind: 'post_role',
      parentJobId: post.id,
      lastSeenAt: OLD,
    });
    const target = await fullJob({ lastSeenAt: OLD });
    await mergeInto(role.id, target.id);
    expect(await sweep('units')).toEqual({ counted: 3, deleted: 3 });
    expect(await jobIds()).toEqual([target.id]);
    expect(await sweep('units')).toEqual({ counted: 1, deleted: 1 });
    expect(await jobIds()).toEqual([]);
  });

  it('units: a unit another unit points into is checked again and kept', async () => {
    const pointer = await job({ lastSeenAt: OLD });
    const target = await job({ lastSeenAt: OLD });
    await mergeInto(pointer.id, target.id);
    const deleteUnit = (
      repo as unknown as {
        deleteUnit(ids: string[], c: typeof cutoffs): Promise<number>;
      }
    ).deleteUnit.bind(repo);
    expect(await deleteUnit([target.id], cutoffs)).toBe(0);
    expect(await jobIds()).toEqual([pointer.id, target.id].sort());
  });

  it('units: an extraction another unit still reads holds its unit', async () => {
    const { userId, profile } = await userWithProfile();
    const owner = await fullJob({ lastSeenAt: OLD });
    const reader = await fullJob({ lastSeenAt: RECENT });
    await match(userId, profile, reader.id, owner.extractionId);
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual([owner.id, reader.id].sort());
  });

  it('units: an applied decision on a role holds its post and every role', async () => {
    const { userId } = await userWithProfile();
    const post = await job({ kind: 'post', lastSeenAt: OLD });
    const applied = await fullJob({
      kind: 'post_role',
      parentJobId: post.id,
      lastSeenAt: OLD,
    });
    const sibling = await fullJob({
      kind: 'post_role',
      parentJobId: post.id,
      lastSeenAt: OLD,
    });
    await decide(userId, applied.id, 'applied', DAYS_AGO(100));
    expect(await sweep('units')).toEqual({ counted: 0, deleted: 0 });
    expect(await jobIds()).toEqual([post.id, applied.id, sibling.id].sort());
  });

  /** A repository whose first `failures` transactions fail as `sqlState`. */
  function failingRepo(failures: number, sqlState = '40P01') {
    let left = failures;
    const flaky = new Proxy(db, {
      get(target, key, receiver) {
        if (key === 'transaction')
          return (fn: Parameters<DatabaseClient['transaction']>[0]) => {
            if (left-- > 0)
              return Promise.reject(
                Object.assign(new Error('deadlock detected'), { sqlState }),
              );
            return target.transaction(fn);
          };
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return new PrismaRetentionRepository({ db: flaky } as DatabaseService);
  }

  it('units: a deadlocked unit is retried', async () => {
    await fullJob({ lastSeenAt: OLD });
    expect(await failingRepo(2).deleteSome('units', cutoffs, 10)).toBe(1);
    expect(await jobIds()).toEqual([]);
  });

  it('units: a unit that keeps failing stops the step after the retries', async () => {
    const j = await fullJob({ lastSeenAt: OLD });
    await expect(
      failingRepo(Infinity).deleteSome('units', cutoffs, 10),
    ).rejects.toThrow('deadlock detected');
    expect(await jobIds()).toEqual([j.id]);
  });

  it('units: a unit seen after it was picked is checked again and kept', async () => {
    const j = await fullJob({ lastSeenAt: RECENT });
    // As if picked while unseen: the transaction's own check keeps it.
    const deleteUnit = (
      repo as unknown as {
        deleteUnit(ids: string[], c: typeof cutoffs): Promise<number>;
      }
    ).deleteUnit.bind(repo);
    expect(await deleteUnit([j.id], cutoffs)).toBe(0);
    expect(await jobIds()).toEqual([j.id]);
  });

  it('sizes: the listed tables biggest first, then the batch file count', async () => {
    await batch(OLD);
    await batch(RECENT);
    const rows = await repo.sizes();
    const tables = rows.slice(0, -1);
    expect(tables.map((t) => t.table).sort()).toEqual(
      [
        'collection_batches',
        'job_extractions',
        'job_matches',
        'normalized_job_sources',
        'normalized_jobs',
        'normalized_versions',
        'processing_attempts',
        'raw_item_sightings',
        'raw_item_versions',
        'raw_items',
        'search_segment_runs',
      ].sort(),
    );
    const bytes = tables.map((t) => t.bytes);
    expect(bytes).toEqual([...bytes].sort((a, b) => b - a));
    expect(bytes.every((b) => b > 0)).toBe(true);
    expect(tables.find((t) => t.table === 'collection_batches')?.rows).toBe(2);
    expect(rows.at(-1)).toEqual({ table: 'batch files', rows: 0, bytes: 0 });
  });

  it('sizes: the batch files are counted and sized from storage', async () => {
    await exec(
      db.raw
        .sql`INSERT INTO storage.buckets (id, name) VALUES ('collection-batches', 'collection-batches') ON CONFLICT (id) DO NOTHING`,
    );
    try {
      for (const size of [100, 250])
        await exec(
          db.raw
            .sql`INSERT INTO storage.objects (bucket_id, name, metadata) VALUES ('collection-batches', ${`retention-spec/${randomUUID()}.json`}, ${JSON.stringify({ size })}::jsonb)`,
        );
      await batch(OLD);
      const rows = await repo.sizes();
      expect(rows.at(-1)).toEqual({
        table: 'batch files',
        rows: 2,
        bytes: 350,
      });
    } finally {
      // Storage refuses a direct delete unless the session allows it.
      await db.transaction(async (tx) => {
        const t = tx as unknown as DatabaseClient;
        await t.query(
          t.raw
            .sql`SELECT set_config('storage.allow_delete_query', 'true', true) AS ok`
            .returnsRow({ ok: 'pg/text@1' })
            .build(),
        );
        await t.execute(
          t.raw
            .sql`DELETE FROM storage.objects WHERE bucket_id = 'collection-batches' AND name LIKE 'retention-spec/%'`
            .affectedCount()
            .build(),
        );
      });
    }
  });
});
