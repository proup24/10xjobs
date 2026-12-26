import { randomUUID } from 'node:crypto';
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
import { PrismaVocabRepository } from 'src/modules/processor/repositories/vocab.repository';
import { EXTRACTION_SCHEMA_VERSION } from 'src/modules/processor/schema';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { QuerySearchService, switchFlags } from 'src/modules/queries';
import { PrismaQuerySearchRepository } from 'src/modules/queries/repositories/queries.repository';
import { PrismaProfilesRepository } from 'src/modules/users/repositories/profiles.repository';
import { ProfileSearchSync } from 'src/modules/users/services/profile-search-sync';
import { createMatcher } from '../check/run-check';
import { MATCHER_VERSION } from '../config/matcher.config';
import type { MatcherService } from '../services/matcher.service';
import {
  type ClaimedRequest,
  PrismaMatchRequestsRepository,
} from './match-requests.repository';

/**
 * Every reason a job is decided again, from the change to the stored decision, with the
 * sweep off: only the lines the change wrote are run.
 *
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-11-01T08:00:00Z');

type Place =
  | { kind: 'country' | 'region'; code: string }
  | { kind: 'city'; id: string };

interface Decision {
  outcome: string;
  /** The rules that failed. */
  failed: string[];
  location: string;
  profileVersion: number;
  matcherVersion: number;
  /** Decided on everything as it is now. */
  current: boolean;
}

