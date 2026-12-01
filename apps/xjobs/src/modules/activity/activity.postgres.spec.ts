import { randomUUID } from 'node:crypto';
import { Channel } from 'src/common/enums';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';
import { EXTRACTION_SCHEMA_VERSION } from 'src/modules/processor/schema';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { fixtureHiringPost } from 'src/modules/processor/schema/fixture-post.testing';
import { PrismaActivityRepository } from './activity.repository';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables. The
 * PostgreSQL specs run one file at a time (see `vitest.config.mts`).
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const at = new Date('2026-11-10T12:00:00.000Z');
const H = 24;
const hoursBefore = (hours: number) =>
  new Date(at.getTime() - hours * 3600_000);
const BOARD = Channel.LINKEDIN_JOB_BOARD;
const INDEED = Channel.INDEED;
const POSTS = Channel.LINKEDIN_POSTS;
type Scope = 'board' | 'indeed' | 'posts';
const CHANNEL_OF: Record<Scope, Channel> = {
  board: BOARD,
  indeed: INDEED,
  posts: POSTS,
};
const SWITCH_ON_AT: Record<Scope, SwitchColumn> = {
  board: 'boardSearchOnAt',
  indeed: 'indeedSearchOnAt',
  posts: 'postSearchOnAt',
};
type SwitchColumn = 'boardSearchOnAt' | 'postSearchOnAt' | 'indeedSearchOnAt';

