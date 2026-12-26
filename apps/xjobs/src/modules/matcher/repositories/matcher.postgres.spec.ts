import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { Channel } from 'src/common/enums';
import type { DatabaseService } from 'src/database';
import { deleteJobMatches } from 'src/database/job-matches';
import {
  createDatabaseClient,
  type DatabaseClient,
  processorListsSeed,
} from '@xjobs/database';
import type { SeedEnvironmentVariables } from 'src/config';
import { EXTRACTION_SCHEMA_VERSION } from 'src/modules/processor/schema';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { fixtureDocumentV4 } from 'src/modules/processor/schema/fixture-v4.testing';
import { FACTS_VERSION } from 'src/modules/facts/config/facts.config';
import { MATCHER_VERSION } from '../config/matcher.config';
import { PrismaRatesRepository } from 'src/modules/rates/rates.repository';
import {
  type DecisionInputs,
  type MatcherRepository,
  postAuthors,
  PrismaMatcherRepository,
  type StoredMatch,
} from './matcher.repository';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables. Every
 * test on that database lives in this file and the processor one, so they
 * never run in parallel.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-11-01T08:00:00Z');
const DAY = 86_400_000;

describe.skipIf(!url)('matcher repository in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaMatcherRepository;

  async function sql(statement: TemplateStringsArray): Promise<void> {
    await db.execute(db.raw.sql(statement).affectedCount().build());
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
    await db.orm.public.RawItem.where({ id: item.id }).updateAll({
      latestVersionId: version.id,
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

  async function extraction(
    jobId: string,
    schemaVersion = EXTRACTION_SCHEMA_VERSION,
  ): Promise<string> {
    const row = await db.orm.public.JobExtraction.create({
      jobId,
      inputHash: randomUUID(),
      schemaVersion,
      promptHash: 'p',
      decisionModel: 'd',
      extractionModel: 'e',
      data: (schemaVersion === 4
        ? fixtureDocumentV4()
        : fixtureDocument()) as never,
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

  interface JobSpec {
    channels?: Channel[];
    closed?: boolean;
    lastSeenAt?: Date;
    firstSeenAt?: Date;
    processingStatus?: string | null;
    schemaVersion?: number;
    expiresAt?: Date | null;
  }

  /** A processed active job with a current extraction, last seen now. */
  async function job(spec: JobSpec = {}): Promise<{
    id: string;
    extractionId: string;
  }> {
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
      closed: spec.closed ?? false,
      fieldSources: {},
      firstSeenAt:
        spec.firstSeenAt ??
        new Date(Math.min(t0.getTime(), (spec.lastSeenAt ?? t0).getTime())),
      lastSeenAt: spec.lastSeenAt ?? new Date(),
      processingStatus:
        spec.processingStatus === undefined
          ? 'processed'
          : spec.processingStatus,
      processingReason: null,
      processingRequestedAt: t0,
      normalizerVersion: 1,
      ...(spec.expiresAt ? { expiresAt: spec.expiresAt } : {}),
    } as never);
    for (const channel of spec.channels ?? [Channel.LINKEDIN_JOB_BOARD])
      await source(row.id, channel);
    const extractionId = await extraction(row.id, spec.schemaVersion);
    await db.orm.public.NormalizedJob.where({ id: row.id }).updateAll({
      currentExtractionId: extractionId,
    });
    return { id: row.id, extractionId };
  }

  /** Stores the job's facts row as `FactsService.build` would, built now. */
  async function facts(
    j: { id: string; extractionId: string },
    over: { factsHash?: string; closed?: boolean; factsVersion?: number } = {},
  ): Promise<void> {
    await db.execute(
      db.raw.sql`INSERT INTO job_facts
          ("jobId", "extractionId", "factsVersion", "factsHash", facts, closed, "inputVersion",
           "builtAt", "createdAt", "updatedAt")
        VALUES (${j.id}::uuid, ${j.extractionId}::uuid, ${over.factsVersion ?? FACTS_VERSION}::int,
          ${over.factsHash ?? 'h1'}::text, '{}'::jsonb, ${over.closed ?? false}::boolean,
          (SELECT "factsInputVersion" FROM normalized_jobs WHERE id = ${j.id}::uuid), now(), now(), now())
        ON CONFLICT ("jobId") DO UPDATE SET
          "extractionId" = EXCLUDED."extractionId", "factsVersion" = EXCLUDED."factsVersion",
          "factsHash" = EXCLUDED."factsHash", closed = EXCLUDED.closed,
          "inputVersion" = EXCLUDED."inputVersion", "builtAt" = now()`
        .affectedCount()
        .build(),
    );
  }

  async function profile(opts: { postSearch?: boolean } = {}): Promise<{
    id: string;
    userId: string;
    matchVersion: number;
  }> {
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
      // A profile may not name worldwide (migration profile_places_no_worldwide).
      locations: {
        remote: [],
        hybrid: [],
        onsite: [],
      },
      // Remote searches where the user lives and can work, then these.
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
      technology: 'python',
      isMain: true,
    } as never);
    // A switch is an engine write: it never bumps matchVersion.
    if (opts.postSearch)
      await db.execute(
        db.raw
          .sql`UPDATE profiles SET "postSearch" = true WHERE id = ${row.id}::uuid`
          .affectedCount()
          .build(),
      );
    // The trigger stamps each on-time now; a long-past stamp lets every fixture job (first seen at t0) act.
    await db.execute(
      db.raw
        .sql`UPDATE profiles SET "boardSearchOnAt" = timestamptz '2000-01-01',
          "postSearchOnAt" = CASE WHEN "postSearch" THEN timestamptz '2000-01-01' END
          WHERE id = ${row.id}::uuid`
        .affectedCount()
        .build(),
    );
    // The skill insert above bumped the version (trigger), so read it back.
    const fresh = await db.orm.public.Profile.where({ id: row.id }).first();
    return {
      id: row.id,
      userId,
      matchVersion: (fresh as unknown as { matchVersion: number }).matchVersion,
    };
  }

  const decision = (
    over: Partial<StoredMatch> = {},
  ): Omit<
    StoredMatch,
    | 'profileId'
    | 'userId'
    | 'jobId'
    | 'extractionId'
    | 'factsHash'
    | 'profileVersion'
    | 'eligibilityVersion'
  > => ({
    outcome: 'qualified',
    unverified: false,
    review: null,
    locationTier: null,
    locationRank: null,
    stackMissing: null,
    fitSources: null,
    placePostedAt: null,
    placeFirstSeenAt: null,
    checks: [
      {
        rule: 'position',
        outcome: 'pass',
        jobValue: 'backend',
        profileValue: 'backend_engineer',
        reason: 'same',
        unsure: false,
        unsureField: null,
      },
    ],
    ...over,
  });

  const row = (
    p: { id: string; userId: string; matchVersion: number },
    j: { id: string; extractionId: string },
    over: Partial<StoredMatch> = {},
  ): StoredMatch => ({
    profileId: p.id,
    userId: p.userId,
    jobId: j.id,
    extractionId: j.extractionId,
    factsHash: 'h1',
    profileVersion: p.matchVersion,
    eligibilityVersion: 0,
    ...decision(),
    ...over,
  });

  /** What a profile edit does through its triggers: raise `matchVersion`, here to `version`. */
  async function setMatchVersion(id: string, version: number) {
    await db.execute(
      db.raw
        .sql`UPDATE profiles SET "matchVersion" = ${String(version)}::int WHERE id = ${id}::uuid`
        .affectedCount()
        .build(),
    );
  }

  const storedFacts = (jobId: string) =>
    db.orm.public.JobFacts.where({ jobId }).first();

  /** The job's inputs as they are now: what a run that starts now reads. */
  async function readInputs(jobId: string): Promise<DecisionInputs> {
    const j = await db.orm.public.NormalizedJob.where({ id: jobId }).first();
    const post = j?.parentJobId
      ? await db.orm.public.NormalizedJob.where({ id: j.parentJobId }).first()
      : null;
    return {
      inputVersion: j!.factsInputVersion,
      extractionId: j!.currentExtractionId!,
      factsHash: (await storedFacts(jobId))?.factsHash ?? '',
      post: post && {
        postId: post.id,
        extractionId: post.currentExtractionId,
        authorKeys: postAuthors(post.postSources)
          .map((a) => a.key)
          .sort(),
      },
    };
  }

  /**
   * Saves rows decided on the inputs as they are now, one job after another. A job without
   * facts gets some first, as a run builds them before it decides.
   */
  async function save(
    rows: StoredMatch[],
    on: MatcherRepository = repo,
  ): Promise<{ deliveryIds: string[]; emailIds: string[] }> {
    const deliveryIds: string[] = [];
    const emailIds: string[] = [];
    for (const jobId of new Set(rows.map((r) => r.jobId))) {
      const ofJob = rows.filter((r) => r.jobId === jobId);
      const [{ extractionId, factsHash }] = ofJob;
      if (!(await storedFacts(jobId)))
        await facts({ id: jobId, extractionId }, { factsHash });
      const out = await on.upsertMatches(jobId, ofJob, await readInputs(jobId));
      if (out.status !== 'saved') throw new Error(`job ${jobId}: outdated`);
      deliveryIds.push(...out.deliveryIds);
      emailIds.push(...out.emailIds);
    }
    return { deliveryIds, emailIds };
  }

  /** Resolves once a query waits for a lock the backend holds; fails after 3 s. */
  const waitsFor = (pid: number) =>
    vi.waitFor(
      async () => {
        const waiting = await db.query(
          db.raw.sql`SELECT pid FROM pg_stat_activity
            WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`
            .returnsRow({ pid: 'pg/int4@1' })
            .build(),
        );
        expect(waiting).toHaveLength(1);
      },
      { timeout: 3000, interval: 20 },
    );

  async function matchRow(profileId: string, jobId: string) {
    return db.orm.public.JobMatch.where({ profileId, jobId }).first();
  }

  interface RoleSpec {
    postedAt?: Date | null;
    verdictConfidence?: string | null;
    processingStatus?: string;
    postSources?: unknown;
    /** The role's howToApply.email in its post's extraction. */
    contactEmail?: string;
  }

  /** Two sources: a plain post by Jane, and Sam's share of an original by Acme. */
  const TWO_SOURCES = {
    sources: [
      {
        author: { key: 'profile:jane-doe', name: 'Jane Doe' },
        original: null,
      },
      {
        author: { key: 'profile:sam-lee', name: 'Sam Lee' },
        original: { author: { key: 'company:acme', name: 'Acme' } },
      },
    ],
  };

  /**
   * A processed `post` job with its post extraction, and one `post_role` job
   * under it whose current extraction is a listing-shaped row of the post job
   * (as PostStore writes it). The role job has no source of its own.
   */
  async function roleJob(spec: RoleSpec = {}): Promise<{
    id: string;
    extractionId: string;
    postJobId: string;
  }> {
    const base = {
      status: 'active',
      mergedIntoId: null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      location: null,
      contractType: null,
      experienceLevel: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      descriptionText: 'We are hiring a backend engineer.',
      closed: false,
      fieldSources: {},
      firstSeenAt: t0,
      lastSeenAt: new Date(),
      processingReason: null,
      processingRequestedAt: t0,
      normalizerVersion: 1,
    };
    const post = await db.orm.public.NormalizedJob.create({
      ...base,
      jobKey: randomUUID(),
      kind: 'post',
      postingUrl: `https://www.linkedin.com/feed/update/${randomUUID()}`,
      processingStatus: 'processed',
      postSources: (spec.postSources ?? TWO_SOURCES) as never,
    } as never);
    const postExtraction = await db.orm.public.JobExtraction.create({
      jobId: post.id,
      inputHash: randomUUID(),
      schemaVersion: 1,
      promptHash: 'p',
      decisionModel: null,
      extractionModel: 'e',
      data: (spec.contactEmail
        ? {
            roles: [
              { roleKey: 'r1', howToApply: { email: spec.contactEmail } },
            ],
          }
        : {}) as never,
      needsReview: false,
      docType: 'post',
      verdict: 'hiring',
      verdictReason: 'hiring',
      verdictConfidence:
        spec.verdictConfidence === undefined ? 'sure' : spec.verdictConfidence,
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
    } as never);
    await db.orm.public.NormalizedJob.where({ id: post.id }).updateAll({
      currentExtractionId: postExtraction.id,
    });
    const role = await db.orm.public.NormalizedJob.create({
      ...base,
      jobKey: `${post.jobKey}#role:r1`,
      kind: 'post_role',
      parentJobId: post.id,
      roleKey: 'r1',
      postingUrl: post.postingUrl,
      processingStatus: spec.processingStatus ?? 'processed',
      ...(spec.postedAt === null
        ? {}
        : { postedAt: spec.postedAt ?? new Date(Date.now() - 2 * DAY) }),
    } as never);
    const extractionId = await extraction(post.id);
    await db.orm.public.NormalizedJob.where({ id: role.id }).updateAll({
      currentExtractionId: extractionId,
    });
    return { id: role.id, extractionId, postJobId: post.id };
  }

  async function block(userId: string, authorKey: string, name?: string) {
    await db.orm.public.BlockedAuthor.create({
      userId,
      authorKey,
      name: name ?? null,
      profileUrl: null,
    } as never);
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
    repo = new PrismaMatcherRepository(
      { db } as DatabaseService,
      new PrismaRatesRepository({ db } as DatabaseService),
    );
    await sql`TRUNCATE processing_attempts, job_extractions, cities, region_countries, tech_tags, regions, countries, role_kinds, seniorities, arrangements, contract_types, engagements, junk_flags CASCADE`;
    await db.transaction((tx) =>
      processorListsSeed.run(tx, {} as SeedEnvironmentVariables),
    );
    // Profiles name their languages from this list; the test database starts empty.
    await sql`INSERT INTO iso_languages (code, label) VALUES ('en', 'English'), ('fr', 'French') ON CONFLICT (code) DO NOTHING`;
  }, 120_000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await sql`TRUNCATE blocked_authors, webhook_deliveries, webhooks, job_matches, work_authorizations, job_fact_conflicts, job_facts, profile_skills, profiles, processing_attempts, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_sightings, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`;
  });

  describe('loadCandidate', () => {
    it('returns the current extraction of a fresh processed job', async () => {
      const j = await job();
      expect(await repo.loadCandidate(j.id)).toEqual({
        extractionId: j.extractionId,
        inputVersion: 0,
        kind: 'job',
        post: null,
        places: null,
      });
      expect(await repo.listMatchableJobs()).toContain(j.id);
    });

    it("reads the job's places list", async () => {
      const j = await job();
      const places = [
        {
          rawItemId: randomUUID(),
          channel: Channel.LINKEDIN_JOB_BOARD,
          location: 'Toronto, Canada',
          city: 'Toronto',
          state: null,
          countryCode: 'CA',
          regionCode: null,
          geoId: null,
          applyUrl: null,
          postingUrl: 'https://www.linkedin.com/jobs/view/1',
          closed: false,
          postedAt: '2026-12-16T08:00:00.000Z',
          firstSeenAt: '2026-12-16T09:00:00.000Z',
        },
      ];
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        places,
      } as never);
      expect((await repo.loadCandidate(j.id))?.places).toEqual(places);
    });

    it.each([
      ['closed', () => job({ closed: true })],
      ['pending', () => job({ processingStatus: 'pending' })],
      ['schema version 2', () => job({ schemaVersion: 2 })],
      ['no LinkedIn source', () => job({ channels: [Channel.ASHBY] })],
      [
        'merged',
        async () => {
          const j = await job();
          const target = await job();
          await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
            status: 'merged',
            mergedIntoId: target.id,
          });
          return j;
        },
      ],
    ])('returns null for a %s job', async (_name, make) => {
      const j = await make();
      expect(await repo.loadCandidate(j.id)).toBeNull();
      expect(await repo.listMatchableJobs()).not.toContain(j.id);
      expect(await repo.listStaleJobs(10)).not.toContain(j.id);
    });

    it('a job last seen 8 days ago is not listed', async () => {
      await profile();
      const old = await job({ lastSeenAt: new Date(Date.now() - 8 * DAY) });
      const recent = await job({ lastSeenAt: new Date(Date.now() - 6 * DAY) });
      expect(await repo.loadCandidate(old.id)).toBeNull();
      expect(await repo.listMatchableJobs()).toEqual([recent.id]);
      expect(await repo.listStaleJobs(10)).toEqual([recent.id]);
    });

    it('admits a v4 and a v5 extraction', async () => {
      const v4 = await job({ schemaVersion: 4 });
      const v5 = await job({ schemaVersion: 5 });
      for (const j of [v4, v5]) {
        expect(await repo.loadCandidate(j.id)).toMatchObject({
          extractionId: j.extractionId,
        });
        expect(await repo.listMatchableJobs()).toContain(j.id);
      }
    });

    it('lists only jobs first seen within the last n days when given n', async () => {
      const recent = await job({ firstSeenAt: new Date(Date.now() - 2 * DAY) });
      const old = await job({ firstSeenAt: new Date(Date.now() - 8 * DAY) });
      const ids = await repo.listMatchableJobs(7);
      expect(ids).toContain(recent.id);
      expect(ids).not.toContain(old.id);
      expect(await repo.listMatchableJobs()).toContain(old.id);
    });

    it('returns null for an unknown job', async () => {
      expect(await repo.loadCandidate(randomUUID())).toBeNull();
    });
  });

  describe('listPublishedProfiles', () => {
    it('returns published profiles with skills, and only stale ones on request', async () => {
      const p = await profile();
      const j = await job();
      const all = await repo.listPublishedProfiles();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({
        id: p.id,
        userId: p.userId,
        position: 'backend_engineer',
        seniorities: ['senior'],
        yearsOfExperience: 6,
        timezoneMin: -60,
        timezoneMax: 180,
        skills: [{ technology: 'python', isMain: true }],
        matchVersion: p.matchVersion,
        eligibilityVersion: 0,
      });
      const stale = {
        jobId: j.id,
        factsHash: 'h1',
        extractionId: j.extractionId,
      };
      expect(
        await repo.listPublishedProfiles({ onlyStaleFor: stale }),
      ).toHaveLength(1);
      await save([row(p, j)]);
      expect(
        await repo.listPublishedProfiles({ onlyStaleFor: stale }),
      ).toHaveLength(0);
      expect(
        await repo.listPublishedProfiles({
          onlyStaleFor: {
            jobId: j.id,
            factsHash: 'h2',
            extractionId: j.extractionId,
          },
        }),
      ).toHaveLength(1);
    });

    it("loads contract types, languages and the user's eligibility", async () => {
      const p = await profile();
      const other = await profile();
      await db.orm.public.Profile.where({ id: p.id }).updateAll({
        contractTypes: ['full_time', 'contract'],
        languages: [
          { lang: 'en', level: 'fluent' },
          { lang: 'fr', level: 'native' },
        ],
      } as never);
      await db.orm.public.User.where({ id: p.userId }).updateAll({
        residenceCountry: 'MA',
        acceptsSponsorship: true,
      } as never);
      for (const [kind, place] of [
        ['citizenship', 'MA'],
        ['work-permit', 'EU'],
      ])
        await db.orm.public.WorkAuthorization.create({
          userId: p.userId,
          kind,
          place,
        } as never);
      const byId = new Map(
        (await repo.listPublishedProfiles()).map((x) => [x.id, x]),
      );
      expect(byId.get(p.id)).toMatchObject({
        contractTypes: ['full_time', 'contract'],
        languages: [
          { lang: 'en', level: 'fluent' },
          { lang: 'fr', level: 'native' },
        ],
        eligibility: {
          residenceCountry: 'MA',
          acceptsSponsorship: true,
        },
      });
      expect(
        [...(byId.get(p.id)?.eligibility.authorizations ?? [])].sort((a, b) =>
          a.kind.localeCompare(b.kind),
        ),
      ).toEqual([
        { kind: 'citizenship', place: 'MA' },
        { kind: 'work-permit', place: 'EU' },
      ]);
      expect(byId.get(other.id)).toMatchObject({
        contractTypes: ['full_time'],
        languages: [{ lang: 'en', level: 'fluent' }],
        eligibility: {
          authorizations: [],
          residenceCountry: null,
          acceptsSponsorship: null,
        },
      });
    });

    it('loads the work places (no clearance) and remoteAlsoOk apart, and only the office locations', async () => {
      const p = await profile();
      const none = await profile();
      await db.orm.public.Profile.where({ id: p.id }).updateAll({
        remoteAlsoOk: [
          { kind: 'region', code: 'EMEA' },
          { kind: 'country', code: 'MA' },
          { kind: 'country', code: 'US' },
        ],
      } as never);
      await db.orm.public.User.where({ id: p.userId }).updateAll({
        residenceCountry: 'MA',
      } as never);
      for (const [kind, place] of [
        ['work-permit', 'EU'],
        ['clearance', 'US'],
      ])
        await db.orm.public.WorkAuthorization.create({
          userId: p.userId,
          kind,
          place,
        } as never);
      const byId = new Map(
        (await repo.listPublishedProfiles()).map((x) => [x.id, x]),
      );
      expect(byId.get(p.id)).toMatchObject({
        workPlaces: ['MA', 'EU'],
        remoteAlsoOk: [
          { kind: 'region', code: 'EMEA' },
          { kind: 'country', code: 'MA' },
          { kind: 'country', code: 'US' },
        ],
      });
      expect(byId.get(p.id)?.locations).toEqual({ hybrid: [], onsite: [] });
      // No residence, no authorization: no work place.
      expect(byId.get(none.id)).toMatchObject({
        workPlaces: [],
        remoteAlsoOk: [{ kind: 'region', code: 'EMEA' }],
      });
    });

    it('loads acceptsOtherPostingLanguages with the profile', async () => {
      const p = await profile();
      const other = await profile();
      await db.orm.public.Profile.where({ id: p.id }).updateAll({
        acceptsOtherPostingLanguages: true,
      } as never);
      const byId = new Map(
        (await repo.listPublishedProfiles()).map((x) => [x.id, x]),
      );
      expect(byId.get(p.id)?.acceptsOtherPostingLanguages).toBe(true);
      expect(byId.get(other.id)?.acceptsOtherPostingLanguages).toBe(false);
    });

    it('skips drafts', async () => {
      const p = await profile();
      await db.orm.public.Profile.where({ id: p.id }).updateAll({
        state: 'draft',
        publishedAt: null,
      } as never);
      expect(await repo.listPublishedProfiles()).toHaveLength(0);
    });
  });

  describe('loadContext', () => {
    it('reads regions, cities, approved countries, tech implications and languages', async () => {
      const ctx = await repo.loadContext();
      expect(ctx.places.countriesOfRegion.size).toBeGreaterThan(0);
      expect(ctx.places.countries.has('FR')).toBe(true);
      expect(ctx.places.countries.has('UK')).toBe(false);
      expect(ctx.tech.implies.has('nestjs')).toBe(true);
      expect(ctx.tech.languages.has('python')).toBe(true);
      expect(ctx.tech.languages.has('react')).toBe(false);
    });

    it('the tags signature moves with an approval, implies and isLanguage, not with occurrences', async () => {
      const signature = () => repo.tagsSignature();
      const seen = [await signature()];
      expect(seen[0]).not.toBe('');
      await db.orm.public.TechTag.create({
        code: 'zz_signature',
        label: 'Signature',
        aliases: [],
        status: 'proposed',
        occurrences: 1,
        firstSeenAt: new Date(),
        approvedAt: null,
        family: null,
        implies: [],
        isLanguage: false,
      });
      try {
        // A proposed tag is not read, and neither are sightings.
        await sql`UPDATE tech_tags SET occurrences = occurrences + 1`;
        expect(await signature()).toBe(seen[0]);
        await sql`UPDATE tech_tags SET status = 'approved' WHERE code = 'zz_signature'`;
        seen.push(await signature());
        await sql`UPDATE tech_tags SET implies = ARRAY['python'] WHERE code = 'zz_signature'`;
        seen.push(await signature());
        await sql`UPDATE tech_tags SET "isLanguage" = true WHERE code = 'zz_signature'`;
        seen.push(await signature());
        await sql`UPDATE tech_tags SET occurrences = occurrences + 1`;
        expect(await signature()).toBe(seen.at(-1));
        expect(new Set(seen).size).toBe(seen.length);
      } finally {
        await sql`DELETE FROM tech_tags WHERE code = 'zz_signature'`;
      }
    });
  });

  describe('stale jobs', () => {
    it('lists a job with no row, then not, then again on a stale row', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      await save([row(p, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);

      await db.orm.public.JobMatch.where({
        profileId: p.id,
        jobId: j.id,
      }).updateAll({ matcherVersion: 0 });
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
    });

    it('a facts change makes rows stale', async () => {
      const p = await profile();
      const j = await job();
      await facts(j, { factsHash: 'h1' });
      await save([row(p, j, { factsHash: 'h1' })]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      await facts(j, { factsHash: 'h2' });
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      expect(
        await repo.listPublishedProfiles({
          onlyStaleFor: {
            jobId: j.id,
            factsHash: 'h2',
            extractionId: j.extractionId,
          },
        }),
      ).toHaveLength(1);
      await save([row(p, j, { factsHash: 'h2' })]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('a new extraction with the same facts makes rows stale (its needsReview may differ)', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j)]);
      const newer = await extraction(j.id);
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        currentExtractionId: newer,
      });
      // The facts were built from the old extraction: build them again.
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      await facts({ id: j.id, extractionId: newer });
      // Same facts hash, but the rows were decided on the old extraction.
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      expect(
        await repo.listPublishedProfiles({
          onlyStaleFor: { jobId: j.id, factsHash: 'h1', extractionId: newer },
        }),
      ).toHaveLength(1);
      await save([row(p, { id: j.id, extractionId: newer })]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      expect(
        await repo.listPublishedProfiles({
          onlyStaleFor: { jobId: j.id, factsHash: 'h1', extractionId: newer },
        }),
      ).toHaveLength(0);
    });

    it.each([
      ['are missing', async () => sql`DELETE FROM job_facts`],
      [
        'come from an older rule set',
        async (j: { id: string; extractionId: string }) =>
          facts(j, { factsVersion: FACTS_VERSION - 1 }),
      ],
      [
        'were built from older inputs',
        async (j: { id: string; extractionId: string }) => {
          await facts(j);
          await sql`UPDATE job_facts SET "inputVersion" = -1`;
        },
      ],
    ])(
      'lists a job whose facts %s, even with current rows',
      async (_n, make) => {
        const p = await profile();
        const j = await job();
        await save([row(p, j)]);
        await make(j);
        expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      },
    );

    it('a sighting that only moves updatedAt is not stale', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j)]);
      await sql`UPDATE normalized_jobs SET "lastSeenAt" = now(), "updatedAt" = now() + interval '1 minute'`;
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('a changed location is stale until its facts are built again', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j)]);
      await sql`UPDATE normalized_jobs SET location = 'Paris, France'`;
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      // The same facts come out, so the decision stays current.
      await facts(j);
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('an expired job is not listed', async () => {
      await profile();
      const j = await job({ expiresAt: new Date(Date.now() - DAY) });
      expect(await repo.listStaleJobs(10)).toEqual([]);
      expect(await repo.listMatchableJobs()).toEqual([]);
      expect(await repo.listMatchableJobs(7)).toEqual([]);
      // A match asked for by hand still reads it, and finds it closed.
      expect(await repo.loadCandidate(j.id)).not.toBeNull();
    });

    it('an expired job extended is listed again', async () => {
      const p = await profile();
      const j = await job({ expiresAt: new Date(Date.now() - DAY) });
      await facts(j, { closed: true });
      await save([row(p, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        expiresAt: new Date(Date.now() + DAY),
      } as never);
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
    });

    it('a closed job is not listed again once its facts are built', async () => {
      const p = await profile();
      const j = await job();
      await save([row(p, j, { factsHash: 'open' })]);
      await sql`DELETE FROM job_facts`;
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      await facts(j, { factsHash: 'closed', closed: true });
      expect(await repo.listStaleJobs(10)).toEqual([]);
      await profile();
      expect(await repo.listStaleJobs(10)).toEqual([]);
      expect(await repo.matchesForJob(j.id)).toHaveLength(1);
      expect(await repo.deleteInactive()).toBe(0);
    });

    it('lists an already matched job again for a later profile', async () => {
      const first = await profile();
      const j = await job();
      await facts(j);
      await save([row(first, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      await profile();
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
    });

    it('a profile edit makes its rows stale', async () => {
      const p = await profile();
      const other = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j), row(other, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      await setMatchVersion(p.id, p.matchVersion + 1);
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      const stale = await repo.listPublishedProfiles({
        onlyStaleFor: {
          jobId: j.id,
          factsHash: 'h1',
          extractionId: j.extractionId,
        },
      });
      expect(stale.map((x) => x.id)).toEqual([p.id]);
      // Decided again on the edited profile, as the service records it.
      for (const edited of stale)
        await save([row({ ...p, matchVersion: edited.matchVersion }, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it("an eligibility bump makes the user's rows stale", async () => {
      const p = await profile();
      const other = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j), row(other, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      // The work_authorizations trigger bumps users.eligibilityVersion.
      await db.orm.public.WorkAuthorization.create({
        userId: p.userId,
        kind: 'citizenship',
        place: 'MA',
      } as never);
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      const stale = await repo.listPublishedProfiles({
        onlyStaleFor: {
          jobId: j.id,
          factsHash: 'h1',
          extractionId: j.extractionId,
        },
      });
      expect(stale.map((x) => x.id)).toEqual([p.id]);
      expect(stale[0]?.eligibilityVersion).toBe(1);
      // The same bump raises the profile's matchVersion, so its searches rebuild.
      expect(stale[0]!.matchVersion).toBeGreaterThan(p.matchVersion);
      await save([
        row(p, j, {
          eligibilityVersion: 1,
          profileVersion: stale[0]!.matchVersion,
        }),
      ]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('a row without a recorded eligibility version is not stale by it', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j)]);
      await sql`UPDATE job_matches SET "eligibilityVersion" = NULL`;
      await sql`UPDATE users SET "eligibilityVersion" = 3`;
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('a row with a null profileVersion is stale', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j)]);
      await sql`UPDATE job_matches SET "profileVersion" = NULL`;
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
    });

    it("stores the profile's matchVersion on each decision", async () => {
      const p = await profile();
      await setMatchVersion(p.id, 3);
      const j = await job();
      await facts(j);
      await save([row({ ...p, matchVersion: 3 }, j)]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ profileVersion: 3 });
    });

    it('a row on an older profile version is stale', async () => {
      const p = await profile();
      const other = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j), row(other, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
      await setMatchVersion(p.id, p.matchVersion + 1);
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      const stale = await repo.listPublishedProfiles({
        onlyStaleFor: {
          jobId: j.id,
          factsHash: 'h1',
          extractionId: j.extractionId,
        },
      });
      expect(stale.map((x) => x.id)).toEqual([p.id]);
    });

    it('an outcome flips when the edit changes it', async () => {
      const p = await profile();
      const j = await job();
      await facts(j);
      await save([row(p, j, { outcome: 'rejected' })]);
      const before = await matchRow(p.id, j.id);
      await setMatchVersion(p.id, p.matchVersion + 1);
      const [edited] = await repo.listPublishedProfiles({
        onlyStaleFor: {
          jobId: j.id,
          factsHash: 'h1',
          extractionId: j.extractionId,
        },
      });
      await save([row({ ...p, matchVersion: edited!.matchVersion }, j)]);
      const after = await matchRow(p.id, j.id);
      expect(after).toMatchObject({
        outcome: 'qualified',
        profileVersion: edited!.matchVersion,
      });
      expect(after!.decidedAt.getTime()).toBeGreaterThan(
        before!.decidedAt.getTime(),
      );
    });

    it('ignores unmatchable jobs and respects the limit', async () => {
      await profile();
      await job({ closed: true });
      const a = await job();
      await job();
      expect(await repo.listStaleJobs(10)).toHaveLength(2);
      expect(await repo.listStaleJobs(1)).toHaveLength(1);
      expect(await repo.listMatchableJobs()).toContain(a.id);
    });
  });

  describe('upsertMatches', () => {
    it('stores and reads back a review with its rule and field', async () => {
      const p = await profile();
      const j = await job();
      await save([
        row(p, j, {
          outcome: 'review',
          review: { rule: 'location', field: 'openings' },
        }),
      ]);
      const [stored] = await repo.matchesForJob(j.id);
      expect(stored).toMatchObject({
        outcome: 'review',
        unverified: false,
        review: { rule: 'location', field: 'openings' },
      });
      const raw = await matchRow(p.id, j.id);
      expect(raw).toMatchObject({
        reviewRule: 'location',
        reviewField: 'openings',
      });
      // A later qualified decision clears them.
      await save([row(p, j)]);
      expect(await matchRow(p.id, j.id)).toMatchObject({
        outcome: 'qualified',
        reviewRule: null,
        reviewField: null,
      });
    });

    it('stores the location tier of a decision and reads it back; null stays null', async () => {
      const p = await profile();
      const j = await job();
      const other = await profile();
      await save([
        row(p, j, { locationTier: 3 }),
        row(other, j, { locationTier: null }),
      ]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ locationTier: 3 });
      expect(await matchRow(other.id, j.id)).toMatchObject({
        locationTier: null,
      });
      const stored = await repo.matchesForJob(j.id);
      expect(stored.map((m) => m.locationTier).sort()).toEqual([3, null]);
      await save([row(p, j, { locationTier: 2 })]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ locationTier: 2 });
      await expect(
        save([row(p, j, { locationTier: 5 as unknown as 1 })]),
      ).rejects.toThrow();
    });

    it('stores the location rank of a decision and reads it back; null stays null; a later decision updates it', async () => {
      const p = await profile();
      const j = await job();
      const other = await profile();
      await save([
        row(p, j, { locationTier: 2, locationRank: 1 }),
        row(other, j, { locationTier: 2, locationRank: null }),
      ]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ locationRank: 1 });
      expect(await matchRow(other.id, j.id)).toMatchObject({
        locationRank: null,
      });
      const stored = await repo.matchesForJob(j.id);
      expect(stored.map((m) => m.locationRank).sort()).toEqual([1, null]);
      await save([row(p, j, { locationTier: 2, locationRank: 2 })]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ locationRank: 2 });
      await expect(
        save([row(p, j, { locationRank: 3 as unknown as 1 })]),
      ).rejects.toThrow();
    });

    it("stores the fitting places' times and reads them back; a later decision clears them", async () => {
      const p = await profile();
      const j = await job();
      const sources = [randomUUID(), randomUUID()];
      const postedAt = new Date('2026-12-16T08:00:00.000Z');
      const firstSeenAt = new Date('2026-12-16T09:00:00.000Z');
      await save([
        row(p, j, {
          fitSources: sources,
          placePostedAt: postedAt,
          placeFirstSeenAt: firstSeenAt,
        }),
      ]);
      expect(await matchRow(p.id, j.id)).toMatchObject({
        fitSources: sources,
        placePostedAt: postedAt,
        placeFirstSeenAt: firstSeenAt,
      });
      expect((await repo.matchesForJob(j.id))[0]).toMatchObject({
        fitSources: sources,
        placePostedAt: postedAt,
        placeFirstSeenAt: firstSeenAt,
      });
      // A rematch changes them; one with no posted time stores null.
      await save([
        row(p, j, {
          fitSources: sources.slice(1),
          placePostedAt: null,
          placeFirstSeenAt: postedAt,
        }),
      ]);
      expect(await matchRow(p.id, j.id)).toMatchObject({
        fitSources: sources.slice(1),
        placePostedAt: null,
        placeFirstSeenAt: postedAt,
      });
      // A rejection (the job's own times) clears them.
      await save([row(p, j, { outcome: 'rejected' })]);
      expect(await matchRow(p.id, j.id)).toMatchObject({
        fitSources: null,
        placePostedAt: null,
        placeFirstSeenAt: null,
      });
    });

    it('stores the missing technologies count and reads it back; null stays null', async () => {
      const p = await profile();
      const j = await job();
      const other = await profile();
      await save([
        row(p, j, { stackMissing: 1 }),
        row(other, j, { stackMissing: null }),
      ]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ stackMissing: 1 });
      expect(await matchRow(other.id, j.id)).toMatchObject({
        stackMissing: null,
      });
      const stored = await repo.matchesForJob(j.id);
      expect(stored.find((m) => m.profileId === p.id)?.stackMissing).toBe(1);
      expect(
        stored.find((m) => m.profileId === other.id)?.stackMissing,
      ).toBeNull();
      await save([row(p, j, { stackMissing: 0 })]);
      expect(await matchRow(p.id, j.id)).toMatchObject({ stackMissing: 0 });
      await expect(save([row(p, j, { stackMissing: -1 })])).rejects.toThrow();
    });

    it('refuses a review without its rule and field, and a rule on another outcome', async () => {
      const p = await profile();
      const j = await job();
      await expect(
        save([row(p, j, { outcome: 'review', review: null })]),
      ).rejects.toThrow();
      await expect(
        save([
          row(p, j, {
            outcome: 'rejected',
            review: { rule: 'stack', field: 'techStack' },
          }),
        ]),
      ).rejects.toThrow();
    });

    it('stores and reads back a decision', async () => {
      const p = await profile();
      const j = await job();
      await save([row(p, j)]);
      const [stored] = await repo.matchesForJob(j.id);
      expect(stored).toMatchObject({
        profileId: p.id,
        userId: p.userId,
        jobId: j.id,
        extractionId: j.extractionId,
        factsHash: 'h1',
        outcome: 'qualified',
        unverified: false,
        stackMissing: null,
      });
      expect(stored?.checks).toHaveLength(1);
      expect(await matchRow(p.id, j.id)).toMatchObject({
        matcherVersion: MATCHER_VERSION,
        profileVersion: p.matchVersion,
        eligibilityVersion: 0,
      });
      expect(stored).toMatchObject({
        profileVersion: p.matchVersion,
        eligibilityVersion: 0,
      });
    });

    it('reads stackMissing back as null and orders by profile', async () => {
      const p1 = await profile();
      const p2 = await profile();
      const j = await job();
      await save([row(p1, j), row(p2, j)]);
      const rows = await repo.matchesForJob(j.id);
      expect(rows.map((r) => r.profileId)).toEqual([p1.id, p2.id].sort());
      expect(rows.find((r) => r.profileId === p1.id)?.stackMissing).toBeNull();
    });

    it('keeps decidedAt for the same outcome and moves it on a change', async () => {
      const p = await profile();
      const j = await job();
      await save([row(p, j, { outcome: 'rejected' })]);
      const first = (await matchRow(p.id, j.id))!;
      await new Promise((r) => setTimeout(r, 20));
      await save([row(p, j, { outcome: 'rejected' })]);
      const second = (await matchRow(p.id, j.id))!;
      expect(second.decidedAt).toEqual(first.decidedAt);
      expect(second.updatedAt.getTime()).toBeGreaterThan(
        first.updatedAt.getTime(),
      );
      await new Promise((r) => setTimeout(r, 20));
      await save([row(p, j, { outcome: 'qualified' })]);
      const third = (await matchRow(p.id, j.id))!;
      expect(third.decidedAt.getTime()).toBeGreaterThan(
        first.decidedAt.getTime(),
      );
    });

    it('an unchanged outcome still records the new profileVersion and keeps decidedAt', async () => {
      const p = await profile();
      const j = await job();
      await save([row(p, j, { outcome: 'rejected' })]);
      const first = (await matchRow(p.id, j.id))!;
      await new Promise((r) => setTimeout(r, 20));
      const next = p.matchVersion + 1;
      await setMatchVersion(p.id, next);
      await save([row(p, j, { outcome: 'rejected', profileVersion: next })]);
      const second = (await matchRow(p.id, j.id))!;
      expect(second.profileVersion).toBe(next);
      expect(second.profileVersion).not.toBe(first.profileVersion);
      expect(second.decidedAt).toEqual(first.decidedAt);
    });

    // The post webhooks' cutoff (post_webhooks_since) reads job_matches."createdAt": a rematch
    // re-decides rows in place, so a role decided before the cutoff never looks new.
    it('re-deciding an existing row keeps its id and createdAt', async () => {
      const p = await profile();
      const j = await job();
      await save([row(p, j, { outcome: 'rejected' })]);
      const first = (await matchRow(p.id, j.id))!;
      await new Promise((r) => setTimeout(r, 20));
      await save([row(p, j, { outcome: 'qualified' })]);
      await save([row(p, j, { outcome: 'qualified' })]);
      const second = (await matchRow(p.id, j.id))!;
      expect(second.outcome).toBe('qualified');
      expect(second.id).toBe(first.id);
      expect(second.createdAt).toEqual(first.createdAt);
      expect(second.updatedAt.getTime()).toBeGreaterThan(
        first.updatedAt.getTime(),
      );
    });

    it('accepts an empty list', async () => {
      const j = await job();
      expect(
        await repo.upsertMatches(j.id, [], await readInputs(j.id)),
      ).toEqual({
        status: 'saved',
        deliveryIds: [],
        emailIds: [],
      });
    });
  });

  describe('upsertMatches and webhook deliveries', () => {
    /** A profile with a webhook on, and a job first seen after both. */
    async function watched() {
      const p = await profile();
      await db.execute(
        db.raw
          .sql`INSERT INTO webhooks (id, "userId", url, enabled, "enabledSince")
            VALUES (${randomUUID()}::uuid, ${p.userId}::uuid, 'https://hook.example.com/x', true, now() - interval '1 day')`
          .affectedCount()
          .build(),
      );
      const j = await job();
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      });
      return { p, j };
    }
    const deliveries = () => db.orm.public.WebhookDelivery.where({}).all();

    it('a qualified upsert creates a delivery and returns its id', async () => {
      const { p, j } = await watched();
      const { deliveryIds } = await save([row(p, j)]);
      const stored = await deliveries();
      expect(stored).toHaveLength(1);
      expect(deliveryIds).toEqual([stored[0]!.id]);
      expect(stored[0]).toMatchObject({
        trigger: 'decision',
        status: 'pending',
        profileId: p.id,
        jobId: j.id,
      });
    });

    it('a rejected upsert creates none', async () => {
      const { p, j } = await watched();
      const out = await save([row(p, j, { outcome: 'rejected' })]);
      expect(out).toEqual({ deliveryIds: [], emailIds: [] });
      expect(await deliveries()).toHaveLength(0);
    });

    it('re-upserting the same qualified row returns no ids', async () => {
      const { p, j } = await watched();
      expect((await save([row(p, j)])).deliveryIds).toHaveLength(1);
      expect(await save([row(p, j)])).toEqual({
        deliveryIds: [],
        emailIds: [],
      });
      expect(await deliveries()).toHaveLength(1);
    });

    it('rejected to qualified after a sent delivery returns no ids', async () => {
      const { p, j } = await watched();
      await save([row(p, j)]);
      await db.execute(
        db.raw.sql`UPDATE webhook_deliveries SET status = 'delivered'`
          .affectedCount()
          .build(),
      );
      await save([row(p, j, { outcome: 'rejected' })]);
      expect(await save([row(p, j)])).toEqual({
        deliveryIds: [],
        emailIds: [],
      });
      expect(await deliveries()).toHaveLength(1);
    });
  });

  describe('upsertMatches and jobs that left the matched set', () => {
    /** A profile with a webhook on, so a saved qualified row would create a delivery. */
    async function watched() {
      const p = await profile();
      await db.execute(
        db.raw
          .sql`INSERT INTO webhooks (id, "userId", url, enabled, "enabledSince")
            VALUES (${randomUUID()}::uuid, ${p.userId}::uuid, 'https://hook.example.com/x', true, now() - interval '1 day')`
          .affectedCount()
          .build(),
      );
      return p;
    }
    /** A job the webhook may tell about: first seen after it went on. */
    const freshJob = () => job({ firstSeenAt: new Date() });

    it('upsertMatches saves nothing for a merged or archived job', async () => {
      const p = await watched();
      const [merged, archived, kept] = [
        await freshJob(),
        await freshJob(),
        await freshJob(),
      ];
      await db.orm.public.NormalizedJob.where({ id: merged.id }).updateAll({
        status: 'merged',
        mergedIntoId: kept.id,
      });
      await db.orm.public.NormalizedJob.where({ id: archived.id }).updateAll({
        processingStatus: 'archived',
      });

      expect(await save([row(p, merged), row(p, archived)])).toEqual({
        deliveryIds: [],
        emailIds: [],
      });
      expect(await db.orm.public.JobMatch.all()).toEqual([]);
      expect(await db.orm.public.WebhookDelivery.all()).toEqual([]);

      // A job still matched is saved.
      const out = await save([row(p, merged), row(p, kept), row(p, archived)]);
      expect(out.deliveryIds).toHaveLength(1);
      expect((await db.orm.public.JobMatch.all()).map((m) => m.jobId)).toEqual([
        kept.id,
      ]);
    });

    it('a merge that commits while the matcher waits leaves no matches', async () => {
      const p = await watched();
      const j = await freshJob();
      const target = await freshJob();
      let markHeld!: (pid: number) => void;
      const held = new Promise<number>((resolve) => (markHeld = resolve));
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));

      const merge = db.transaction(async (tx) => {
        await tx.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
          status: 'merged',
          mergedIntoId: target.id,
        });
        const [backend] = await tx.query(
          tx.raw.sql`SELECT pg_backend_pid() AS pid`
            .returnsRow({ pid: 'pg/int4@1' })
            .build(),
        );
        markHeld(backend!.pid as number);
        await released;
        await deleteJobMatches(tx, [j.id]);
      });
      const mergePid = await held;
      const saving = save([row(p, j)]);
      try {
        // The matcher really waits for the merge: without its lock this times out.
        await waitsFor(mergePid);
      } finally {
        release();
        await merge;
      }

      expect(await saving).toEqual({ deliveryIds: [], emailIds: [] });
      expect(await repo.matchesForJob(j.id)).toEqual([]);
      expect(await db.orm.public.WebhookDelivery.all()).toEqual([]);
    });

    it('a try that lost a deadlock leaves no ids behind', async () => {
      const p = await watched();
      const j = await freshJob();
      let tries = 0;
      const losesOnce = {
        transaction: (fn: Parameters<DatabaseClient['transaction']>[0]) =>
          db.transaction(async (tx) => {
            const out = await fn(tx);
            if (++tries === 1)
              throw Object.assign(new Error('deadlock detected'), {
                sqlState: '40P01',
              });
            return out;
          }),
      };
      const database = { db: losesOnce } as unknown as DatabaseService;
      const { deliveryIds } = await save(
        [row(p, j)],
        new PrismaMatcherRepository(
          database,
          new PrismaRatesRepository({ db } as DatabaseService),
        ),
      );

      expect(tries).toBe(2);
      const stored = await db.orm.public.WebhookDelivery.all();
      expect(deliveryIds).toEqual(stored.map((d) => d.id));
      expect(stored).toHaveLength(1);
    });
  });

  describe('upsertMatches on old inputs', () => {
    /** The job decided `rejected` on its current inputs, and those inputs. */
    async function decidedOnce(j: { id: string; extractionId: string }) {
      const p = await profile();
      await save([row(p, j, { outcome: 'rejected' })]);
      return {
        p,
        read: await readInputs(j.id),
        before: await matchRow(p.id, j.id),
      };
    }

    it('a run that read the job before it changed', async () => {
      const j = await job();
      const { p, read, before } = await decidedOnce(j);
      await sql`UPDATE normalized_jobs SET location = 'Paris, France'`;
      expect(await repo.upsertMatches(j.id, [row(p, j)], read)).toEqual({
        status: 'outdated',
      });
      expect(await matchRow(p.id, j.id)).toEqual(before);
    });

    it('a run that read an older extraction', async () => {
      const j = await job();
      const { p, read, before } = await decidedOnce(j);
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        currentExtractionId: await extraction(j.id),
      });
      expect(await repo.upsertMatches(j.id, [row(p, j)], read)).toEqual({
        status: 'outdated',
      });
      expect(await matchRow(p.id, j.id)).toEqual(before);
    });

    it('a run whose facts were built again since, with no input version raised', async () => {
      const j = await job();
      await facts(j, { factsHash: 'h1' });
      const read = await readInputs(j.id);
      // Another run reads a new city, builds other facts and saves its decision.
      const p = await profile();
      await facts(j, { factsHash: 'h2' });
      await save([row(p, j, { factsHash: 'h2', outcome: 'rejected' })]);
      const before = await matchRow(p.id, j.id);
      expect(await readInputs(j.id)).toEqual({ ...read, factsHash: 'h2' });
      expect(
        await repo.upsertMatches(j.id, [row(p, j, { factsHash: 'h1' })], read),
      ).toEqual({ status: 'outdated' });
      expect(await matchRow(p.id, j.id)).toEqual(before);
    });

    it('a run whose facts are gone', async () => {
      const j = await job();
      const { p, read, before } = await decidedOnce(j);
      await sql`DELETE FROM job_facts`;
      expect(await repo.upsertMatches(j.id, [row(p, j)], read)).toEqual({
        status: 'outdated',
      });
      expect(await matchRow(p.id, j.id)).toEqual(before);
    });

    it('a run whose facts are still the stored ones saves', async () => {
      const j = await job();
      const { p, read } = await decidedOnce(j);
      // Built again with the same result: only the hash counts.
      await facts(j);
      expect(await repo.upsertMatches(j.id, [row(p, j)], read)).toMatchObject({
        status: 'saved',
      });
      expect(await matchRow(p.id, j.id)).toMatchObject({
        outcome: 'qualified',
      });
    });

    it("a role run that read the post's old verdict", async () => {
      const r = await roleJob();
      const { p, read, before } = await decidedOnce(r);
      await db.orm.public.NormalizedJob.where({ id: r.postJobId }).updateAll({
        currentExtractionId: await extraction(r.postJobId),
      });
      expect(await repo.upsertMatches(r.id, [row(p, r)], read)).toEqual({
        status: 'outdated',
      });
      expect(await matchRow(p.id, r.id)).toEqual(before);
    });

    it("a role run that read the post's old authors", async () => {
      const r = await roleJob();
      const { p, read, before } = await decidedOnce(r);
      await db.orm.public.NormalizedJob.where({ id: r.postJobId }).updateAll({
        postSources: { sources: TWO_SOURCES.sources.slice(0, 1) } as never,
      });
      expect(await repo.upsertMatches(r.id, [row(p, r)], read)).toEqual({
        status: 'outdated',
      });
      expect(await matchRow(p.id, r.id)).toEqual(before);
    });

    it("a role run that waits for the post's new verdict to commit", async () => {
      const r = await roleJob();
      const { p, read, before } = await decidedOnce(r);
      const verdict = await extraction(r.postJobId);
      let markHeld!: (pid: number) => void;
      const held = new Promise<number>((resolve) => (markHeld = resolve));
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));

      const change = db.transaction(async (tx) => {
        await tx.orm.public.NormalizedJob.where({ id: r.postJobId }).updateAll({
          currentExtractionId: verdict,
        });
        const [backend] = await tx.query(
          tx.raw.sql`SELECT pg_backend_pid() AS pid`
            .returnsRow({ pid: 'pg/int4@1' })
            .build(),
        );
        markHeld(backend!.pid as number);
        await released;
      });
      const pid = await held;
      const saving = repo.upsertMatches(r.id, [row(p, r)], read);
      try {
        // Without the lock on the post the save does not wait, and this times out.
        await waitsFor(pid);
      } finally {
        release();
        await change;
      }
      expect(await saving).toEqual({ status: 'outdated' });
      expect(await matchRow(p.id, r.id)).toEqual(before);
    });

    it('new like counts on the post do not refuse the save', async () => {
      const r = await roleJob();
      const { p, read } = await decidedOnce(r);
      await db.orm.public.NormalizedJob.where({ id: r.postJobId }).updateAll({
        // The same authors in another order too: only which keys they are counts.
        postSources: {
          sources: TWO_SOURCES.sources
            .map((s) => ({ ...s, engagement: { likes: 12 } }))
            .reverse(),
        } as never,
      });
      expect(await repo.upsertMatches(r.id, [row(p, r)], read)).toMatchObject({
        status: 'saved',
      });
      expect(await matchRow(p.id, r.id)).toMatchObject({
        outcome: 'qualified',
      });
    });

    it.each([
      ['a run on an older profile version', 'profileVersion'],
      ['a run on an older eligibility version', 'eligibilityVersion'],
    ] as const)('%s', async (_name, version) => {
      const p = await profile();
      const other = await profile();
      const j = await job();
      const newer = row(p, j, { outcome: 'rejected' });
      newer[version]! += 1;
      await save([newer]);
      const before = await matchRow(p.id, j.id);
      // The other profile's row is fine, but the run is refused before any write.
      expect(
        await repo.upsertMatches(
          j.id,
          [row(other, j), row(p, j)],
          await readInputs(j.id),
        ),
      ).toEqual({ status: 'outdated' });
      expect(await matchRow(p.id, j.id)).toEqual(before);
      expect(await matchRow(other.id, j.id)).toBeNull();
    });

    it('the older of two overlapping saves loses', async () => {
      const p = await profile();
      const j = await job();
      let markHeld!: (pid: number) => void;
      const held = new Promise<number>((resolve) => (markHeld = resolve));
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      // Writes its rows, then keeps the transaction open.
      const holdsOpen = {
        transaction: (fn: Parameters<DatabaseClient['transaction']>[0]) =>
          db.transaction(async (tx) => {
            const out = await fn(tx);
            const [backend] = await tx.query(
              tx.raw.sql`SELECT pg_backend_pid() AS pid`
                .returnsRow({ pid: 'pg/int4@1' })
                .build(),
            );
            markHeld(backend!.pid as number);
            await released;
            return out;
          }),
      };
      const newer = save(
        [row({ ...p, matchVersion: p.matchVersion + 1 }, j)],
        new PrismaMatcherRepository(
          { db: holdsOpen } as unknown as DatabaseService,
          new PrismaRatesRepository({ db } as DatabaseService),
        ),
      );
      const pid = await held;
      const older = repo.upsertMatches(
        j.id,
        [row(p, j, { outcome: 'rejected' })],
        await readInputs(j.id),
      );
      try {
        await waitsFor(pid);
      } finally {
        release();
        await newer;
      }
      expect(await older).toEqual({ status: 'outdated' });
      expect(await matchRow(p.id, j.id)).toMatchObject({
        outcome: 'qualified',
        profileVersion: p.matchVersion + 1,
      });
    });
  });

  describe('upsertMatches and location dismissals', () => {
    /**
     * A profile with a webhook on, a Kenya-only job its user dismissed for `reason`, then a
     * Canada copy folded in (a second source).
     */
    async function dismissedThenFolded(reason: string) {
      const p = await profile();
      await db.execute(
        db.raw
          .sql`INSERT INTO webhooks (id, "userId", url, enabled, "enabledSince")
            VALUES (${randomUUID()}::uuid, ${p.userId}::uuid, 'https://hook.example.com/x', true, now() - interval '1 day')`
          .affectedCount()
          .build(),
      );
      const j = await job();
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      });
      const [kenya] = await db.orm.public.NormalizedJobSource.where({
        jobId: j.id,
      }).all();
      await db.orm.public.JobDecision.create({
        userId: p.userId,
        jobId: j.id,
        status: 'dismissed',
        reason,
      } as never);
      await source(j.id, Channel.LINKEDIN_JOB_BOARD);
      const canada = (
        await db.orm.public.NormalizedJobSource.where({ jobId: j.id }).all()
      ).find((s) => s.rawItemId !== kenya!.rawItemId)!;
      // Canada is a fold copy: its own key names a job the role fold merged into this one.
      const version = await db.orm.public.NormalizedVersion.where({
        id: canada.normalizedVersionId,
      }).first();
      await db.orm.public.NormalizedJob.create({
        jobKey: version!.jobKey,
        kind: 'job',
        status: 'merged',
        mergedIntoId: j.id,
        mergeReason: 'fold',
        postingUrl: `https://example.com/${randomUUID()}`,
        closed: false,
        fieldSources: {},
        firstSeenAt: t0,
        lastSeenAt: t0,
        normalizerVersion: 1,
      } as never);
      return { p, j, kenya: kenya!.rawItemId, canada: canada.rawItemId };
    }
    const decisionsOn = (jobId: string) =>
      db.orm.public.JobDecision.where({ jobId }).all();
    const fitting = (fitSources: string[]) => ({
      fitSources,
      placePostedAt: null,
      placeFirstSeenAt: new Date(),
    });

    it('qualifying through the unseen Canada place drops the dismissal and notifies', async () => {
      const { p, j, canada } = await dismissedThenFolded('location');
      const { deliveryIds } = await save([row(p, j, fitting([canada]))]);
      expect(await decisionsOn(j.id)).toEqual([]);
      expect(deliveryIds).toHaveLength(1);
    });

    it('every place fitting (no fitSources) counts the unseen Canada place too', async () => {
      const { p, j } = await dismissedThenFolded('location');
      await save([row(p, j)]);
      expect(await decisionsOn(j.id)).toEqual([]);
    });

    it('a source joined by a key merge (not a fold copy) keeps it', async () => {
      const { p, j, canada } = await dismissedThenFolded('location');
      await db.execute(
        db.raw.sql`UPDATE normalized_jobs SET "mergeReason" = NULL
            WHERE "mergedIntoId" = ${j.id}::uuid`
          .affectedCount()
          .build(),
      );
      await save([row(p, j, fitting([canada]))]);
      expect(await decisionsOn(j.id)).toHaveLength(1);
    });

    it('a dismissal for another reason stays', async () => {
      const { p, j, canada } = await dismissedThenFolded('salary');
      await save([row(p, j, fitting([canada]))]);
      expect(await decisionsOn(j.id)).toHaveLength(1);
    });

    it('qualifying only through the Kenya place the user saw keeps it', async () => {
      const { p, j, kenya } = await dismissedThenFolded('location');
      await save([row(p, j, fitting([kenya]))]);
      expect(await decisionsOn(j.id)).toHaveLength(1);
    });

    it('a review keeps it', async () => {
      const { p, j, canada } = await dismissedThenFolded('location');
      await save([
        row(p, j, {
          ...fitting([canada]),
          outcome: 'review',
          review: { rule: 'location', field: 'places' },
        }),
      ]);
      expect(await decisionsOn(j.id)).toHaveLength(1);
    });
  });

  describe('upsertMatches and email rows', () => {
    // email_runtime is one row: switched on once (firstOnAt) but off now, so a new row is held
    // (sending_off) and nothing in this file could send.
    beforeEach(async () => {
      await sql`TRUNCATE email_sends, gmail_connections CASCADE`;
      await sql`UPDATE email_runtime SET "sendingOn" = false, "firstOnAt" = now() - interval '30 days' WHERE id = 1`;
    });
    afterAll(async () => {
      await sql`TRUNCATE email_sends, gmail_connections CASCADE`;
      await sql`UPDATE email_runtime SET "sendingOn" = false, "firstOnAt" = NULL WHERE id = 1`;
    });

    async function connect(userId: string) {
      await db.execute(
        db.raw.sql`INSERT INTO gmail_connections
              ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", "expiresAt",
               status, "sendingSince", "createdAt", "updatedAt")
            VALUES (${userId}::uuid, 'me@gmail.test', 'not-a-token', '{}', now() - interval '30 days',
              now() + interval '6 days', 'connected', now() - interval '30 days', now(), now())`
          .affectedCount()
          .build(),
      );
    }
    const emailRows = () => db.orm.public.EmailSend.where({}).all();

    const check = {
      outcome: 'pass' as const,
      jobValue: null,
      profileValue: null,
      reason: 'fits',
      unsure: false,
      unsureField: null,
    };
    /**
     * Checks an automatic email accepts (email_send_fit): a location pass at tier 1 or 2, and
     * a stack pass with every main technology covered.
     */
    const SEND_FIT: Partial<StoredMatch> = {
      locationTier: 1,
      checks: [
        { ...check, rule: 'location', detail: { tier: 1 } },
        {
          ...check,
          rule: 'stack',
          detail: {
            mains: [{ anyOf: ['python'], covered: true }],
            requiredCovered: 1,
          },
        },
      ] as unknown as StoredMatch['checks'],
    };

    it('a qualified post role match gets its email row, and returns its id', async () => {
      const p = await profile({ postSearch: true });
      await connect(p.userId);
      const r = await roleJob({ contactEmail: 'jobs@acme.test' });
      // First seen after the posts switch went on, or the switch gate holds it back.
      await db.orm.public.NormalizedJob.where({ id: r.id }).updateAll({
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      });
      const { emailIds } = await save([row(p, r, SEND_FIT)]);
      const rows = await emailRows();
      expect(rows).toHaveLength(1);
      expect(emailIds).toEqual([rows[0]!.id]);
      expect(rows[0]).toMatchObject({
        userId: p.userId,
        jobId: r.id,
        status: 'pending',
        source: 'auto',
      });
      // The same decision again creates no second row.
      expect((await save([row(p, r, SEND_FIT)])).emailIds).toEqual([]);
      expect(await emailRows()).toHaveLength(1);
    });

    /**
     * An enabled webhook for the user, and two roles first seen after it (and after any
     * on-time): one with a contact email (Email pending: its email row, no delivery until the
     * send settles) and one without (its match delivery goes at the decision).
     */
    async function watchedRoles(userId: string) {
      await db.execute(
        db.raw
          .sql`INSERT INTO webhooks (id, "userId", url, enabled, "enabledSince")
            VALUES (${randomUUID()}::uuid, ${userId}::uuid, 'https://hook.example.com/x', true, now() - interval '1 day')`
          .affectedCount()
          .build(),
      );
      const emailed = await roleJob({ contactEmail: 'jobs@acme.test' });
      const plain = await roleJob();
      for (const r of [emailed, plain])
        await db.orm.public.NormalizedJob.where({ id: r.id }).updateAll({
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        });
      return { emailed, plain };
    }
    const roleDeliveries = () => db.orm.public.WebhookDelivery.where({}).all();

    it('qualified post role rows for a posts-off profile create no email or webhook row', async () => {
      const p = await profile();
      await connect(p.userId);
      const { emailed, plain } = await watchedRoles(p.userId);
      await save([row(p, emailed, SEND_FIT), row(p, plain, SEND_FIT)]);
      expect(await repo.matchesForJob(emailed.id)).toHaveLength(1);
      expect(await repo.matchesForJob(plain.id)).toHaveLength(1);
      expect(await emailRows()).toHaveLength(0);
      expect(await roleDeliveries()).toHaveLength(0);
    });

    it('the same roles for a posts-on profile create the email row and the webhook delivery', async () => {
      const p = await profile({ postSearch: true });
      await connect(p.userId);
      const { emailed, plain } = await watchedRoles(p.userId);
      await save([row(p, emailed, SEND_FIT), row(p, plain, SEND_FIT)]);
      expect((await emailRows()).map((e) => e.jobId)).toEqual([emailed.id]);
      expect((await roleDeliveries()).map((d) => d.jobId)).toEqual([plain.id]);
    });

    it('no email row for a listing, a rejected role, or a role with no contact email', async () => {
      const p = await profile({ postSearch: true });
      await connect(p.userId);
      const listing = await job();
      const rejected = await roleJob({ contactEmail: 'jobs@acme.test' });
      const noEmail = await roleJob();
      const out = await save([
        row(p, listing, SEND_FIT),
        row(p, rejected, { ...SEND_FIT, outcome: 'rejected' }),
        row(p, noEmail, SEND_FIT),
      ]);
      expect(out.emailIds).toEqual([]);
      expect(await emailRows()).toHaveLength(0);
    });
  });

  describe('deleteInactive', () => {
    it('removes the rows of a job that is no longer active', async () => {
      const p = await profile();
      const j = await job();
      const keep = await job();
      await save([row(p, j), row(p, keep)]);
      expect(await repo.deleteInactive()).toBe(0);
      await db.orm.public.NormalizedJob.where({ id: j.id }).updateAll({
        status: 'merged',
        mergedIntoId: keep.id,
      });
      expect(await repo.deleteInactive()).toBe(1);
      expect(await repo.matchesForJob(j.id)).toEqual([]);
      expect(await repo.matchesForJob(keep.id)).toHaveLength(1);
    });
  });

  describe('post role jobs', () => {
    it('a processed post_role job is matchable; an archived one is not', async () => {
      const role = await roleJob();
      expect(await repo.listMatchableJobs()).toContain(role.id);
      expect(await repo.loadCandidate(role.id)).not.toBeNull();
      const archived = await roleJob({ processingStatus: 'archived' });
      expect(await repo.loadCandidate(archived.id)).toBeNull();
      expect(await repo.listMatchableJobs()).not.toContain(archived.id);
      // The post job itself is never matched: its roles are.
      expect(await repo.loadCandidate(role.postJobId)).toBeNull();
      expect(await repo.listMatchableJobs()).not.toContain(role.postJobId);
    });

    it("loadCandidate reads the parent's verdict confidence, every author, and the role's postedAt", async () => {
      const postedAt = new Date('2026-11-20T10:00:00.000Z');
      const role = await roleJob({ postedAt, verdictConfidence: 'unsure' });
      expect(await repo.loadCandidate(role.id)).toEqual({
        extractionId: role.extractionId,
        inputVersion: 0,
        kind: 'post_role',
        post: {
          postId: role.postJobId,
          extractionId: (await readInputs(role.id)).post!.extractionId,
          verdictConfidence: 'unsure',
          authors: [
            { key: 'profile:jane-doe', name: 'Jane Doe' },
            { key: 'profile:sam-lee', name: 'Sam Lee' },
            { key: 'company:acme', name: 'Acme' },
          ],
          postedAt,
        },
        places: null,
      });
    });

    it('a null verdict confidence counts as unsure, and a role may have no date', async () => {
      const role = await roleJob({ verdictConfidence: null, postedAt: null });
      expect((await repo.loadCandidate(role.id))?.post).toMatchObject({
        verdictConfidence: 'unsure',
        postedAt: null,
      });
    });

    it('a listing candidate has kind job and no post', async () => {
      const j = await job();
      expect(await repo.loadCandidate(j.id)).toMatchObject({
        kind: 'job',
        post: null,
      });
    });

    it('the sweep backfills role rows for a posts-off profile', async () => {
      const on = await profile({ postSearch: true });
      const off = await profile();
      const role = await roleJob();
      await facts(role);
      expect(await repo.listStaleJobs(10)).toEqual([role.id]);
      const stale = {
        jobId: role.id,
        factsHash: 'h1',
        extractionId: role.extractionId,
      };
      expect(
        (await repo.listPublishedProfiles({ onlyStaleFor: stale }))
          .map((p) => p.id)
          .sort(),
      ).toEqual([on.id, off.id].sort());
      await save([row(on, role)]);
      expect(await repo.listStaleJobs(10)).toEqual([role.id]);
      await save([row(off, role)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('a listing is still decided for a profile with post search off', async () => {
      const off = await profile();
      const j = await job();
      await facts(j);
      expect(await repo.listStaleJobs(10)).toEqual([j.id]);
      await save([row(off, j)]);
      expect(await repo.listStaleJobs(10)).toEqual([]);
    });

    it('the sweep keeps a role row when post search is turned off', async () => {
      const on = await profile({ postSearch: true });
      const off = await profile({ postSearch: true });
      const kept = await roleJob();
      const archived = await roleJob();
      const listing = await job();
      await save([
        row(on, kept),
        row(off, kept),
        row(on, archived),
        row(off, listing),
      ]);
      expect(await repo.deleteInactive()).toBe(0);
      await db.orm.public.NormalizedJob.where({ id: archived.id }).updateAll({
        processingStatus: 'archived',
      });
      await db.execute(
        db.raw
          .sql`UPDATE profiles SET "postSearch" = false WHERE id = ${off.id}::uuid`
          .affectedCount()
          .build(),
      );
      expect(await repo.deleteInactive()).toBe(1);
      expect(
        (await repo.matchesForJob(kept.id)).map((m) => m.profileId).sort(),
      ).toEqual([on.id, off.id].sort());
      expect(await repo.matchesForJob(archived.id)).toEqual([]);
      expect(await repo.matchesForJob(listing.id)).toHaveLength(1);
    });

    it("listPublishedProfiles loads each user's blocked authors", async () => {
      const a = await profile({ postSearch: true });
      const b = await profile();
      await block(a.userId, 'profile:jane-doe', 'Jane Doe');
      // Keys compare lowercased: Prepare writes them lowercased.
      await block(a.userId, 'company:ACME');
      const byId = new Map(
        (await repo.listPublishedProfiles()).map((p) => [p.id, p]),
      );
      expect(byId.get(a.id)?.blockedAuthors.sort()).toEqual([
        'company:acme',
        'profile:jane-doe',
      ]);
      expect(byId.get(b.id)?.blockedAuthors).toEqual([]);
    });
  });
});
