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
import { GateReportRepository } from '../report/report.repository';
import { PrismaEmbeddingsRepository } from './embeddings.repository';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables. Every
 * test on that database lives in the matcher and processor specs and this one,
 * so they never run in parallel.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-12-01T08:00:00Z');
const DIM = 384;
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const INT = 'pg/int4@1';
const DAY = 86_400_000;
const MODEL = 'bge-small-en-v1.5' as const;

/** A unit vector of 384 dimensions with weight on the first two axes. */
function axes(x: number, y: number): number[] {
  const norm = Math.hypot(x, y);
  const v = new Array<number>(DIM).fill(0);
  v[0] = x / norm;
  v[1] = y / norm;
  return v;
}

const literal = (v: number[]) => `[${v.join(',')}]`;

describe.skipIf(!url)('job embeddings in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaEmbeddingsRepository;

  async function sql(statement: TemplateStringsArray): Promise<void> {
    await db.execute(db.raw.sql(statement).affectedCount().build());
  }

  async function job(): Promise<string> {
    const row = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: 'job',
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
      firstSeenAt: t0,
      lastSeenAt: t0,
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: t0,
      normalizerVersion: 1,
    } as never);
    return row.id;
  }

  async function embed(jobId: string, vector: number[]): Promise<void> {
    await db.execute(
      db.raw
        .sql`INSERT INTO job_embeddings ("id", "jobId", model, "chunkIndex", "jobUpdatedAt", "textHash", vector, "createdAt")
          VALUES (${randomUUID()}::uuid, ${jobId}::uuid, 'test-model', -1, ${t0.toISOString()}::timestamptz, 'h', ${literal(vector)}::vector, now())`
        .affectedCount()
        .build(),
    );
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
    repo = new PrismaEmbeddingsRepository({ db } as DatabaseService);
    // Profiles name codes from these lists; seeded as the matcher spec does.
    await sql`TRUNCATE processing_attempts, job_extractions, cities, region_countries, tech_tags, regions, countries, role_kinds, seniorities, arrangements, contract_types, engagements, junk_flags CASCADE`;
    await db.transaction((tx) =>
      processorListsSeed.run(tx, {} as SeedEnvironmentVariables),
    );
    await sql`INSERT INTO iso_languages (code, label) VALUES ('en', 'English') ON CONFLICT (code) DO NOTHING`;
  }, 120_000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await sql`TRUNCATE job_embeddings, profile_embeddings, job_relevance, job_matches, profile_skills, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`;
  });

  it('returns the nearest job vector by cosine distance', async () => {
    const near = await job();
    const far = await job();
    await embed(near, axes(1, 0));
    await embed(far, axes(0, 1));
    const query = literal(axes(0.9, 0.1));
    const [row] = await db.query(
      db.raw
        .sql`SELECT "jobId"::text AS "jobId" FROM job_embeddings ORDER BY vector <=> ${query}::vector LIMIT 1`
        .returnsRow({ jobId: TEXT })
        .build(),
    );
    expect(row?.jobId).toBe(near);
  });

  it('has the HNSW index on whole-job vectors and RLS on the three tables', async () => {
    const [index] = await db.query(
      db.raw
        .sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'job_embeddings' AND indexname = 'job_embeddings_vector_hnsw'`
        .returnsRow({ indexdef: TEXT })
        .build(),
    );
    expect(index?.indexdef).toMatch(/USING hnsw/);
    expect(index?.indexdef).toMatch(/vector_cosine_ops/);
    expect(index?.indexdef).toMatch(/"chunkIndex" = '?-1'?/);
    for (const table of [
      'job_embeddings',
      'profile_embeddings',
      'job_relevance',
    ]) {
      const [rls] = await db.query(
        db.raw
          .sql`SELECT relrowsecurity AS on FROM pg_class WHERE oid = ${`public.${table}`}::regclass`
          .returnsRow({ on: BOOL })
          .build(),
      );
      expect(rls?.on, table).toBe(true);
    }
  });

  interface JobSpec {
    kind?: 'job' | 'post' | 'post_role';
    parentJobId?: string;
    firstSeenAt?: Date;
    closed?: boolean;
    /** Gives a listing a LinkedIn job board source, which puts it in the processor's scope. */
    linkedIn?: boolean;
  }

  /** An active job; a listing with `linkedIn` is in the processor's scope. */
  async function scopedJob(spec: JobSpec = {}): Promise<string> {
    const firstSeenAt = spec.firstSeenAt ?? new Date(Date.now() - DAY);
    const row = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: spec.kind ?? 'job',
      status: 'active',
      mergedIntoId: null,
      ...(spec.parentJobId
        ? { parentJobId: spec.parentJobId, roleKey: 'r1' }
        : {}),
      title: 'Data Engineer',
      companyName: 'Fabrikam',
      location: 'Remote',
      contractType: null,
      experienceLevel: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      descriptionText: 'Pipelines in Python.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: spec.closed ?? false,
      fieldSources: {},
      firstSeenAt,
      lastSeenAt: firstSeenAt,
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: firstSeenAt,
      normalizerVersion: 1,
    } as never);
    if (spec.linkedIn) await source(row.id, Channel.LINKEDIN_JOB_BOARD);
    return row.id;
  }

  async function source(jobId: string, channel: Channel): Promise<void> {
    const run = await db.orm.public.SearchSegmentRun.create({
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
      segmentRunId: run.id,
      storageKey: `${channel}/x/${run.id}.json`,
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
  }

  async function extraction(jobId: string): Promise<string> {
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
    return row.id;
  }

  interface TestProfile {
    id: string;
    userId: string;
    matchVersion: number;
  }

  /** An invented published profile with one skill. */
  async function profile(): Promise<TestProfile> {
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
      publishedAt: new Date(),
    } as never);
    await db.orm.public.ProfileSkill.create({
      userId,
      profileId: row.id,
      technology: 'python',
      domain: 'backend',
      mastery: 8,
      importance: 9,
    } as never);
    return { id: row.id, userId, matchVersion: await matchVersion(row.id) };
  }

  async function matchVersion(profileId: string): Promise<number> {
    const [row] = await db.query(
      db.raw
        .sql`SELECT "matchVersion" AS v FROM profiles WHERE id = ${profileId}::uuid`
        .returnsRow({ v: INT })
        .build(),
    );
    return row!.v as number;
  }

  async function match(
    p: TestProfile,
    jobId: string,
    over: { outcome?: string; profileVersion?: number; decidedAt?: Date } = {},
  ): Promise<void> {
    const outcome = over.outcome ?? 'qualified';
    const review = outcome === 'review' ? 'position' : '';
    await db.execute(
      db.raw.sql`INSERT INTO job_matches
          (id, "userId", "profileId", "jobId", "extractionId", "factsHash", "matcherVersion",
           "profileVersion", outcome, unverified, "reviewRule", "reviewField", checks, "decidedAt",
           "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${p.userId}::uuid, ${p.id}::uuid, ${jobId}::uuid,
          ${await extraction(jobId)}::uuid, 'h', 1, ${String(over.profileVersion ?? p.matchVersion)}::int,
          ${outcome}::text, false, NULLIF(${review}::text, ''), NULLIF(${review}::text, ''), '[]'::jsonb,
          ${(over.decidedAt ?? new Date()).toISOString()}::timestamptz, now(), now())`
        .affectedCount()
        .build(),
    );
  }

  async function storeVector(jobId: string, vector: number[]): Promise<void> {
    await repo.saveJob(
      jobId,
      MODEL,
      new Date(),
      `hash-${jobId}`,
      [vector, vector],
      vector,
    );
  }

  async function embeddingRows(): Promise<number> {
    const [row] = await db.query(
      db.raw.sql`SELECT count(*)::int AS n FROM job_embeddings`
        .returnsRow({ n: INT })
        .build(),
    );
    return row!.n as number;
  }

  async function unpublish(profileId: string): Promise<void> {
    await db.execute(
      db.raw
        .sql`UPDATE profiles SET state = 'draft', "publishedAt" = NULL WHERE id = ${profileId}::uuid`
        .affectedCount()
        .build(),
    );
  }

  async function chunkIndexes(jobId: string): Promise<number[]> {
    const rows = await db.query(
      db.raw
        .sql`SELECT "chunkIndex" AS i FROM job_embeddings WHERE "jobId" = ${jobId}::uuid ORDER BY "chunkIndex"`
        .returnsRow({ i: INT })
        .build(),
    );
    return rows.map((r) => r.i as number);
  }

  describe('the repository', () => {
    it('saves a job, replacing its rows, and touches it', async () => {
      const id = await scopedJob({ linkedIn: true });
      await repo.saveJob(
        id,
        MODEL,
        t0,
        'h1',
        [axes(1, 0), axes(0, 1), axes(1, 1)],
        axes(1, 1),
      );
      await repo.saveJob(
        id,
        MODEL,
        t0,
        'h2',
        [axes(1, 0), axes(0, 1)],
        axes(1, 1),
      );
      expect(await chunkIndexes(id)).toEqual([-1, 0, 1]);
      expect(await repo.storedHash(id, MODEL)).toBe('h2');
      expect(await repo.storedHash(id, 'gte-small')).toBeNull();

      const later = new Date(t0.getTime() + DAY);
      await repo.touchJob(id, MODEL, later);
      const rows = await db.query(
        db.raw
          .sql`SELECT DISTINCT "jobUpdatedAt" AS at FROM job_embeddings WHERE "jobId" = ${id}::uuid`
          .returnsRow({ at: 'pg/timestamptz-date@1' })
          .build(),
      );
      expect(rows.map((r) => (r.at as Date).toISOString())).toEqual([
        later.toISOString(),
      ]);
    });

    it('loads in-scope listings and posts, never a post role or an out-of-scope listing', async () => {
      const listing = await scopedJob({ linkedIn: true });
      const post = await scopedJob({ kind: 'post' });
      const role = await scopedJob({ kind: 'post_role', parentJobId: post });
      const greenhouseOnly = await scopedJob();
      expect(await repo.loadJob(listing)).toMatchObject({
        kind: 'job',
        title: 'Data Engineer',
        companyName: 'Fabrikam',
        location: 'Remote',
        descriptionText: 'Pipelines in Python.',
      });
      expect((await repo.loadJob(listing))?.updatedAt).toBeInstanceOf(Date);
      expect((await repo.loadJob(post))?.kind).toBe('post');
      expect(await repo.loadJob(role)).toBeNull();
      expect(await repo.loadJob(greenhouseOnly)).toBeNull();
    });

    it('lists a job as stale until embedded, and again after its updatedAt moves', async () => {
      const id = await scopedJob({ linkedIn: true });
      await scopedJob(); // out of scope
      expect(await repo.listStale(MODEL, 10)).toEqual([id]);
      const [row] = await db.query(
        db.raw
          .sql`SELECT "updatedAt" AS at FROM normalized_jobs WHERE id = ${id}::uuid`
          .returnsRow({ at: 'pg/timestamptz-date@1' })
          .build(),
      );
      await repo.saveJob(
        id,
        MODEL,
        row!.at as Date,
        'h',
        [axes(1, 0)],
        axes(1, 0),
      );
      expect(await repo.listStale(MODEL, 10)).toEqual([]);
      expect(await repo.listStale('gte-small', 10)).toEqual([id]);
      await db.execute(
        db.raw
          .sql`UPDATE normalized_jobs SET "updatedAt" = "updatedAt" + interval '1 minute' WHERE id = ${id}::uuid`
          .affectedCount()
          .build(),
      );
      expect(await repo.listStale(MODEL, 10)).toEqual([id]);
    });

    it('lists stale jobs oldest first seen first, up to the limit', async () => {
      const newer = await scopedJob({
        linkedIn: true,
        firstSeenAt: new Date(Date.now() - DAY),
      });
      const older = await scopedJob({
        linkedIn: true,
        firstSeenAt: new Date(Date.now() - 2 * DAY),
      });
      expect(await repo.listStale(MODEL, 10)).toEqual([older, newer]);
      expect(await repo.listStale(MODEL, 1)).toEqual([older]);
    });

    it('lists never-embedded jobs before stale ones, whatever their first-seen time', async () => {
      const staleOlder = await scopedJob({
        linkedIn: true,
        firstSeenAt: new Date(Date.now() - 3 * DAY),
      });
      // Embedded before its last update: stale.
      await repo.saveJob(
        staleOlder,
        MODEL,
        new Date(Date.now() - 4 * DAY),
        'h',
        [axes(1, 0)],
        axes(1, 0),
      );
      const neverEmbedded = await scopedJob({
        linkedIn: true,
        firstSeenAt: new Date(Date.now() - DAY),
      });
      expect(await repo.listStale(MODEL, 1)).toEqual([neverEmbedded]);
      expect(await repo.listStale(MODEL, 10)).toEqual([
        neverEmbedded,
        staleOlder,
      ]);
    });

    it('embeds a profile again after its matchVersion moves, and loads published vectors only', async () => {
      const p = await profile();
      await unpublish((await profile()).id);
      const toEmbed = await repo.listProfilesToEmbed(MODEL);
      expect(toEmbed).toEqual([
        {
          profileId: p.id,
          matchVersion: p.matchVersion,
          position: 'backend_engineer',
          seniorities: ['senior'],
          skills: [{ technology: 'python', importance: 9, mastery: 8 }],
        },
      ]);
      await repo.saveProfile(p.id, MODEL, p.matchVersion, 'h', axes(1, 0));
      expect(await repo.listProfilesToEmbed(MODEL)).toEqual([]);
      const [loaded] = await repo.loadProfileVectors(MODEL);
      expect(loaded?.profileId).toBe(p.id);
      expect(loaded?.vector[0]).toBeCloseTo(1, 6);

      await db.execute(
        db.raw
          .sql`UPDATE profiles SET "matchVersion" = "matchVersion" + 1 WHERE id = ${p.id}::uuid`
          .affectedCount()
          .build(),
      );
      expect(
        (await repo.listProfilesToEmbed(MODEL)).map((x) => x.profileId),
      ).toEqual([p.id]);
      await repo.saveProfile(p.id, MODEL, p.matchVersion + 1, 'h2', axes(0, 1));
      expect(await repo.listProfilesToEmbed(MODEL)).toEqual([]);
      expect(
        (await repo.loadProfileVectors(MODEL)).map((x) => x.profileId),
      ).toEqual([p.id]);
    });

    it('loads stored vectors and tells whether a job was scored', async () => {
      const id = await scopedJob({ linkedIn: true });
      expect(await repo.loadJobVectors(id, MODEL)).toBeNull();
      expect(await repo.hasRelevance(id, MODEL)).toBe(false);
      await repo.saveJob(
        id,
        MODEL,
        t0,
        'h',
        [axes(1, 0), axes(0, 1)],
        axes(1, 1),
      );
      const stored = await repo.loadJobVectors(id, MODEL);
      expect(stored?.chunks.map((c) => [c[0], c[1]])).toEqual([
        [1, 0],
        [0, 1],
      ]);
      expect(stored?.vector[0]).toBeCloseTo(Math.SQRT1_2, 6);
      await repo.saveRelevance(
        id,
        MODEL,
        {
          bestScore: null,
          bestProfileId: null,
          textScore: null,
          historyScore: null,
        },
        t0,
      );
      expect(await repo.hasRelevance(id, MODEL)).toBe(true);
      expect(await repo.hasRelevance(id, 'gte-small')).toBe(false);
    });

    it('saves relevance, replacing the row of the same job and model', async () => {
      const id = await scopedJob({ linkedIn: true });
      await repo.saveRelevance(
        id,
        MODEL,
        {
          bestScore: null,
          bestProfileId: null,
          textScore: null,
          historyScore: null,
        },
        t0,
      );
      const p = randomUUID();
      await repo.saveRelevance(
        id,
        MODEL,
        { bestScore: 0.8, bestProfileId: p, textScore: 0.7, historyScore: 0.8 },
        t0,
      );
      const rows = await db.orm.public.JobRelevance.where({ jobId: id }).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        model: MODEL,
        bestProfileId: p,
        bestScore: 0.8,
        textScore: 0.7,
        historyScore: 0.8,
      });
    });
  });

  describe('historyBest', () => {
    it('takes each profile’s best over its current qualified and review listings only', async () => {
      const p = await profile();
      const near = await scopedJob();
      const review = await scopedJob();
      const old = await scopedJob();
      const rejected = await scopedJob();
      const self = await scopedJob();
      const post = await scopedJob({ kind: 'post' });
      const role = await scopedJob({ kind: 'post_role', parentJobId: post });
      await storeVector(near, axes(1, 1)); // cos 0.707 to the query
      await storeVector(review, axes(0, 1)); // cos 0
      await storeVector(old, axes(1, 0)); // cos 1: an old profile version
      await storeVector(rejected, axes(1, 0));
      await storeVector(self, axes(1, 0));
      await storeVector(role, axes(1, 0));
      await match(p, near);
      await match(p, review, { outcome: 'review' });
      await match(p, old, { profileVersion: p.matchVersion - 1 });
      await match(p, rejected, { outcome: 'rejected' });
      await match(p, self);
      await match(p, role);

      const best = await repo.historyBest(MODEL, axes(1, 0), self);
      expect([...best.keys()]).toEqual([p.id]);
      expect(best.get(p.id)).toBeCloseTo(Math.SQRT1_2, 5);
    });

    it('keeps only the latest 200 matches of a profile, and leaves out unpublished profiles', async () => {
      const p = await profile();
      const stale = await scopedJob();
      await storeVector(stale, axes(1, 0));
      await match(p, stale, { decidedAt: new Date(Date.now() - 10 * DAY) });
      // 200 newer matches push it out of B.
      const far = axes(0, 1);
      for (let i = 0; i < 200; i++) {
        const id = await scopedJob();
        await storeVector(id, far);
        await match(p, id);
      }
      const best = await repo.historyBest(MODEL, axes(1, 0), randomUUID());
      expect(best.get(p.id)).toBeCloseTo(0, 5);

      await unpublish(p.id);
      expect(
        (await repo.historyBest(MODEL, axes(1, 0), randomUUID())).size,
      ).toBe(0);
    }, 60_000);
  });

  describe('the gate report loader', () => {
    const now = new Date();
    const since = new Date(now.getTime() - 30 * DAY);
    const recent = new Date(now.getTime() - 2 * DAY);
    const old = new Date(now.getTime() - 40 * DAY);

    it('loads window jobs with vectors, every history verdict with earlier vectors, and post roles’ outcomes', async () => {
      const report = new GateReportRepository({ db } as DatabaseService);
      const p = await profile();
      await repo.saveProfile(p.id, MODEL, p.matchVersion, 'h', axes(1, 0));
      const earlier = await scopedJob({ firstSeenAt: old });
      const listing = await scopedJob({ firstSeenAt: recent });
      const rejected = await scopedJob({ firstSeenAt: recent });
      const unembedded = await scopedJob({ firstSeenAt: recent });
      const post = await scopedJob({ kind: 'post', firstSeenAt: recent });
      const role = await scopedJob({ kind: 'post_role', parentJobId: post });
      for (const id of [earlier, listing, rejected, post])
        await storeVector(id, axes(1, 1));
      await repo.saveJob(earlier, 'gte-small', now, 'h', [], axes(0, 1));
      const decidedAt = new Date(now.getTime() - DAY);
      await match(p, earlier, { decidedAt: old });
      await match(p, listing, { outcome: 'review', decidedAt });
      await match(p, rejected, { outcome: 'rejected', decidedAt });
      await match(p, unembedded, {
        decidedAt: new Date(decidedAt.getTime() + 1000),
      });
      await match(p, role, { decidedAt });

      const input = await report.loadInput(MODEL, since);

      expect(input.jobs.map((j) => [j.jobId, j.kind])).toEqual(
        expect.arrayContaining([
          [listing, 'job'],
          [rejected, 'job'],
          [post, 'post'],
        ]),
      );
      expect(input.jobs).toHaveLength(3);
      const loadedPost = input.jobs.find((j) => j.jobId === post)!;
      expect(loadedPost.outcomes).toEqual(['qualified']);
      expect(loadedPost.chunks).toHaveLength(2);
      expect(loadedPost.vector).toBeInstanceOf(Float32Array);
      expect(loadedPost.vector[0]).toBeCloseTo(Math.SQRT1_2, 5);
      const loaded = (id: string) => input.jobs.find((j) => j.jobId === id)!;
      expect(loaded(listing).outcomes).toEqual(['review']);
      expect(loaded(rejected).outcomes).toEqual(['rejected']);
      expect(loaded(listing).prefilterSkipped).toBe(false);
      // Listings only, qualified or review, oldest first.
      expect(input.verdicts.map((v) => [v.jobId, v.outcome])).toEqual([
        [earlier, 'qualified'],
        [listing, 'review'],
        [unembedded, 'qualified'],
      ]);
      // A history listing first seen before the window brings its own vectors (this model's).
      expect(input.historyJobs.map((j) => j.jobId)).toEqual([earlier]);
      expect(input.historyJobs[0]!.vector[0]).toBeCloseTo(Math.SQRT1_2, 5);
      expect(input.profiles.map((x) => x.profileId)).toEqual([p.id]);
    });

    it('counts as kept a verdict at an old profile version or by an unpublished profile, and flags prefilter skips', async () => {
      const report = new GateReportRepository({ db } as DatabaseService);
      const p = await profile();
      const gone = await profile();
      const closed = await scopedJob({ closed: true, firstSeenAt: recent });
      const post = await scopedJob({ kind: 'post', firstSeenAt: recent });
      const role = await scopedJob({ kind: 'post_role', parentJobId: post });
      const skipped = await scopedJob({ firstSeenAt: recent });
      for (const id of [closed, post, skipped])
        await storeVector(id, axes(1, 0));
      // Qualified at version n; the profile has moved on since and the job closed.
      await match(p, closed);
      await db.execute(
        db.raw
          .sql`UPDATE profiles SET "matchVersion" = "matchVersion" + 1 WHERE id = ${p.id}::uuid`
          .affectedCount()
          .build(),
      );
      expect(await matchVersion(p.id)).toBe(p.matchVersion + 1);
      await match(gone, role, { outcome: 'review' });
      await unpublish(gone.id);
      await db.execute(
        db.raw
          .sql`UPDATE normalized_jobs SET "processingStatus" = 'skipped' WHERE id = ${skipped}::uuid`
          .affectedCount()
          .build(),
      );

      const input = await report.loadInput(MODEL, since);

      const loaded = (id: string) => input.jobs.find((j) => j.jobId === id)!;
      expect(loaded(closed).outcomes).toEqual(['qualified']);
      expect(loaded(post).outcomes).toEqual(['review']);
      expect(loaded(skipped).outcomes).toEqual([]);
      expect(loaded(skipped).prefilterSkipped).toBe(true);
      expect(loaded(closed).prefilterSkipped).toBe(false);
      // History (B) still takes current verdicts of published profiles only.
      expect(input.verdicts).toEqual([]);
    });

    it('lists embeddable jobs in the window with no job vector for the model, oldest first', async () => {
      const report = new GateReportRepository({ db } as DatabaseService);
      const newer = await scopedJob({ linkedIn: true, firstSeenAt: recent });
      const older = await scopedJob({
        linkedIn: true,
        closed: true,
        firstSeenAt: new Date(now.getTime() - 3 * DAY),
      });
      const post = await scopedJob({ kind: 'post', firstSeenAt: recent });
      const embedded = await scopedJob({ linkedIn: true, firstSeenAt: recent });
      await storeVector(embedded, axes(1, 0));
      await scopedJob({ linkedIn: true, firstSeenAt: old });
      await scopedJob({ firstSeenAt: recent }); // out of the processor's scope
      await scopedJob({ kind: 'post_role', parentJobId: post });

      const ids = await report.listBackfill(MODEL, since);
      expect(ids[0]).toBe(older);
      expect([...ids].sort()).toEqual([older, newer, post].sort());
      expect(await report.countBackfill(MODEL, since)).toBe(3);
      expect(await report.listBackfill('gte-small', since)).toContain(embedded);
    });
  });

  describe('sweepRetention', () => {
    const now = new Date();
    const old = new Date(now.getTime() - 31 * DAY);

    it('keeps everything of a job first seen within 30 days, then keeps only job vectors in use', async () => {
      const p = await profile();
      const draft = await profile();
      const recent = new Date(now.getTime() - 5 * DAY);
      const closedRecent = await scopedJob({
        closed: true,
        firstSeenAt: recent,
      });
      const closedOld = await scopedJob({ closed: true, firstSeenAt: old });
      const closedOldInB = await scopedJob({ closed: true, firstSeenAt: old });
      const openOld = await scopedJob({ firstSeenAt: old });
      const openOldInB = await scopedJob({ firstSeenAt: old });
      const jobs = [closedRecent, closedOld, closedOldInB, openOld, openOldInB];
      for (const id of jobs) {
        await storeVector(id, axes(1, 0));
        await repo.saveRelevance(
          id,
          MODEL,
          {
            bestScore: 0.5,
            bestProfileId: p.id,
            textScore: 0.5,
            historyScore: null,
          },
          now,
        );
      }
      await match(p, closedOldInB);
      await match(p, openOldInB);
      await repo.saveProfile(p.id, MODEL, p.matchVersion, 'h', axes(1, 0));
      await repo.saveProfile(
        draft.id,
        MODEL,
        draft.matchVersion,
        'h',
        axes(1, 0),
      );
      await unpublish(draft.id);

      expect(await repo.sweepRetention(now)).toEqual({
        chunks: 8,
        jobs: 1,
        profiles: 1,
      });
      // Within the window: every row stays, closed or not.
      expect(await chunkIndexes(closedRecent)).toEqual([-1, 0, 1]);
      // Past it: chunks go; the job vector stays while open or in a B.
      expect(await chunkIndexes(closedOld)).toEqual([]);
      expect(await chunkIndexes(closedOldInB)).toEqual([-1]);
      expect(await chunkIndexes(openOld)).toEqual([-1]);
      expect(await chunkIndexes(openOldInB)).toEqual([-1]);
      const relevance = await db.orm.public.JobRelevance.all();
      expect(relevance.map((r) => r.jobId).sort()).toEqual(
        [closedRecent, closedOldInB, openOld, openOldInB].sort(),
      );
      const profiles = await db.orm.public.ProfileEmbedding.all();
      expect(profiles.map((r) => r.profileId)).toEqual([p.id]);
      expect(await embeddingRows()).toBe(6);
    });
  });
});