describe.skipIf(!url)('from a change to its new decision', () => {
  let db: DatabaseClient;
  let requests: PrismaMatchRequestsRepository;
  let profiles: PrismaProfilesRepository;
  let vocab: PrismaVocabRepository;
  let searches: ProfileSearchSync;
  /** One per test, kept like the worker's: what it cached before a change must not count after. */
  let service: MatcherService;
  let webhooks: {
    enqueue: ReturnType<typeof vi.fn<(id: string) => Promise<void>>>;
  };
  let emails: typeof webhooks;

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
    rows<Record<string, unknown>>(
      `SELECT * FROM match_requests ORDER BY kind, target`,
    );
  const noLines = () => run([`DELETE FROM match_requests`]);

  /** A published profile that fits `job()` and `role()`. */
  async function profile(
    over: Record<string, unknown> = {},
  ): Promise<{ id: string; userId: string }> {
    const userId = randomUUID();
    await run([
      `INSERT INTO auth.users (id, aud, role, email) VALUES ('${userId}', 'authenticated', 'authenticated', '${userId}@example.com')`,
      `INSERT INTO users (id, "createdAt", "updatedAt") VALUES ('${userId}', now(), now()) ON CONFLICT (id) DO NOTHING`,
      `UPDATE users SET "residenceCountry" = 'FR' WHERE id = '${userId}'`,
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
      ...over,
    } as never);
    await db.orm.public.ProfileSkill.create({
      userId,
      profileId: row.id,
      technology: 'nodejs',
      isMain: true,
    } as never);
    return { id: row.id, userId };
  }
  const onsiteIn = (...onsite: Place[]) => ({
    locations: { remote: [], hybrid: [], onsite },
  });

  /** A backend listing or role: `opening` is laid over its only opening. */
  function document(opening: Record<string, unknown> = {}) {
    const base = fixtureDocument();
    return {
      ...base,
      position: {
        ...base.position,
        value: { roleKind: 'backend_engineer', title: 'Backend Engineer' },
      },
      openings: base.openings.map((o) => ({ ...o, ...opening })),
    };
  }
  /** On site; only the listing says where. */
  const onsite = {
    arrangements: ['onsite'],
    places: [],
    scope: { kind: 'unstated', places: [], quote: '' },
    timezones: [],
  };

  const extraction = async (jobId: string, over: Record<string, unknown>) =>
    (
      await db.orm.public.JobExtraction.create({
        jobId,
        inputHash: randomUUID(),
        schemaVersion: EXTRACTION_SCHEMA_VERSION,
        promptHash: 'p',
        decisionModel: 'd',
        extractionModel: 'e',
        data: document() as never,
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

  const plainJob = async (over: Record<string, unknown>) =>
    (
      await db.orm.public.NormalizedJob.create({
        jobKey: randomUUID(),
        kind: 'job',
        status: 'active',
        mergedIntoId: null,
        title: 'Backend Engineer',
        companyName: 'Acme',
        location: null,
        descriptionText: 'We build things.',
        postingUrl: `https://example.com/${randomUUID()}`,
        closed: false,
        fieldSources: {},
        firstSeenAt: t0,
        lastSeenAt: new Date(),
        processingStatus: 'processed',
        processingRequestedAt: t0,
        normalizerVersion: 1,
        ...over,
      } as never)
    ).id;

  /** A processed active LinkedIn listing with a current extraction. */
  async function job(
    over: Record<string, unknown> = {},
    opening: Record<string, unknown> = {},
  ): Promise<string> {
    const jobId = await plainJob(over);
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
    await db.orm.public.NormalizedJob.where({ id: jobId }).updateAll({
      currentExtractionId: await extraction(jobId, { data: document(opening) }),
    });
    return jobId;
  }

  const postExtraction = (
    postId: string,
    verdictConfidence: string,
    email?: string,
  ) =>
    extraction(postId, {
      schemaVersion: 1,
      data: {
        roles: [{ roleKey: 'r1', ...(email ? { howToApply: { email } } : {}) }],
      },
      docType: 'post',
      verdict: 'hiring',
      verdictReason: 'hiring',
      verdictConfidence,
    });
  const by = (...keys: string[]) => ({
    sources: keys.map((key) => ({
      author: { key, name: key },
      original: null,
    })),
  });

  /** A role of a hiring post by Jane, first seen now, open to anyone anywhere. */
  async function role(
    opts: { verdict?: string; email?: string } = {},
  ): Promise<{ id: string; postId: string }> {
    const postId = await plainJob({
      kind: 'post',
      postSources: by('profile:jane'),
    });
    await db.orm.public.NormalizedJob.where({ id: postId }).updateAll({
      currentExtractionId: await postExtraction(
        postId,
        opts.verdict ?? 'sure',
        opts.email,
      ),
    });
    const id = await plainJob({
      kind: 'post_role',
      parentJobId: postId,
      roleKey: 'r1',
      firstSeenAt: new Date(),
      postedAt: new Date(Date.now() - 86_400_000),
      currentExtractionId: await extraction(postId, {
        data: document({
          scope: { kind: 'anywhere', places: [], quote: 'Remote' },
        }),
      }),
    });
    return { id, postId };
  }

  const deps = () => ({ requests, service, searches, webhooks, emails });
  const target = (line: ClaimedRequest) => line.jobId ?? line.profileId;

  /** Runs lines until none is ready, as the poller does. Returns what was run, in order. */
  async function drain(): Promise<string[]> {
    const ran: string[] = [];
    for (;;) {
      const line = await requests.claim();
      if (!line) return ran;
      expect(await runRequest(line, deps())).toBe('done');
      ran.push(`${line.kind} ${target(line) ?? 'all'}`);
    }
  }

  /** Runs what a change asked for, then checks that nothing is left, not even a failed line. */
  async function settle(): Promise<string[]> {
    const ran = await drain();
    expect(await lines()).toEqual([]);
    return ran;
  }

  const claimed = async (): Promise<ClaimedRequest> => {
    const line = await requests.claim();
    if (!line) throw new Error('no line was ready');
    return line;
  };
  /** A worker died: the lease of every line it held has run out. */
  const leasesRunOut = () =>
    run([
      `UPDATE match_requests SET "claimedUntil" = now() - interval '1 second' WHERE "claimedUntil" IS NOT NULL`,
    ]);

  /** The job's stored decision for the profile. */
  async function decision(
    jobId: string,
    p: { id: string },
  ): Promise<Decision | undefined> {
    const [row] = await rows<Decision>(
      `SELECT m.outcome, m."profileVersion", m."matcherVersion",
          ARRAY(SELECT c->>'rule' FROM jsonb_array_elements(m.checks) c
            WHERE c->>'outcome' = 'fail') AS failed,
          (SELECT c->>'outcome' FROM jsonb_array_elements(m.checks) c
            WHERE c->>'rule' = 'location') AS location,
          m."profileVersion" = p."matchVersion"
            AND m."eligibilityVersion" = u."eligibilityVersion"
            AND m."matcherVersion" = ${MATCHER_VERSION}
            AND m."factsHash" = f."factsHash" AND m."extractionId" = j."currentExtractionId"
            AND f."extractionId" = j."currentExtractionId" AND f."factsVersion" = ${FACTS_VERSION}
            AND f."inputVersion" = j."factsInputVersion" AS current
        FROM job_matches m JOIN profiles p ON p.id = m."profileId" JOIN users u ON u.id = m."userId"
        JOIN normalized_jobs j ON j.id = m."jobId" JOIN job_facts f ON f."jobId" = j.id
        WHERE m."jobId" = '${jobId}' AND m."profileId" = '${p.id}'`,
    );
    return row;
  }
  const qualified = { outcome: 'qualified', failed: [], current: true };
  const rejectedBy = (rule: string) => ({
    outcome: 'rejected',
    failed: [rule],
    current: true,
  });

  /** The profile's version, that of its searches, and how many searches it has. */
  const searchesOf = async (p: { id: string }) =>
    (
      await rows<{ matches: number; searches: number | null; count: number }>(
        `SELECT "matchVersion" AS matches, "searchesVersion" AS searches,
            (SELECT count(*)::int FROM profile_query_search_builders b
              WHERE b."profileId" = p.id) AS count
          FROM profiles p WHERE id = '${p.id}'`,
      )
    )[0];
  async function expectCurrentSearches(p: { id: string }) {
    const found = await searchesOf(p);
    expect(found.searches).toBe(found.matches);
    expect(found.count).toBeGreaterThan(0);
  }

  const city = async (name: string) =>
    (
      await db.orm.public.City.create({
        name,
        nameKey: name.toLowerCase(),
        countryCode: 'DE',
        geonamesId: null,
        aliases: [],
        status: 'approved',
        occurrences: 1,
        firstSeenAt: t0,
        approvedAt: t0,
      })
    ).id;

  const wiped = `TRUNCATE match_rules, match_requests, email_sends, gmail_connections, blocked_authors, work_authorizations, webhook_deliveries, webhooks, job_matches, job_fact_conflicts, job_facts, profile_query_search_builders, query_search_builder, profile_skills, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_versions, raw_items, collection_batches, search_segment_runs, cities, exchange_rates CASCADE`;

  beforeAll(async () => {
    const at = new URL(url!);
    if (at.hostname !== '127.0.0.1' || at.pathname !== '/processor_test')
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient({
      url: url!,
      connectionTimeoutMs: 3000,
      idleTimeoutMs: 1000,
      slowQueryMs: 60000,
      logQueries: false,
    });
    await run([
      `TRUNCATE processing_attempts, job_extractions, cities, region_countries, tech_tags, regions, countries, role_kinds, seniorities, arrangements, contract_types, engagements, junk_flags CASCADE`,
    ]);
    await db.transaction((tx) =>
      processorListsSeed.run(tx, {} as SeedEnvironmentVariables),
    );
    await run([
      `INSERT INTO iso_languages (code, label) VALUES ('en', 'English') ON CONFLICT (code) DO NOTHING`,
    ]);
    const database = { db } as DatabaseService;
    requests = new PrismaMatchRequestsRepository(database);
    profiles = new PrismaProfilesRepository(database);
    vocab = new PrismaVocabRepository(database);
    searches = new ProfileSearchSync(
      profiles,
      new QuerySearchService(new PrismaQuerySearchRepository(database)),
    );
  }, 120_000);
  beforeEach(async () => {
    await run([
      wiped,
      // Without a rate the matcher keeps no context, and a stale one could not show.
      `INSERT INTO exchange_rates (currency, "perUsd", "fetchedAt") VALUES ('USD', 1, now())`,
    ]);
    service = createMatcher({ db } as DatabaseService, () => new Date());
    webhooks = { enqueue: vi.fn(async () => undefined) };
    emails = { enqueue: vi.fn(async () => undefined) };
  });
  // The other specs start from no rates, an empty `match_rules` and from sending never switched on.
  afterAll(async () => {
    if (!db) return;
    await run([
      wiped,
      `UPDATE email_runtime SET "sendingOn" = false, "firstOnAt" = NULL WHERE id = 1`,
    ]);
    await db.close();
  });

  describe('a job', () => {
    it('processed', async () => {
      const p = await profile();
      const jobId = await job({ processingStatus: 'processing' });
      await settle();
      expect(await decision(jobId, p)).toBeUndefined();

      await run([
        `UPDATE normalized_jobs SET "processingStatus" = 'processed' WHERE id = '${jobId}'`,
      ]);

      expect(await settle()).toEqual([`job ${jobId}`]);
      expect(await decision(jobId, p)).toMatchObject(qualified);
    });

    it('whose location changed', async () => {
      const p = await profile(onsiteIn({ kind: 'country', code: 'DE' }));
      const jobId = await job(
        { countryCode: 'DE', location: 'Germany' },
        onsite,
      );
      await settle();
      expect(await decision(jobId, p)).toMatchObject(qualified);

      await run([
        `UPDATE normalized_jobs SET "countryCode" = 'FR', location = 'France' WHERE id = '${jobId}'`,
      ]);

      expect(await settle()).toEqual([`job ${jobId}`]);
      expect(await decision(jobId, p)).toMatchObject(rejectedBy('location'));
    });

    it('back after 8 days', async () => {
      const p = await profile();
      const jobId = await job();
      await settle();
      const before = await decision(jobId, p);
      expect(before).toMatchObject(qualified);
      await run([
        `UPDATE normalized_jobs SET "lastSeenAt" = now() - interval '8 days' WHERE id = '${jobId}'`,
        `UPDATE profiles SET position = 'frontend_engineer' WHERE id = '${p.id}'`,
      ]);
      // While away it is left as it was.
      expect(await settle()).not.toContain(`job ${jobId}`);
      expect(await decision(jobId, p)).toEqual({ ...before, current: false });

      await run([
        `UPDATE normalized_jobs SET "lastSeenAt" = now() WHERE id = '${jobId}'`,
      ]);

      expect(await settle()).toEqual([`job ${jobId}`]);
      expect(await decision(jobId, p)).toMatchObject(rejectedBy('position'));
    });
  });

  describe('a post', () => {
    it('with a new verdict', async () => {
      const p = await profile();
      const { id, postId } = await role({ verdict: 'unsure' });
      await settle();
      expect(await decision(id, p)).toMatchObject({
        outcome: 'review',
        current: true,
      });

      const sure = await postExtraction(postId, 'sure');
      await run([
        `UPDATE normalized_jobs SET "currentExtractionId" = '${sure}' WHERE id = '${postId}'`,
      ]);

      expect(await settle()).toEqual([`job ${id}`]);
      expect(await decision(id, p)).toMatchObject(qualified);
    });

    it('with a new author, who is blocked', async () => {
      const p = await profile();
      await run([
        `INSERT INTO blocked_authors (id, "userId", "authorKey") VALUES (gen_random_uuid(), '${p.userId}', 'profile:sam')`,
      ]);
      const { id, postId } = await role();
      await settle();
      expect(await decision(id, p)).toMatchObject(qualified);

      await run([
        `UPDATE normalized_jobs SET "postSources" = '${JSON.stringify(by('profile:jane', 'profile:sam'))}' WHERE id = '${postId}'`,
      ]);

      expect(await settle()).toEqual([`job ${id}`]);
      expect(await decision(id, p)).toMatchObject(rejectedBy('blockedAuthor'));
    });
  });

  describe('a profile', () => {
    it('edited: its jobs and its searches', async () => {
      const p = await profile();
      const jobId = await job();
      await settle();
      expect(await decision(jobId, p)).toMatchObject(qualified);
      await expectCurrentSearches(p);
      const before = await searchesOf(p);

      await run([
        `UPDATE profiles SET position = 'frontend_engineer' WHERE id = '${p.id}'`,
      ]);
      const behind = await searchesOf(p);
      expect(behind.matches).toBeGreaterThan(before.matches);
      expect(behind.searches).toBe(before.matches);

      expect((await settle()).sort()).toEqual(
        [`profile ${p.id}`, `searches ${p.id}`, `job ${jobId}`].sort(),
      );
      expect(await decision(jobId, p)).toMatchObject(rejectedBy('position'));
      await expectCurrentSearches(p);
    });

    it.each([
      ['with its searches attached at the publish', true],
      ['with a switch changed meanwhile, so they are not', false],
    ])('published, %s', async (_, attached) => {
      const p = await profile({ state: 'draft', publishedAt: null });
      const jobId = await job();
      await settle();
      expect(await decision(jobId, p)).toBeUndefined();

      // As `ProfilesService.publish` ends.
      const draft = (await profiles.findById(p.userId, p.id))!;
      const flags = switchFlags(draft);
      const published = await profiles.publish(
        p.userId,
        p.id,
        new Date(),
        draft.matchVersion,
        attached ? flags : { ...flags, postSearch: !flags.postSearch },
      );
      expect(published?.searchesVersion).toBe(
        attached ? draft.matchVersion : null,
      );

      expect((await settle()).sort()).toEqual(
        [`profile ${p.id}`, `searches ${p.id}`, `job ${jobId}`].sort(),
      );
      expect(await decision(jobId, p)).toMatchObject(qualified);
      const found = await searchesOf(p);
      expect(found.searches).toBe(found.matches);
      // `publish` alone attaches none here, so any there is comes from the line.
      expect(found.count > 0).toBe(!attached);
    });
  });

  describe('a user', () => {
    it('who moved', async () => {
      const p = await profile({ remoteAlsoOk: [] });
      await run([
        `UPDATE users SET "residenceCountry" = 'US' WHERE id = '${p.userId}'`,
      ]);
      // Remote in EMEA.
      const jobId = await job();
      await settle();
      expect(await decision(jobId, p)).toMatchObject(rejectedBy('location'));

      await run([
        `UPDATE users SET "residenceCountry" = 'FR' WHERE id = '${p.userId}'`,
      ]);

      await settle();
      expect(await decision(jobId, p)).toMatchObject(qualified);
      await expectCurrentSearches(p);
    });

    it('who blocks an author, then unblocks them', async () => {
      const p = await profile();
      const { id } = await role();
      await settle();
      expect(await decision(id, p)).toMatchObject(qualified);

      await run([
        `INSERT INTO blocked_authors (id, "userId", "authorKey") VALUES (gen_random_uuid(), '${p.userId}', 'profile:jane')`,
      ]);
      expect(await settle()).toEqual([`profile ${p.id}`, `job ${id}`]);
      expect(await decision(id, p)).toMatchObject(rejectedBy('blockedAuthor'));

      await run([`DELETE FROM blocked_authors WHERE "userId" = '${p.userId}'`]);
      expect(await settle()).toEqual([`profile ${p.id}`, `job ${id}`]);
      expect(await decision(id, p)).toMatchObject(qualified);
    });
  });

  describe('the vocabulary', () => {
    it('a new spelling of a city', async () => {
      const munich = await city('Munich');
      const berlin = await city('Berlin');
      const there = await profile(onsiteIn({ kind: 'city', id: munich }));
      const elsewhere = await profile(onsiteIn({ kind: 'city', id: berlin }));
      const jobId = await job(
        { countryCode: 'DE', city: 'München', location: 'München' },
        onsite,
      );
      await settle();
      // An unknown city counts as anywhere in its country.
      for (const p of [there, elsewhere])
        expect(await decision(jobId, p)).toMatchObject(qualified);

      expect(await vocab.aliasCity(munich, 'München')).toEqual({
        changed: true,
        affectedJobs: 1,
      });

      expect(await settle()).toEqual([`job ${jobId}`]);
      expect(await decision(jobId, there)).toMatchObject(qualified);
      expect(await decision(jobId, elsewhere)).toMatchObject(
        rejectedBy('location'),
      );
    });

    it('a new city', async () => {
      const p = await profile(
        onsiteIn({ kind: 'city', id: await city('Berlin') }),
      );
      const jobId = await job(
        { countryCode: 'DE', city: 'Leipzig', location: 'Leipzig' },
        onsite,
      );
      const somewhere = await job(
        { countryCode: 'DE', location: 'Germany' },
        onsite,
      );
      await settle();
      expect(await decision(jobId, p)).toMatchObject(qualified);

      const added = await vocab.upsertCities([
        { name: 'LEIPZIG', countryCode: 'DE' },
      ]);

      expect(await settle()).toEqual([`job ${jobId}`]);
      expect(await decision(jobId, p)).toMatchObject(rejectedBy('location'));

      // A profile may only name an approved city. That it is in Germany is in the context the
      // matcher keeps: with an old one, the job somewhere in Germany would be unknown.
      const id = added.get('LEIPZIG|DE')!;
      expect(await vocab.approveCity(id)).toMatchObject({ changed: true });
      const there = await profile(onsiteIn({ kind: 'city', id }));
      await settle();
      for (const each of [jobId, somewhere])
        expect(await decision(each, there)).toMatchObject({
          ...qualified,
          location: 'pass',
        });
    });
  });

  it('a higher MATCHER_VERSION', async () => {
    const p = await profile();
    const jobId = await job();
    await settle();
    expect(await requests.requestNewRules()).toBe('requested');
    await settle();
    // As the version before left them.
    await run(
      [
        `UPDATE match_rules SET "matcherVersion" = ${MATCHER_VERSION - 1}`,
        `UPDATE job_matches SET "matcherVersion" = ${MATCHER_VERSION - 1}, outcome = 'rejected'`,
      ],
      true,
    );

    expect(await requests.requestNewRules()).toBe('requested');

    expect(await settle()).toEqual(['all all', `job ${jobId}`]);
    expect(await decision(jobId, p)).toMatchObject(qualified);
    expect(await requests.requestNewRules()).toBe('current');
  });

  it('two quick edits end on the newest version', async () => {
    const p = await profile();
    const jobId = await job();
    await settle();
    const edit = (position: string) =>
      run([
        `UPDATE profiles SET position = '${position}' WHERE id = '${p.id}'`,
      ]);

    await edit('frontend_engineer');
    // Both lines of the first edit are taken when the second lands.
    const taken = [await claimed(), await claimed()];
    expect(taken.map((l) => l.kind).sort()).toEqual(['profile', 'searches']);
    await edit('data_engineer');
    for (const line of taken) await runRequest(line, deps());
    // Asked for again, so neither line went.
    expect((await lines()).map((l) => l.kind)).toEqual([
      'job',
      'profile',
      'searches',
    ]);
    await settle();

    const { matches } = await searchesOf(p);
    expect(await decision(jobId, p)).toMatchObject({
      ...rejectedBy('position'),
      profileVersion: matches,
    });
    await expectCurrentSearches(p);
    const [{ wanted }] = await rows<{ wanted: string }>(
      `SELECT c->>'profileValue' AS wanted FROM job_matches m, jsonb_array_elements(m.checks) c
        WHERE c->>'rule' = 'position'`,
    );
    expect(wanted).toBe('data_engineer');
  });

  it('a stop halfway through an expanded profile finishes after the restart', async () => {
    const p = await profile();
    const jobs: string[] = [];
    for (let i = 0; i < 6; i++) jobs.push(await job());
    await settle();
    await run([
      `UPDATE profiles SET position = 'frontend_engineer' WHERE id = '${p.id}'`,
    ]);
    const first = [await claimed(), await claimed()];
    for (const line of first)
      expect(await runRequest(line, deps())).toBe('done');
    expect((await lines()).map((l) => l.kind)).toEqual(Array(6).fill('job'));

    const done: string[] = [];
    for (let i = 0; i < 3; i++) {
      const line = await claimed();
      expect(await runRequest(line, deps())).toBe('done');
      done.push(line.jobId!);
    }
    // The worker dies holding two more; the last was never taken.
    await claimed();
    await claimed();
    await leasesRunOut();
    const left = jobs.filter((id) => !done.includes(id));
    for (const id of left)
      expect(await decision(id, p)).toMatchObject({ current: false });

    expect((await settle()).sort()).toEqual(
      left.map((id) => `job ${id}`).sort(),
    );
    for (const id of jobs)
      expect(await decision(id, p)).toMatchObject(rejectedBy('position'));
  });

  it('a crash between a forced save and the delete creates no second email or webhook', async () => {
    // Sending was switched on once but is off now: the row is created, and nothing sends.
    const p = await profile();
    await run([
      `UPDATE email_runtime SET "sendingOn" = false, "firstOnAt" = now() - interval '30 days' WHERE id = 1`,
      `UPDATE profiles SET "postSearch" = true WHERE id = '${p.id}'`,
      `UPDATE profiles SET "postSearchOnAt" = now() - interval '1 day' WHERE id = '${p.id}'`,
      `INSERT INTO gmail_connections
          ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", "expiresAt",
           status, "sendingSince", "createdAt", "updatedAt")
        VALUES ('${p.userId}', 'me@gmail.test', 'not-a-token', '{}', now() - interval '30 days',
          now() + interval '6 days', 'connected', now() - interval '30 days', now(), now())`,
      `INSERT INTO webhooks (id, "userId", url, enabled, "enabledSince")
        VALUES (gen_random_uuid(), '${p.userId}', 'https://hook.example.com/x', true, now() - interval '1 day')`,
    ]);
    // An email that waits holds its role's webhook back, so each has its own role.
    const mailed = (await role({ email: 'jobs@acme.test' })).id;
    const plain = (await role()).id;
    await noLines();
    await requests.requestJobs([mailed, plain], {
      reason: 'test',
      force: true,
      priority: 0,
    });
    const sent = () =>
      rows<{ id: string; jobId: string }>(
        `SELECT id, "jobId" FROM email_sends`,
      );
    const delivered = () =>
      rows<{ id: string; jobId: string }>(
        `SELECT id, "jobId" FROM webhook_deliveries`,
      );

    // The worker saves both decisions, then dies before it ends the lines.
    for (let i = 0; i < 2; i++) {
      const line = await claimed();
      expect(line.force).toBe(true);
      expect(
        await service.matchJob(line.jobId!, { force: line.force }),
      ).toMatchObject({ status: 'matched', qualified: 1 });
    }
    const [emailsBefore, deliveriesBefore] = [await sent(), await delivered()];
    expect(emailsBefore).toMatchObject([{ jobId: mailed }]);
    expect(deliveriesBefore).toMatchObject([{ jobId: plain }]);
    expect(await lines()).toHaveLength(2);
    const savedAt = async (jobId: string) => {
      const [row] = await rows<{ at: string }>(
        `SELECT "updatedAt" AS at FROM job_matches WHERE "jobId" = '${jobId}'`,
      );
      return Date.parse(row.at);
    };
    const saved = [await savedAt(mailed), await savedAt(plain)];
    await leasesRunOut();

    expect(await settle()).toHaveLength(2);

    // Both were decided and saved again; if not, what follows would prove nothing.
    expect(await savedAt(mailed)).toBeGreaterThan(saved[0]);
    expect(await savedAt(plain)).toBeGreaterThan(saved[1]);
    expect(await sent()).toEqual(emailsBefore);
    expect(await delivered()).toEqual(deliveriesBefore);
    // Left to the sweeps of both queues, which take the stored rows.
    expect(emails.enqueue).not.toHaveBeenCalled();
    expect(webhooks.enqueue).not.toHaveBeenCalled();
  });

  it('an engine without schedules leaves every line alone', async () => {
    const p = await profile();
    const jobId = await job();
    await requests.requestJobs([jobId], {
      reason: 'test',
      force: true,
      priority: 0,
    });
    const before = await lines();
    expect(before.map((l) => l.kind)).toEqual(['job', 'profile', 'searches']);

    const outcome = await processMatchJob(
      { name: 'match-job', data: { jobId } },
      { ...deps(), requests: null } as never,
    );

    expect(outcome).toMatchObject({ status: 'matched', qualified: 1 });
    expect(await decision(jobId, p)).toMatchObject(qualified);
    expect(await lines()).toEqual(before);
  });
});