describe.skipIf(!url)('activity in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaActivityRepository;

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
    repo = new PrismaActivityRepository({ db } as unknown as DatabaseService);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await exec(
      db.raw
        .sql`TRUNCATE post_rescues, job_views, match_reviews, webhook_callbacks, webhook_deliveries, webhooks, job_decisions, job_matches, profile_query_search_builders, query_search_builder, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_sightings, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`,
    );
    await exec(
      db.raw
        .sql`UPDATE email_runtime SET "sendingOn" = false, "gatePromptHash" = NULL, "gateSchemaVersion" = NULL, "gateModel" = NULL, "firstOnAt" = NULL WHERE id = 1`,
    );
  });

  /**
   * Switches sending on for the user, as post_email_block needs for Email pending: the kill
   * switch on under the seeded post extraction's key (p, 1, e), a Gmail connection switched on
   * before the role was first seen, and the role posted an hour before the real now (freshness
   * is judged at now(), not at the tick).
   */
  async function switchOn(userId: string, role: Job) {
    await exec(
      db.raw
        .sql`UPDATE email_runtime SET "sendingOn" = true, "gatePromptHash" = 'p', "gateSchemaVersion" = 1, "gateModel" = 'e', "firstOnAt" = now() WHERE id = 1`,
    );
    await exec(
      db.raw
        .sql`INSERT INTO gmail_connections ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", status, "sendingSince", "createdAt", "updatedAt")
          VALUES (${userId}::uuid, 'me@gmail.test', 'not-a-token', '{}', now(), 'connected', ${hoursBefore(21 * 24).toISOString()}::timestamptz, now(), now())`,
    );
    await exec(
      db.raw
        .sql`UPDATE normalized_jobs SET "postedAt" = now() - interval '1 hour' WHERE id = ${role.jobId}::uuid`,
    );
  }

  async function seedResumes(userId: string, at: Date) {
    await exec(
      db.raw.sql`INSERT INTO search_resumes ("userId", scope, "resumedAt")
          SELECT ${userId}::uuid, s.scope, ${at.toISOString()}::timestamptz
            FROM unnest(ARRAY['board','indeed','posts']) AS s(scope)
          ON CONFLICT ("userId", scope) DO UPDATE SET "resumedAt" = EXCLUDED."resumedAt"`,
    );
  }

  /** A Gmail connection (and optionally sending settings) for the user. */
  async function seedGmail(
    userId: string,
    over: {
      status?: 'connected' | 'revoked';
      expiresAt?: Date | null;
      sendingSince?: Date | null;
      paused?: 'user' | 'burst';
    } = {},
  ) {
    await exec(
      db.raw
        .sql`INSERT INTO gmail_connections ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", "expiresAt", status, "sendingSince", "createdAt", "updatedAt")
          VALUES (${userId}::uuid, 'me@gmail.test', 'not-a-token', '{}', now(),
            ${(over.expiresAt ?? hoursBefore(-24 * 7)).toISOString()}::timestamptz,
            ${over.status ?? 'connected'}::text,
            NULLIF(${over.sendingSince?.toISOString() ?? ''}::text, '')::timestamptz, now(), now())`,
    );
    if (over.paused)
      await exec(
        db.raw
          .sql`INSERT INTO email_settings ("userId", paused, "pausedReason", "createdAt", "updatedAt")
            VALUES (${userId}::uuid, true, ${over.paused}::text, now(), now())`,
      );
  }

  /** A user with a published profile and a linked posts builder, no match, no signal. */
  async function postsUser() {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const builderId = await seedBuilder({ channel: POSTS });
    await link(profileId, builderId);
    return { userId, profileId, builderId };
  }

  async function seedUser(searchesResumedAt: Date | null = null) {
    const userId = randomUUID();
    await exec(
      db.raw
        .sql`INSERT INTO auth.users (id, aud, role, email) VALUES (${userId}::uuid, 'authenticated', 'authenticated', ${`${userId}@example.com`})`,
    );
    // Signing up creates the users row; ON CONFLICT covers a database without that trigger.
    await exec(
      db.raw
        .sql`INSERT INTO users (id, "createdAt", "updatedAt") VALUES (${userId}::uuid, now(), now()) ON CONFLICT (id) DO NOTHING`,
    );
    if (searchesResumedAt) await seedResumes(userId, searchesResumedAt);
    return userId;
  }

  async function seedProfile(
    userId: string,
    over: { state?: 'draft' | 'published'; publishedAt?: Date | null } = {},
  ): Promise<string> {
    const state = over.state ?? 'published';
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
      state,
      publishedAt:
        over.publishedAt !== undefined
          ? over.publishedAt
          : state === 'published'
            ? hoursBefore(30 * 24)
            : null,
    } as never);
    // The switches are on, long before any fixture job was first seen (the insert trigger would
    // stamp the on-times now, and the may-act gate refuses jobs first seen earlier).
    await exec(
      db.raw
        .sql`UPDATE profiles SET "postSearch" = true, "indeedSearch" = true WHERE id = ${profile.id}::uuid`,
    );
    await exec(
      db.raw
        .sql`UPDATE profiles SET "boardSearchOnAt" = timestamptz '2000-01-01', "postSearchOnAt" = timestamptz '2000-01-01', "indeedSearchOnAt" = timestamptz '2000-01-01' WHERE id = ${profile.id}::uuid`,
    );
    return profile.id;
  }

  interface Job {
    jobId: string;
    extractionId: string;
  }

  async function seedJob(
    over: {
      lastSeenAt?: Date;
      mergedIntoId?: string;
      closed?: boolean;
      factsClosed?: boolean;
      expiresAt?: Date;
      /** A `post_role` job, under a `post` job made for it. */
      postRole?: boolean;
      /** A post role whose hiring post states a contact email: Email pending for its matched user. */
      emailPending?: boolean;
      /** The channels whose raw items found a listing (default the job board). */
      channels?: Channel[];
    } = {},
  ): Promise<Job> {
    const postRole = over.postRole || over.emailPending;
    const parentJobId = postRole
      ? (
          await db.orm.public.NormalizedJob.create({
            jobKey: randomUUID(),
            kind: 'post',
            status: 'active',
            mergedIntoId: null,
            title: 'Hiring post',
            companyName: 'Acme',
            descriptionText: 'We are hiring.',
            postingUrl: `https://www.linkedin.com/feed/update/${randomUUID()}`,
            closed: false,
            fieldSources: {},
            firstSeenAt: hoursBefore(20 * 24),
            lastSeenAt: hoursBefore(1),
            processingStatus: 'processed',
            processingReason: null,
            processingRequestedAt: hoursBefore(20 * 24),
            normalizerVersion: 1,
          } as never)
        ).id
      : null;
    const job = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: postRole ? 'post_role' : 'job',
      ...(parentJobId
        ? {
            parentJobId,
            roleKey: over.emailPending ? 'backend-engineer' : 'r1',
          }
        : {}),
      status: over.mergedIntoId ? 'merged' : 'active',
      mergedIntoId: over.mergedIntoId ?? null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      descriptionText: 'We build things.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: over.closed ?? false,
      expiresAt: over.expiresAt ?? null,
      fieldSources: {},
      firstSeenAt: hoursBefore(20 * 24),
      lastSeenAt: over.lastSeenAt ?? hoursBefore(1),
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: hoursBefore(20 * 24),
      normalizerVersion: 1,
    } as never);
    const extraction = await db.orm.public.JobExtraction.create({
      jobId: job.id,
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
    if (over.emailPending && parentJobId) {
      const post = await db.orm.public.JobExtraction.create({
        jobId: parentJobId,
        docType: 'post',
        inputHash: randomUUID(),
        schemaVersion: 1,
        promptHash: 'p',
        decisionModel: 'd',
        extractionModel: 'e',
        data: fixtureHiringPost() as never,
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
        verdict: 'hiring',
        verdictConfidence: 'sure',
      } as never);
      await db.orm.public.NormalizedJob.where({ id: parentJobId }).updateAll({
        currentExtractionId: post.id,
      });
    }
    // A listing is found by its channels (the job board by default), so the profile sees it
    // while one of their switches is on.
    if (!postRole)
      for (const channel of over.channels ?? [BOARD])
        await seedSighting(job.id, channel);
    if (over.factsClosed !== undefined)
      await exec(
        db.raw.sql`INSERT INTO job_facts
            ("jobId", "extractionId", "factsVersion", "factsHash", facts, closed, "builtAt", "createdAt", "updatedAt")
          VALUES (${job.id}::uuid, ${extraction.id}::uuid, 1, 'h1', '{}'::jsonb,
            ${over.factsClosed}::boolean, now(), now(), now())`,
      );
    return { jobId: job.id, extractionId: extraction.id };
  }

  /** A Junk post: a `post` job with no role, which no switch's `job_switch_first_seen` maps. */
  async function seedJunkPost(): Promise<string> {
    const post = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: 'post',
      status: 'active',
      mergedIntoId: null,
      title: 'Junk post',
      companyName: 'Acme',
      descriptionText: 'Not hiring.',
      postingUrl: `https://www.linkedin.com/feed/update/${randomUUID()}`,
      closed: false,
      fieldSources: {},
      firstSeenAt: hoursBefore(20 * 24),
      lastSeenAt: hoursBefore(1),
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: hoursBefore(20 * 24),
      normalizerVersion: 1,
    } as never);
    return post.id;
  }

  /** One raw item of `channel` linked to the job: the scope that channel's switch covers. */
  async function seedSighting(jobId: string, channel: Channel): Promise<void> {
    const seen = hoursBefore(20 * 24);
    const item = await db.orm.public.RawItem.create({
      channel,
      sourceKey: randomUUID(),
      kind: 'job',
      firstSeenAt: seen,
      lastSeenAt: seen,
      latestVersionId: null,
    } as never);
    const run = await db.orm.public.SearchSegmentRun.create({
      channel,
      segmentKey: 'k',
      segmentHash: randomUUID(),
      queryIds: [],
      windowStart: seen,
      windowEnd: new Date(seen.getTime() + 3_600_000),
      startedAt: seen,
      finishedAt: seen,
      status: 'succeeded',
      fetched: 0,
      costMicroUsd: null,
      capped: false,
      truncatedQueryIds: [],
      perQuery: {},
      error: null,
    } as never);
    const batch = await db.orm.public.CollectionBatch.create({
      channel,
      segmentRunId: run.id,
      storageKey: `${channel}/x/${run.id}.json`,
      formatVersion: 1,
      observedAt: seen,
      itemCount: 1,
      actor: 'harvestapi',
      apifyRunId: null,
      status: 'ingested',
    } as never);
    const version = await db.orm.public.RawItemVersion.create({
      rawItemId: item.id,
      contentHash: randomUUID(),
      payload: {},
      firstBatchId: batch.id,
      firstSeenAt: seen,
      lastSeenAt: seen,
    } as never);
    const normalized = await db.orm.public.NormalizedVersion.create({
      rawVersionId: version.id,
      normalizerVersion: 1,
      status: 'valid',
      reason: null,
      record: {},
      jobKey: randomUUID(),
    } as never);
    await db.orm.public.NormalizedJobSource.create({
      jobId,
      rawItemId: item.id,
      normalizedVersionId: normalized.id,
      linkedAt: seen,
    } as never);
  }

  async function seedMatch(
    userId: string,
    profileId: string,
    job: Job,
    over: { decidedAt?: Date; outcome?: 'qualified' | 'review' } = {},
  ): Promise<string> {
    const id = randomUUID();
    const outcome = over.outcome ?? 'qualified';
    const review = outcome === 'review' ? 'seniority' : '';
    await exec(
      db.raw.sql`INSERT INTO job_matches
          (id, "userId", "profileId", "jobId", "extractionId", "matcherVersion",
           outcome, unverified, "reviewRule", "reviewField", "stackScore", checks,
           "decidedAt", "createdAt", "updatedAt")
        VALUES (${id}::uuid, ${userId}::uuid, ${profileId}::uuid, ${job.jobId}::uuid,
          ${job.extractionId}::uuid, 1, ${outcome}::text, false,
          NULLIF(${review}::text, ''), NULLIF(${review}::text, ''), 0.5, '[]'::jsonb,
          ${(over.decidedAt ?? hoursBefore(25)).toISOString()}::timestamptz, now(), now())`,
    );
    return id;
  }

  async function seedDecision(
    userId: string,
    jobId: string,
    status: 'applied' | 'dismissed' | 'expired',
    decidedAt: Date,
  ): Promise<void> {
    await exec(
      db.raw
        .sql`INSERT INTO job_decisions (id, "userId", "jobId", status, "decidedAt", "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${jobId}::uuid, ${status}::text,
          ${decidedAt.toISOString()}::timestamptz, now(), now())`,
    );
  }

  async function seedView(
    userId: string,
    jobId: string,
    viewedAt: Date,
  ): Promise<void> {
    await exec(
      db.raw.sql`INSERT INTO job_views (id, "userId", "jobId", "viewedAt")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${jobId}::uuid,
          ${viewedAt.toISOString()}::timestamptz)`,
    );
  }

  async function seedReview(
    userId: string,
    profileId: string,
    matchId: string,
    jobId: string,
    createdAt: Date,
  ): Promise<void> {
    await exec(
      db.raw.sql`INSERT INTO match_reviews
          (id, "userId", "profileId", "matchId", "jobId", choice, rule, field, "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${profileId}::uuid, ${matchId}::uuid,
          ${jobId}::uuid, 'qualified', 'location', 'arrangement',
          ${createdAt.toISOString()}::timestamptz, ${createdAt.toISOString()}::timestamptz)`,
    );
  }

  async function seedDelivery(
    userId: string,
    profileId: string,
    over: {
      kind?: 'match' | 'test';
      status?: 'delivered' | 'failed';
      deliveredAt: Date;
    },
  ): Promise<void> {
    // A user has at most one webhook.
    const [webhook] = await db.query(
      db.raw.sql`INSERT INTO webhooks (id, "userId", url)
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, 'https://hook.example.com/x')
        ON CONFLICT ("userId") DO UPDATE SET url = EXCLUDED.url
        RETURNING id`
        .returnsRow({ id: 'pg/uuid@1' })
        .build(),
    );
    const webhookId = webhook!.id as string;
    const kind = over.kind ?? 'match';
    const jobId = kind === 'match' ? (await seedJob()).jobId : '';
    await exec(
      db.raw.sql`INSERT INTO webhook_deliveries
          (id, "userId", "webhookId", kind, "profileId", "jobId", "trigger", status, "deliveredAt")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${webhookId}::uuid, ${kind}::text,
          NULLIF(${kind === 'match' ? profileId : ''}::text, '')::uuid, NULLIF(${jobId}::text, '')::uuid,
          NULLIF(${kind === 'match' ? 'decision' : ''}::text, ''), ${over.status ?? 'delivered'}::text,
          ${over.deliveredAt.toISOString()}::timestamptz)`,
    );
  }

  /** A logged callback from the user's receiver (any type counts), received at `receivedAt`. */
  async function seedCallback(userId: string, receivedAt: Date): Promise<void> {
    const [webhook] = await db.query(
      db.raw.sql`INSERT INTO webhooks (id, "userId", url)
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, 'https://hook.example.com/x')
        ON CONFLICT ("userId") DO UPDATE SET url = EXCLUDED.url
        RETURNING id`
        .returnsRow({ id: 'pg/uuid@1' })
        .build(),
    );
    await exec(
      db.raw.sql`INSERT INTO webhook_callbacks
          (id, "userId", "webhookId", "receivedAt", type, result, signature, "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, ${webhook!.id as string}::uuid,
          ${receivedAt.toISOString()}::timestamptz, 'ping', 'ok', ${randomUUID()}, now(), now())`,
    );
  }

  /** Sets a switch on-time directly (the trigger only rewrites it when a switch flips). */
  async function seedSwitchOn(
    profileId: string,
    column: SwitchColumn,
    onAt: Date,
  ): Promise<void> {
    const col = {
      boardSearchOnAt: db.raw
        .sql`UPDATE profiles SET "boardSearchOnAt" = ${onAt.toISOString()}::timestamptz WHERE id = ${profileId}::uuid`,
      postSearchOnAt: db.raw
        .sql`UPDATE profiles SET "postSearchOnAt" = ${onAt.toISOString()}::timestamptz WHERE id = ${profileId}::uuid`,
      indeedSearchOnAt: db.raw
        .sql`UPDATE profiles SET "indeedSearchOnAt" = ${onAt.toISOString()}::timestamptz WHERE id = ${profileId}::uuid`,
    }[column];
    await exec(col);
  }

  async function seedBuilder(
    over: { channel?: Channel; isActive?: boolean; isDeleted?: boolean } = {},
  ): Promise<string> {
    const isDeleted = over.isDeleted ?? false;
    const isActive = over.isActive ?? !isDeleted;
    const row = await db.orm.public.QuerySearchBuilder.create({
      channel: over.channel ?? BOARD,
      location: 'worldwide',
      experience: 'senior',
      technologies: [],
      domain: 'backend',
      type: 'remote',
      keyword: 'backend',
      version: 1,
      params: {},
      hash: randomUUID(),
      associatedProfiles: isActive ? 1 : 0,
      isActive,
      isDeleted,
    });
    return row.id;
  }

  async function link(profileId: string, queryId: string): Promise<void> {
    await exec(
      db.raw
        .sql`INSERT INTO profile_query_search_builders (id, "profileId", "queryId")
        VALUES (${randomUUID()}::uuid, ${profileId}::uuid, ${queryId}::uuid)`,
    );
  }

  /** A job that waits only in `scope`: a board-only or Indeed-only listing, or a post role. */
  function scopeJob(scope: Scope): Promise<Job> {
    if (scope === 'posts') return seedJob({ postRole: true });
    return seedJob({ channels: [CHANNEL_OF[scope]] });
  }

  /**
   * A user with a published profile, one linked builder of the scope's channel and one
   * qualified match in that scope decided `waited` hours before `at`.
   */
  async function waitingUser(waited = 25, scope: Scope = 'board') {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const builderId = await seedBuilder({ channel: CHANNEL_OF[scope] });
    await link(profileId, builderId);
    const job = await scopeJob(scope);
    await seedMatch(userId, profileId, job, { decidedAt: hoursBefore(waited) });
    return { userId, profileId, builderId, job };
  }

  /** A user with a waiting match and a linked builder in each of the three scopes. */
  async function waitingEverywhere() {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const builders = {} as Record<Scope, string>;
    for (const scope of ['board', 'indeed', 'posts'] as const) {
      builders[scope] = await seedBuilder({ channel: CHANNEL_OF[scope] });
      await link(profileId, builders[scope]);
      await seedMatch(userId, profileId, await scopeJob(scope), {
        decidedAt: hoursBefore(25),
      });
    }
    return { userId, profileId, builders };
  }

  const pausedIn = async (channel: Channel, when = at) =>
    [...(await repo.pausedBuilderIds(channel, when, H))].sort();
  const paused = () => pausedIn(BOARD);
  const states = (userId: string, when = at) =>
    repo.userStates(userId, when, H);
  /** Which of the three scopes' builders are paused, as `{ board, indeed, posts }`. */
  async function pausedScopes(builders: Record<Scope, string>) {
    return {
      board: (await pausedIn(BOARD)).includes(builders.board),
      indeed: (await pausedIn(INDEED)).includes(builders.indeed),
      posts: (await pausedIn(POSTS)).includes(builders.posts),
    };
  }

  it('pauses a user whose match waited 25h with no signal', async () => {
    const u = await waitingUser(25);
    expect(await paused()).toEqual([u.builderId]);
    expect(await states(u.userId)).toMatchObject({
      board: { paused: true },
      indeed: { paused: false },
      posts: { paused: false },
    });
  });

  it('counts a match decided exactly H hours before as waiting', async () => {
    const u = await waitingUser(H);
    expect(await paused()).toEqual([u.builderId]);
  });

  it('does not pause a match that waited 23h', async () => {
    const u = await waitingUser(23);
    expect(await paused()).toEqual([]);
    expect((await states(u.userId)).board.paused).toBe(false);
  });

  it('pauses board but not indeed when only a board match waits', async () => {
    const u = await waitingUser(25);
    const indeed = await seedBuilder({ channel: INDEED });
    await link(u.profileId, indeed);
    expect(await pausedIn(BOARD)).toEqual([u.builderId]);
    expect(await pausedIn(INDEED)).toEqual([]);
  });

  it('pauses indeed when an Indeed-only match waits', async () => {
    const u = await waitingUser(25, 'indeed');
    expect(await pausedIn(INDEED)).toEqual([u.builderId]);
    expect(await states(u.userId)).toMatchObject({
      board: { paused: false },
      indeed: { paused: true },
    });
  });

  it('pauses posts when its only waiting qualified match is a post role with no email', async () => {
    const u = await waitingUser(25, 'posts');
    expect(await pausedIn(POSTS)).toEqual([u.builderId]);
    expect(await states(u.userId)).toMatchObject({
      board: { paused: false },
      posts: { paused: true },
    });
  });

  // match_details hides what the profile doesn't see; the sweep gives a posts-off profile its
  // post-role rows, but nothing in them waits for the user.
  it('does not count a qualified post role hidden by post search off as waiting', async () => {
    const u = await waitingUser(25, 'posts');
    await exec(
      db.raw
        .sql`UPDATE profiles SET "postSearch" = false WHERE id = ${u.profileId}::uuid`,
    );
    expect(await pausedIn(POSTS)).toEqual([]);
    expect((await states(u.userId)).posts.paused).toBe(false);
  });

  it('does not count a listing hidden by the board switch off as waiting', async () => {
    const u = await waitingUser(25);
    await exec(
      db.raw
        .sql`UPDATE profiles SET "boardSearch" = false WHERE id = ${u.profileId}::uuid`,
    );
    expect(await paused()).toEqual([]);
  });

  it('a waiting match counts for a scope only while that switch is on', async () => {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const board = await seedBuilder({ channel: BOARD });
    const indeed = await seedBuilder({ channel: INDEED });
    await link(profileId, board);
    await link(profileId, indeed);
    await exec(
      db.raw
        .sql`UPDATE profiles SET "boardSearch" = false WHERE id = ${profileId}::uuid`,
    );
    await seedMatch(
      userId,
      profileId,
      await seedJob({ channels: [BOARD, INDEED] }),
      { decidedAt: hoursBefore(25) },
    );
    expect(await pausedIn(BOARD)).toEqual([]);
    expect(await pausedIn(INDEED)).toEqual([indeed]);
  });

  it('does not pause a user whose only waiting match is Email pending', async () => {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    await link(profileId, await seedBuilder({ channel: POSTS }));
    const role = await seedJob({ emailPending: true });
    await seedMatch(userId, profileId, role, { decidedAt: hoursBefore(25) });
    await switchOn(userId, role);
    expect(await pausedIn(POSTS)).toEqual([]);
    expect((await states(userId)).posts.paused).toBe(false);
  });

  it('does not count a live rescue as a waiting match', async () => {
    const u = await waitingUser(25, 'posts');
    await exec(
      db.raw
        .sql`INSERT INTO post_rescues (id, "userId", "jobId", origin, snapshot, "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${u.userId}::uuid, ${u.job.jobId}::uuid, 'junk', '{}'::jsonb, now(), now())`,
    );
    expect(await pausedIn(POSTS)).toEqual([]);
  });

  it('does not count a role whose post has a live Junk rescue as a waiting match', async () => {
    const u = await waitingUser(25, 'posts');
    const [{ parentJobId }] = await db.query(
      db.raw
        .sql`SELECT "parentJobId" FROM normalized_jobs WHERE id = ${u.job.jobId}::uuid`
        .returnsRow({ parentJobId: 'pg/uuid@1' })
        .build(),
    );
    await exec(
      db.raw
        .sql`INSERT INTO post_rescues (id, "userId", "jobId", origin, snapshot, "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${u.userId}::uuid, ${parentJobId}::uuid, 'junk', '{}'::jsonb, now(), now())`,
    );
    expect(await pausedIn(POSTS)).toEqual([]);
  });

  it('does not pause an empty or fully decided list', async () => {
    const empty = await seedUser();
    const emptyProfile = await seedProfile(empty);
    await link(emptyProfile, await seedBuilder());

    const decided = await waitingUser(25);
    // Decided long ago: the match no longer waits and the decision is outside the span.
    await seedDecision(
      decided.userId,
      decided.job.jobId,
      'dismissed',
      hoursBefore(48),
    );

    expect(await paused()).toEqual([]);
  });

  describe('posts follow Gmail', () => {
    it('Gmail sending keeps posts running with a waiting role and no activity', async () => {
      const u = await waitingUser(25, 'posts');
      await seedGmail(u.userId);
      expect(await pausedIn(POSTS)).toEqual([]);
      expect((await states(u.userId)).posts).toMatchObject({ paused: false });
    });

    it('a connected Gmail with sendingSince null counts as sending', async () => {
      const u = await waitingUser(25, 'posts');
      await seedGmail(u.userId, { sendingSince: null });
      expect(await pausedIn(POSTS)).toEqual([]);
    });

    it('expired Gmail pauses posts with no waiting role', async () => {
      const u = await postsUser();
      await seedGmail(u.userId, { expiresAt: hoursBefore(1) });
      expect(await pausedIn(POSTS)).toEqual([u.builderId]);
      expect((await states(u.userId)).posts.paused).toBe(true);
    });

    it('expired Gmail with a posts decision in the span keeps posts running', async () => {
      const u = await waitingUser(25, 'posts');
      await seedGmail(u.userId, { expiresAt: hoursBefore(1) });
      expect(await pausedIn(POSTS)).toEqual([u.builderId]);
      await repo.resume(u.userId, 'posts', hoursBefore(2));
      expect(await pausedIn(POSTS)).toEqual([]);
    });

    it('a revoked Gmail counts as expired', async () => {
      const u = await postsUser();
      await seedGmail(u.userId, { status: 'revoked' });
      expect(await pausedIn(POSTS)).toEqual([u.builderId]);
      expect((await states(u.userId)).posts).toMatchObject({
        paused: true,
        gmail: 'expired',
      });
    });

    it.each(['user', 'burst'] as const)(
      'Gmail with sending paused (%s) follows the waiting rule',
      async (reason) => {
        const idle = await postsUser();
        await seedGmail(idle.userId, { paused: reason });
        expect(await pausedIn(POSTS)).toEqual([]);
        const waiting = await waitingUser(25, 'posts');
        await seedGmail(waiting.userId, { paused: reason });
        expect(await pausedIn(POSTS)).toEqual([waiting.builderId]);
      },
    );

    it('Gmail never affects board or indeed', async () => {
      const b = await waitingUser(25, 'board');
      const i = await waitingUser(25, 'indeed');
      await seedGmail(b.userId);
      await seedGmail(i.userId, { status: 'revoked' });
      expect(await pausedIn(BOARD)).toEqual([b.builderId]);
      expect(await pausedIn(INDEED)).toEqual([i.builderId]);
      const idle = await seedUser();
      const idleProfile = await seedProfile(idle);
      await link(idleProfile, await seedBuilder({ channel: BOARD }));
      await seedGmail(idle, { status: 'revoked' });
      expect(await pausedIn(BOARD)).toEqual([b.builderId]);
    });

    it('userStates: posts.gmail is each of none, sending, expired, paused', async () => {
      const none = await postsUser();
      const sending = await postsUser();
      await seedGmail(sending.userId);
      const expired = await postsUser();
      await seedGmail(expired.userId, { expiresAt: hoursBefore(1) });
      const stopped = await postsUser();
      await seedGmail(stopped.userId, { paused: 'user' });
      expect((await states(none.userId)).posts.gmail).toBe('none');
      expect((await states(sending.userId)).posts.gmail).toBe('sending');
      expect((await states(expired.userId)).posts.gmail).toBe('expired');
      expect((await states(stopped.userId)).posts.gmail).toBe('paused');
    });
  });

  describe('each signal keeps the user active', () => {
    it.each(['applied', 'dismissed', 'expired'] as const)(
      'a %s decision',
      async (status) => {
        const u = await waitingUser(25);
        await seedDecision(
          u.userId,
          (await seedJob()).jobId,
          status,
          hoursBefore(1),
        );
        expect(await paused()).toEqual([]);
      },
    );

    it('a bare webhook callback no longer counts', async () => {
      const u = await waitingUser(25);
      await seedCallback(u.userId, hoursBefore(1));
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a job view no longer counts', async () => {
      const u = await waitingUser(25);
      // The viewed job is the matched one: RLS only lets a user view a job they have a match for.
      await seedView(u.userId, u.job.jobId, hoursBefore(1));
      expect(await paused()).toEqual([u.builderId]);
    });

    it.each(['board', 'indeed', 'posts'] as const)(
      'turning on the %s switch keeps that scope active',
      async (scope) => {
        const u = await waitingUser(25, scope);
        await seedSwitchOn(u.profileId, SWITCH_ON_AT[scope], hoursBefore(1));
        expect(await pausedIn(CHANNEL_OF[scope])).toEqual([]);
      },
    );

    it('a post switch turn-on keeps only posts active', async () => {
      const u = await waitingEverywhere();
      await seedSwitchOn(u.profileId, 'postSearchOnAt', hoursBefore(1));
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: true,
        posts: false,
      });
    });

    it('an Indeed switch turn-on keeps only indeed active', async () => {
      const u = await waitingEverywhere();
      await seedSwitchOn(u.profileId, 'indeedSearchOnAt', hoursBefore(1));
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: false,
        posts: true,
      });
    });

    it('a switch turned on and off again still counts', async () => {
      // The switch is on another published profile, so turning it off hides nothing waiting.
      const u = await waitingUser(25);
      const other = await seedProfile(u.userId);
      await seedSwitchOn(other, 'boardSearchOnAt', hoursBefore(1));
      await exec(
        db.raw
          .sql`UPDATE profiles SET "boardSearch" = false WHERE id = ${other}::uuid`,
      );
      expect(await paused()).toEqual([]);
    });

    it('a switch turned on in a draft profile is not a signal', async () => {
      const u = await waitingUser(25);
      const draftId = await seedProfile(u.userId, { state: 'draft' });
      await seedSwitchOn(draftId, 'boardSearchOnAt', hoursBefore(1));
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a callback that wrote a decision counts', async () => {
      // The webhook-source decision keeps the user active; the bare callback alone would not.
      const u = await waitingUser(25);
      await seedCallback(u.userId, hoursBefore(1));
      await seedDecision(
        u.userId,
        (await seedJob()).jobId,
        'applied',
        hoursBefore(1),
      );
      await exec(
        db.raw
          .sql`UPDATE job_decisions SET source = 'webhook' WHERE "userId" = ${u.userId}::uuid`,
      );
      expect(await paused()).toEqual([]);
    });

    it('a review choice', async () => {
      const u = await waitingUser(25);
      const job = await seedJob();
      const matchId = await seedMatch(u.userId, u.profileId, job, {
        outcome: 'review',
        decidedAt: hoursBefore(25),
      });
      await seedReview(
        u.userId,
        u.profileId,
        matchId,
        job.jobId,
        hoursBefore(1),
      );
      expect(await paused()).toEqual([]);
    });

    it('a review choice on an Indeed-only job keeps indeed active, not board', async () => {
      const u = await waitingEverywhere();
      const job = await scopeJob('indeed');
      const matchId = await seedMatch(u.userId, u.profileId, job, {
        outcome: 'review',
        decidedAt: hoursBefore(25),
      });
      await seedReview(
        u.userId,
        u.profileId,
        matchId,
        job.jobId,
        hoursBefore(1),
      );
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: false,
        posts: true,
      });
    });

    it('a decision on an Indeed-only job keeps indeed active, not board', async () => {
      const u = await waitingEverywhere();
      await seedDecision(
        u.userId,
        (await scopeJob('indeed')).jobId,
        'applied',
        hoursBefore(1),
      );
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: false,
        posts: true,
      });
    });

    it("a shared job's decision keeps board and indeed active", async () => {
      const u = await waitingEverywhere();
      await seedDecision(
        u.userId,
        (await seedJob({ channels: [BOARD, INDEED] })).jobId,
        'dismissed',
        hoursBefore(1),
      );
      expect(await pausedScopes(u.builders)).toEqual({
        board: false,
        indeed: false,
        posts: true,
      });
    });

    it('a decision on a post role keeps only posts active', async () => {
      const u = await waitingEverywhere();
      await seedDecision(
        u.userId,
        (await scopeJob('posts')).jobId,
        'applied',
        hoursBefore(1),
      );
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: true,
        posts: false,
      });
    });

    it('a decision on a Junk post keeps posts active', async () => {
      const u = await waitingEverywhere();
      await seedDecision(
        u.userId,
        await seedJunkPost(),
        'dismissed',
        hoursBefore(1),
      );
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: true,
        posts: false,
      });
    });

    it('turning a switch on wakes a paused user on the next tick', async () => {
      const u = await waitingUser(25);
      expect(await paused()).toEqual([u.builderId]);
      await seedSwitchOn(
        u.profileId,
        'boardSearchOnAt',
        new Date(at.getTime() + 60_000),
      );
      const later = new Date(at.getTime() + 120_000);
      expect(await pausedIn(BOARD, later)).toEqual([]);
    });

    it('a resume', async () => {
      const u = await waitingUser(25);
      await repo.resume(u.userId, 'board', hoursBefore(1));
      expect(await paused()).toEqual([]);
    });

    it('a resume of posts keeps only posts active', async () => {
      const u = await waitingEverywhere();
      await repo.resume(u.userId, 'posts', hoursBefore(1));
      expect(await pausedScopes(u.builders)).toEqual({
        board: true,
        indeed: true,
        posts: false,
      });
    });

    it('a profile published in the span', async () => {
      const userId = await seedUser();
      const profileId = await seedProfile(userId, {
        publishedAt: hoursBefore(1),
      });
      await link(profileId, await seedBuilder());
      await seedMatch(userId, profileId, await seedJob(), {
        decidedAt: hoursBefore(25),
      });
      expect(await paused()).toEqual([]);
    });

    it('publishing keeps all three active', async () => {
      const u = await waitingEverywhere();
      await exec(
        db.raw
          .sql`UPDATE profiles SET "publishedAt" = ${hoursBefore(1).toISOString()}::timestamptz WHERE id = ${u.profileId}::uuid`,
      );
      expect(await pausedScopes(u.builders)).toEqual({
        board: false,
        indeed: false,
        posts: false,
      });
    });

    it('not a signal exactly H hours before, nor one after the tick', async () => {
      const u = await waitingUser(30);
      await seedDecision(
        u.userId,
        (await seedJob()).jobId,
        'applied',
        hoursBefore(H),
      );
      const reviewJob = await seedJob();
      const reviewMatch = await seedMatch(u.userId, u.profileId, reviewJob, {
        outcome: 'review',
        decidedAt: hoursBefore(30),
      });
      await seedReview(
        u.userId,
        u.profileId,
        reviewMatch,
        reviewJob.jobId,
        hoursBefore(-1),
      );
      expect(await paused()).toEqual([u.builderId]);
    });

    it.each(['board', 'indeed', 'posts'] as const)(
      'a %s switch on-time exactly H hours before, or after the tick, is not a signal',
      async (scope) => {
        const edge = await waitingUser(30, scope);
        await seedSwitchOn(edge.profileId, SWITCH_ON_AT[scope], hoursBefore(H));
        const after = await waitingUser(30, scope);
        await seedSwitchOn(
          after.profileId,
          SWITCH_ON_AT[scope],
          hoursBefore(-1),
        );
        expect(await pausedIn(CHANNEL_OF[scope])).toEqual(
          [edge.builderId, after.builderId].sort(),
        );
      },
    );
  });

  it('a delivered match webhook no longer counts', async () => {
    const u = await waitingUser(25);
    await seedDelivery(u.userId, u.profileId, {
      deliveredAt: hoursBefore(1),
    });
    expect(await paused()).toEqual([u.builderId]);
  });

  it('a failed or test delivery is not a signal', async () => {
    const u = await waitingUser(25);
    await seedDelivery(u.userId, u.profileId, {
      status: 'failed',
      deliveredAt: hoursBefore(1),
    });
    await seedDelivery(u.userId, u.profileId, {
      kind: 'test',
      deliveredAt: hoursBefore(1),
    });
    expect(await paused()).toEqual([u.builderId]);
  });

  it('ignores review rows, archived jobs, jobs last seen over 7 days ago, and draft profiles', async () => {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    await link(profileId, await seedBuilder());
    const old = hoursBefore(25);
    // Review row.
    await seedMatch(userId, profileId, await seedJob(), {
      outcome: 'review',
      decidedAt: old,
    });
    // A job that is no longer active (merged into another).
    const survivor = await seedJob();
    await seedMatch(
      userId,
      profileId,
      await seedJob({ mergedIntoId: survivor.jobId }),
      { decidedAt: old },
    );
    // Last seen just over 7 days ago.
    await seedMatch(
      userId,
      profileId,
      await seedJob({ lastSeenAt: hoursBefore(7 * 24 + 1) }),
      { decidedAt: old },
    );
    // A draft profile's match.
    const draft = await seedProfile(userId, { state: 'draft' });
    await seedMatch(userId, draft, await seedJob(), { decidedAt: old });

    expect(await paused()).toEqual([]);
    expect((await states(userId)).board.paused).toBe(false);
  });

  // The Matches list hides closed jobs (match_details `closed`), so they never wait.
  it.each([
    ['its own closed flag', { closed: true }],
    ['closed job facts', { factsClosed: true }],
    ['a LinkedIn expiry at or before the tick', { expiresAt: hoursBefore(2) }],
  ] as const)(
    'a match on a job closed by %s does not pause',
    async (_, job) => {
      const userId = await seedUser();
      const profileId = await seedProfile(userId);
      await link(profileId, await seedBuilder());
      await seedMatch(userId, profileId, await seedJob(job), {
        decidedAt: hoursBefore(25),
      });

      expect(await paused()).toEqual([]);
      expect((await states(userId)).board.paused).toBe(false);
    },
  );

  it('counts a job with open facts or an expiry after the tick as waiting', async () => {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const builderId = await seedBuilder();
    await link(profileId, builderId);
    // Expires after the tick but before now(): expiry is judged at the tick.
    await seedMatch(
      userId,
      profileId,
      await seedJob({
        factsClosed: false,
        expiresAt: new Date(at.getTime() + 3600_000),
      }),
      { decidedAt: hoursBefore(25) },
    );

    expect(await paused()).toEqual([builderId]);
  });

  it('keeps a shared builder runnable while one owner is active', async () => {
    const active = await waitingUser(25);
    await seedDecision(
      active.userId,
      (await seedJob()).jobId,
      'applied',
      hoursBefore(2),
    );
    const idle = await waitingUser(25);
    await link(idle.profileId, active.builderId);

    expect(await paused()).toEqual([idle.builderId]);
  });

  it('a board builder ignores an owner paused only in posts', async () => {
    // A is paused in board. B is paused in posts but active in board (a board decision).
    const a = await waitingUser(25);
    const b = await waitingUser(25, 'posts');
    await seedMatch(b.userId, b.profileId, await scopeJob('board'), {
      decidedAt: hoursBefore(25),
    });
    await seedDecision(
      b.userId,
      (await scopeJob('board')).jobId,
      'applied',
      hoursBefore(1),
    );
    await link(b.profileId, a.builderId);

    expect(await pausedIn(BOARD)).toEqual([]);
    expect(await pausedIn(POSTS)).toEqual([b.builderId]);
  });

  it('never pauses Greenhouse or Ashby builders', async () => {
    const u = await waitingEverywhere();
    const greenhouse = await seedBuilder({ channel: Channel.GREEN_HOUSE });
    const ashby = await seedBuilder({ channel: Channel.ASHBY });
    await link(u.profileId, greenhouse);
    await link(u.profileId, ashby);

    expect(await pausedScopes(u.builders)).toEqual({
      board: true,
      indeed: true,
      posts: true,
    });
    expect(await pausedIn(Channel.GREEN_HOUSE)).toEqual([]);
    expect(await pausedIn(Channel.ASHBY)).toEqual([]);
  });

  it('pauses per scope across profiles', async () => {
    const u = await waitingUser(25);
    const second = await seedProfile(u.userId);
    const secondBuilder = await seedBuilder();
    await link(second, secondBuilder);
    const posts = await seedBuilder({ channel: POSTS });
    await link(second, posts);

    expect(await paused()).toEqual([u.builderId, secondBuilder].sort());
    // Nothing waits in posts yet.
    expect(await pausedIn(POSTS)).toEqual([]);
    // A post role waiting on the first profile pauses the second profile's posts builder.
    await seedMatch(u.userId, u.profileId, await scopeJob('posts'), {
      decidedAt: hoursBefore(25),
    });
    expect(await pausedIn(POSTS)).toEqual([posts]);
  });

  it('pauses only active builders with a published owner', async () => {
    const u = await waitingUser(25);
    await link(u.profileId, await seedBuilder({ isActive: false }));
    await link(u.profileId, await seedBuilder({ isDeleted: true }));
    const draft = await seedProfile(u.userId, { state: 'draft' });
    await link(draft, await seedBuilder());
    await seedBuilder();

    expect(await paused()).toEqual([u.builderId]);
  });

  it('userStates: paused only when a builder of theirs in that scope is paused', async () => {
    const active = await waitingUser(25);
    await repo.resume(active.userId, 'board', hoursBefore(1));
    const idle = await seedUser();
    const idleProfile = await seedProfile(idle);
    await link(idleProfile, active.builderId);
    await seedMatch(idle, idleProfile, await seedJob(), {
      decidedAt: hoursBefore(25),
    });
    // Paused in indeed too, but with no Indeed builder of theirs.
    await seedMatch(idle, idleProfile, await scopeJob('indeed'), {
      decidedAt: hoursBefore(25),
    });

    expect(await states(idle)).toMatchObject({
      board: { paused: false },
      indeed: { paused: false },
    });
  });

  it('userStates: lastActiveAt per scope is the latest signal of that scope', async () => {
    const userId = await seedUser(hoursBefore(50));
    const profileId = await seedProfile(userId, {
      publishedAt: hoursBefore(100),
    });
    const last = async () => {
      const s = await states(userId);
      return {
        board: s.board.lastActiveAt,
        indeed: s.indeed.lastActiveAt,
        posts: s.posts.lastActiveAt,
      };
    };
    // A decision on a board-only job sets only board.
    await seedDecision(
      userId,
      (await seedJob()).jobId,
      'expired',
      hoursBefore(40),
    );
    // Not signals: a bare callback.
    await seedCallback(userId, hoursBefore(30));
    // Not signals: any delivery (delivered, failed, test), a draft's publishedAt.
    await seedDelivery(userId, profileId, { deliveredAt: hoursBefore(1) });
    await seedDelivery(userId, profileId, {
      status: 'failed',
      deliveredAt: hoursBefore(1),
    });
    await seedDelivery(userId, profileId, {
      kind: 'test',
      deliveredAt: hoursBefore(1),
    });
    await seedProfile(userId, { state: 'draft', publishedAt: hoursBefore(2) });

    expect(await states(userId)).toEqual({
      board: { paused: false, lastActiveAt: hoursBefore(40) },
      indeed: { paused: false, lastActiveAt: hoursBefore(50) },
      posts: {
        paused: false,
        lastActiveAt: hoursBefore(50),
        gmail: 'none',
      },
    });
    // A view is not a signal; a review newer than the decision is, for its job's scopes.
    const viewJob = await seedJob({ channels: [BOARD, INDEED] });
    await seedView(userId, viewJob.jobId, hoursBefore(20));
    expect(await last()).toEqual({
      board: hoursBefore(40),
      indeed: hoursBefore(50),
      posts: hoursBefore(50),
    });
    const reviewMatch = await seedMatch(userId, profileId, viewJob, {
      outcome: 'review',
      decidedAt: hoursBefore(90),
    });
    await seedReview(
      userId,
      profileId,
      reviewMatch,
      viewJob.jobId,
      hoursBefore(10),
    );
    expect(await last()).toEqual({
      board: hoursBefore(10),
      indeed: hoursBefore(10),
      posts: hoursBefore(50),
    });
    // A switch on-time counts for its own scope.
    await seedSwitchOn(profileId, 'indeedSearchOnAt', hoursBefore(5));
    // A posts resume counts only for posts.
    await repo.resume(userId, 'posts', hoursBefore(8));
    expect(await last()).toEqual({
      board: hoursBefore(10),
      indeed: hoursBefore(5),
      posts: hoursBefore(8),
    });
    // A Junk post decision counts for posts.
    await seedDecision(
      userId,
      await seedJunkPost(),
      'dismissed',
      hoursBefore(7),
    );
    expect((await last()).posts).toEqual(hoursBefore(7));
    // A draft's switch on-time is not a signal.
    const draftId = await seedProfile(userId, { state: 'draft' });
    await seedSwitchOn(draftId, 'boardSearchOnAt', hoursBefore(1));
    expect((await last()).board).toEqual(hoursBefore(10));
    // publishedAt counts for all three.
    await exec(
      db.raw
        .sql`UPDATE profiles SET "publishedAt" = ${hoursBefore(3).toISOString()}::timestamptz WHERE id = ${profileId}::uuid`,
    );
    expect(await last()).toEqual({
      board: hoursBefore(3),
      indeed: hoursBefore(3),
      posts: hoursBefore(3),
    });
    const none = { paused: false, lastActiveAt: null };
    expect(await states(await seedUser())).toEqual({
      board: none,
      indeed: none,
      posts: { ...none, gmail: 'none' },
    });
  });

  it('userStates: views and pings alone give no lastActiveAt', async () => {
    const userId = await seedUser();
    const profileId = await seedProfile(userId, { publishedAt: null });
    // The fixture stamps the switch on-times at 2000-01-01; no switch was ever turned on here.
    await exec(
      db.raw
        .sql`UPDATE profiles SET "boardSearchOnAt" = NULL, "postSearchOnAt" = NULL, "indeedSearchOnAt" = NULL WHERE id = ${profileId}::uuid`,
    );
    await seedView(userId, (await seedJob()).jobId, hoursBefore(2));
    await seedCallback(userId, hoursBefore(2));
    const none = { paused: false, lastActiveAt: null };
    expect(await states(userId)).toEqual({
      board: none,
      indeed: none,
      posts: { ...none, gmail: 'none' },
    });
  });

  it('resume records only its scope and never moves the row back', async () => {
    const userId = await seedUser();
    const later = hoursBefore(-2);
    const lastActive = async () => {
      const s = await states(userId, later);
      return [
        s.board.lastActiveAt,
        s.indeed.lastActiveAt,
        s.posts.lastActiveAt,
      ];
    };

    await repo.resume(userId, 'indeed', at);
    expect(await lastActive()).toEqual([null, at, null]);
    await repo.resume(userId, 'indeed', hoursBefore(1));
    expect(await lastActive()).toEqual([null, at, null]);
    await repo.resume(userId, 'indeed', hoursBefore(-1));
    expect(await lastActive()).toEqual([null, hoursBefore(-1), null]);
  });
});
