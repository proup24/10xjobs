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
/** A Wednesday afternoon (UTC and Morocco alike). */
const at = new Date('2026-12-09T15:00:00.000Z');
/** Pause ticks per scope for these tests; the live values come from `pauseTicks()`. */
const TICKS = { board: 6, indeed: 6, posts: 48 };
const hoursBefore = (hours: number) =>
  new Date(at.getTime() - hours * 3600_000);
/** A UTC time on a December 2026 day; tests keep it away from Morocco midnight. */
const utc = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, day, hour, minute));
/** The default new match's `decidedAt`: Monday 2026-12-07, early morning. */
const MATCHED = utc(7, 3);
/** Weekday tick times after MATCHED and before `at`, every hour from 02:00 to 21:00 UTC. */
const HOURLY: Date[] = [
  ...Array.from({ length: 18 }, (_, i) => utc(7, 4 + i)),
  ...Array.from({ length: 20 }, (_, i) => utc(8, 2 + i)),
  ...Array.from({ length: 13 }, (_, i) => utc(9, 2 + i)),
];
/** The job board's and Indeed's weekday ticks after MATCHED: Monday and Tuesday 10, 14, 18 UTC. */
const THRICE_DAILY: Date[] = [7, 8].flatMap((day) =>
  [10, 14, 18].map((hour) => utc(day, hour)),
);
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
        .sql`TRUNCATE collection_ticks, blocked_addresses, post_rescues, job_views, match_reviews, webhook_callbacks, webhook_deliveries, webhooks, job_decisions, job_matches, profile_query_search_builders, query_search_builder, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_sightings, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`,
    );
    await exec(
      db.raw
        .sql`UPDATE email_runtime SET "sendingOn" = false, "gatePromptHash" = NULL, "gateSchemaVersion" = NULL, "gateModel" = NULL, "firstOnAt" = NULL WHERE id = 1`,
    );
  });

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
      paused?: 'user';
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
        remote: [],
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
           outcome, unverified, "reviewRule", "reviewField", "stackMissing", checks,
           "decidedAt", "createdAt", "updatedAt")
        VALUES (${id}::uuid, ${userId}::uuid, ${profileId}::uuid, ${job.jobId}::uuid,
          ${job.extractionId}::uuid, 1, ${outcome}::text, false,
          NULLIF(${review}::text, ''), NULLIF(${review}::text, ''), 0, '[]'::jsonb,
          ${(over.decidedAt ?? MATCHED).toISOString()}::timestamptz, now(), now())`,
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

  /**
   * Logs one tick of `channel` at `tickAt`, adding `planned` and `done` to the tick's row
   * (a tick is shared by every user, so several calls build one row).
   */
  async function tick(
    channel: Channel,
    tickAt: Date,
    planned: string[],
    done: string[],
  ): Promise<void> {
    const t = tickAt.toISOString();
    await exec(
      db.raw.sql`INSERT INTO collection_ticks
          (id, channel, "tickAt", "plannedQueryIds", "doneQueryIds", "finishedAt")
        VALUES (${randomUUID()}::uuid, ${channel}::text, ${t}::timestamptz,
          ${`{${planned.join(',')}}`}::uuid[], ${`{${done.join(',')}}`}::uuid[], ${t}::timestamptz)
        ON CONFLICT (channel, "tickAt") DO UPDATE SET
          "plannedQueryIds" = collection_ticks."plannedQueryIds" || EXCLUDED."plannedQueryIds",
          "doneQueryIds" = collection_ticks."doneQueryIds" || EXCLUDED."doneQueryIds"`,
    );
  }

  /** The scope's weekday tick times after MATCHED, enough to pause it. */
  const SLOTS: Record<Scope, Date[]> = {
    board: THRICE_DAILY,
    indeed: THRICE_DAILY,
    posts: HOURLY.slice(0, TICKS.posts),
  };

  /** `count` clean ticks of the scope's channel after MATCHED that planned and finished `builderIds`. */
  async function cleanTicks(
    scope: Scope,
    builderIds: string[],
    count = TICKS[scope],
  ): Promise<void> {
    for (const tickAt of (scope === 'posts' ? HOURLY : SLOTS[scope]).slice(
      0,
      count,
    ))
      await tick(CHANNEL_OF[scope], tickAt, builderIds, builderIds);
  }

  /** A job in `scope` only: a board-only or Indeed-only listing, or a post role. */
  function scopeJob(scope: Scope): Promise<Job> {
    if (scope === 'posts') return seedJob({ postRole: true });
    return seedJob({ channels: [CHANNEL_OF[scope]] });
  }

  /**
   * A user with a published profile, one linked builder of the scope's channel, one new
   * qualified match in that scope decided at MATCHED, and `ticks` clean ticks after it
   * (default: enough to pause).
   */
  async function waitingUser(
    scope: Scope = 'board',
    over: { ticks?: number } = {},
  ) {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const builderId = await seedBuilder({ channel: CHANNEL_OF[scope] });
    await link(profileId, builderId);
    const job = await scopeJob(scope);
    await seedMatch(userId, profileId, job);
    await cleanTicks(scope, [builderId], over.ticks);
    return { userId, profileId, builderId, job };
  }

  /** A user with a new match, a linked builder and enough clean ticks in each of the three scopes. */
  async function waitingEverywhere() {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const builders = {} as Record<Scope, string>;
    for (const scope of ['board', 'indeed', 'posts'] as const) {
      builders[scope] = await seedBuilder({ channel: CHANNEL_OF[scope] });
      await link(profileId, builders[scope]);
      await seedMatch(userId, profileId, await scopeJob(scope));
      await cleanTicks(scope, [builders[scope]]);
    }
    return { userId, profileId, builders };
  }

  const noNewMatch = { newMatches: 0, newMatchesSince: null, ticks: 0 };
  const pausedIn = async (channel: Channel, when = at) =>
    [...(await repo.pausedBuilderIds(channel, when, TICKS))].sort();
  const paused = () => pausedIn(BOARD);
  const states = (userId: string, when = at) =>
    repo.userStates(userId, when, TICKS);
  /** Which of the three scopes' builders are paused, as `{ board, indeed, posts }`. */
  async function pausedScopes(builders: Record<Scope, string>) {
    return {
      board: (await pausedIn(BOARD)).includes(builders.board),
      indeed: (await pausedIn(INDEED)).includes(builders.indeed),
      posts: (await pausedIn(POSTS)).includes(builders.posts),
    };
  }

  describe('new matches and clean ticks', () => {
    it('no new match never pauses', async () => {
      const userId = await seedUser();
      const profileId = await seedProfile(userId);
      const builderId = await seedBuilder();
      await link(profileId, builderId);
      await cleanTicks('board', [builderId]);
      expect(await paused()).toEqual([]);
      expect((await states(userId)).board.paused).toBe(false);
    });

    it('pauses board after 6 clean weekday ticks since the oldest new match', async () => {
      const u = await waitingUser('board');
      expect(await paused()).toEqual([u.builderId]);
      expect(await states(u.userId)).toMatchObject({
        board: { paused: true },
        indeed: { paused: false },
        posts: { paused: false },
      });
    });

    it('does not pause after 5', async () => {
      const u = await waitingUser('board', { ticks: 5 });
      // A tick after `at` does not count either.
      await tick(BOARD, hoursBefore(-1), [u.builderId], [u.builderId]);
      expect(await paused()).toEqual([]);
      expect((await states(u.userId)).board.paused).toBe(false);
    });

    it.each(['indeed', 'posts'] as const)(
      'pauses %s after its ticks, and not one tick sooner',
      async (scope) => {
        const short = await waitingUser(scope, { ticks: TICKS[scope] - 1 });
        expect(await pausedIn(CHANNEL_OF[scope])).toEqual([]);
        await cleanTicks(scope, [short.builderId]);
        expect(await pausedIn(CHANNEL_OF[scope])).toEqual([short.builderId]);
      },
    );

    it('a tick at or before the oldest new match does not count', async () => {
      const u = await waitingUser('board', { ticks: 5 });
      await tick(BOARD, MATCHED, [u.builderId], [u.builderId]);
      await tick(BOARD, utc(4, 14), [u.builderId], [u.builderId]);
      expect(await paused()).toEqual([]);
      // A newer match does not move the clock: the oldest one starts it.
      await seedMatch(u.userId, u.profileId, await seedJob(), {
        decidedAt: utc(8, 15),
      });
      await tick(BOARD, utc(9, 10), [u.builderId], [u.builderId]);
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a failed tick does not count', async () => {
      const u = await waitingUser('board', { ticks: 5 });
      // The user's builder was planned but did not finish cleanly.
      await tick(BOARD, THRICE_DAILY[5]!, [u.builderId], []);
      expect(await paused()).toEqual([]);
    });

    it("a tick that planned none of the user's builders does not count", async () => {
      const u = await waitingUser('board', { ticks: 5 });
      const other = await seedBuilder();
      await tick(BOARD, THRICE_DAILY[5]!, [other], [other]);
      expect(await paused()).toEqual([]);
      expect((await states(u.userId)).board.ticks).toBe(5);
    });

    it('a shared tick counts per user', async () => {
      const a = await waitingUser('board', { ticks: 0 });
      const a2 = await seedBuilder();
      await link(a.profileId, a2);
      const b = await waitingUser('board', { ticks: 0 });
      const b2 = await seedBuilder();
      await link(b.profileId, b2);
      const planned = [a.builderId, a2, b.builderId, b2];
      for (const tickAt of THRICE_DAILY)
        await tick(BOARD, tickAt, planned, [a.builderId, a2, b.builderId]);
      expect(await paused()).toEqual([a.builderId, a2].sort());
      expect((await states(a.userId)).board.paused).toBe(true);
      expect((await states(b.userId)).board.paused).toBe(false);
    });

    it('a builder shared by two users: one done, one failed builder each', async () => {
      // X is linked to A and B. A2 finishes in every tick; B2 is planned and never finishes.
      const a = await waitingUser('board', { ticks: 0 });
      const b = await seedUser();
      const bProfile = await seedProfile(b);
      await seedMatch(b, bProfile, await seedJob());
      await link(bProfile, a.builderId);
      const x = a.builderId;
      const a2 = await seedBuilder();
      await link(a.profileId, a2);
      const b2 = await seedBuilder();
      await link(bProfile, b2);
      for (const tickAt of THRICE_DAILY)
        await tick(BOARD, tickAt, [x, a2, b2], [x, a2]);
      expect((await states(a.userId)).board).toMatchObject({
        paused: true,
        ticks: 6,
      });
      expect((await states(b)).board).toMatchObject({
        paused: false,
        newMatches: 1,
        ticks: 0,
      });
      const pausedBoard = await pausedIn(BOARD);
      expect(pausedBoard).toContain(a2);
      expect(pausedBoard).not.toContain(x);
      expect(pausedBoard).toEqual([a2]);
    });

    it('a builder linked after the tick does not spoil it', async () => {
      const u = await waitingUser('board');
      const later = await seedBuilder();
      await link(u.profileId, later);
      expect(await paused()).toEqual([u.builderId, later].sort());
    });

    it('a weekend tick does not count', async () => {
      const u = await waitingUser('posts', { ticks: 0 });
      // The match is decided on Friday; posts collect hourly, weekends included.
      await exec(
        db.raw
          .sql`UPDATE job_matches SET "decidedAt" = ${utc(4, 12).toISOString()}::timestamptz WHERE "userId" = ${u.userId}::uuid`,
      );
      const hours = (day: number, from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, i) => utc(day, from + i));
      // 20 Saturday ticks and 30 weekday ticks: 50, but only 30 count.
      for (const tickAt of [
        ...hours(5, 2, 21),
        ...hours(7, 2, 21),
        ...hours(8, 2, 11),
      ])
        await tick(POSTS, tickAt, [u.builderId], [u.builderId]);
      expect(await pausedIn(POSTS)).toEqual([]);
      expect((await states(u.userId)).posts.ticks).toBe(30);
      // 18 more weekday ticks reach 48.
      for (const tickAt of [...hours(8, 12, 21), ...hours(9, 2, 9)])
        await tick(POSTS, tickAt, [u.builderId], [u.builderId]);
      expect(await pausedIn(POSTS)).toEqual([u.builderId]);
    });

    it('stops counting at the scope ticks: 10 clean ticks show as 6', async () => {
      const u = await waitingUser('board');
      for (const tickAt of HOURLY.slice(0, 10))
        await tick(BOARD, tickAt, [u.builderId], [u.builderId]);
      expect(await paused()).toEqual([u.builderId]);
      expect((await states(u.userId)).board).toMatchObject({
        paused: true,
        ticks: TICKS.board,
      });
    });

    it('a Sunday tick does not count', async () => {
      const u = await waitingUser('board', { ticks: 5 });
      // The match is decided on Friday, so a Sunday afternoon tick falls after it.
      await exec(
        db.raw
          .sql`UPDATE job_matches SET "decidedAt" = ${utc(4, 12).toISOString()}::timestamptz WHERE "userId" = ${u.userId}::uuid`,
      );
      await tick(BOARD, utc(6, 14), [u.builderId], [u.builderId]);
      expect(await paused()).toEqual([]);
      expect((await states(u.userId)).board.ticks).toBe(5);
      await tick(BOARD, THRICE_DAILY[5]!, [u.builderId], [u.builderId]);
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a trial channel tick does not count for board', async () => {
      const u = await waitingUser('board', { ticks: 0 });
      const cheap = await seedBuilder({
        channel: Channel.LINKEDIN_JOB_BOARD_CHEAP,
      });
      await link(u.profileId, cheap);
      for (const tickAt of THRICE_DAILY)
        await tick(Channel.LINKEDIN_JOB_BOARD_CHEAP, tickAt, [cheap], [cheap]);
      expect(await paused()).toEqual([]);
      expect(await pausedIn(Channel.LINKEDIN_JOB_BOARD_CHEAP)).toEqual([]);
      await cleanTicks('board', [u.builderId]);
      expect(await paused()).toEqual([u.builderId]);
      expect(await pausedIn(Channel.LINKEDIN_JOB_BOARD_CHEAP)).toEqual([cheap]);
    });

    it('no ticks means no pause', async () => {
      const u = await waitingUser('board', { ticks: 0 });
      await seedMatch(u.userId, u.profileId, await seedJob(), {
        decidedAt: hoursBefore(10 * 24),
      });
      expect(await paused()).toEqual([]);
      expect((await states(u.userId)).board).toMatchObject({
        paused: false,
        ticks: 0,
      });
    });
  });

  describe('a signal after the oldest new match resets the clock', () => {
    /** A signal on Tuesday 12:00 UTC: only Tuesday's 14:00 and 18:00 ticks follow it. */
    const SIGNAL = utc(8, 12);

    it.each([
      [
        'a decision',
        async (u: Awaited<ReturnType<typeof waitingUser>>) =>
          seedDecision(u.userId, (await seedJob()).jobId, 'applied', SIGNAL),
      ],
      [
        'a review choice',
        async (u: Awaited<ReturnType<typeof waitingUser>>) => {
          const job = await seedJob();
          const matchId = await seedMatch(u.userId, u.profileId, job, {
            outcome: 'review',
          });
          await seedReview(u.userId, u.profileId, matchId, job.jobId, SIGNAL);
        },
      ],
      [
        'a resume',
        (u: Awaited<ReturnType<typeof waitingUser>>) =>
          repo.resume(u.userId, 'board', SIGNAL),
      ],
      [
        'a switch turn-on',
        (u: Awaited<ReturnType<typeof waitingUser>>) =>
          seedSwitchOn(u.profileId, 'boardSearchOnAt', SIGNAL),
      ],
      [
        'a publish',
        (u: Awaited<ReturnType<typeof waitingUser>>) =>
          exec(
            db.raw
              .sql`UPDATE profiles SET "publishedAt" = ${SIGNAL.toISOString()}::timestamptz WHERE id = ${u.profileId}::uuid`,
          ),
      ],
    ])('%s', async (_, signal) => {
      const u = await waitingUser('board');
      expect(await paused()).toEqual([u.builderId]);
      await signal(u);
      expect(await paused()).toEqual([]);
      // A new match after the signal starts a new clock.
      await seedMatch(u.userId, u.profileId, await seedJob(), {
        decidedAt: utc(8, 13),
      });
      expect(await states(u.userId)).toMatchObject({
        board: {
          paused: false,
          newMatches: 1,
          newMatchesSince: utc(8, 13),
          ticks: 2,
        },
      });
    });

    it('a signal before the oldest new match, or after the tick, does not', async () => {
      const u = await waitingUser('board');
      await seedDecision(
        u.userId,
        (await seedJob()).jobId,
        'applied',
        new Date(MATCHED.getTime() - 60_000),
      );
      const reviewJob = await seedJob();
      const reviewMatch = await seedMatch(u.userId, u.profileId, reviewJob, {
        outcome: 'review',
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

    it('a signal at the match itself leaves it not new', async () => {
      const u = await waitingUser('board');
      await repo.resume(u.userId, 'board', MATCHED);
      expect(await paused()).toEqual([]);
    });
  });

  describe('what is a new match', () => {
    it.each(['indeed', 'posts'] as const)(
      'a new match in %s pauses only that scope',
      async (scope) => {
        const u = await waitingUser(scope);
        expect(await pausedIn(CHANNEL_OF[scope])).toEqual([u.builderId]);
        expect(await states(u.userId)).toMatchObject({
          board: { paused: false },
          [scope]: { paused: true },
        });
      },
    );

    it('pauses board but not indeed when only a board match is new', async () => {
      const u = await waitingUser('board');
      const indeed = await seedBuilder({ channel: INDEED });
      await link(u.profileId, indeed);
      await cleanTicks('indeed', [indeed]);
      expect(await pausedIn(BOARD)).toEqual([u.builderId]);
      expect(await pausedIn(INDEED)).toEqual([]);
    });

    // match_details hides what the profile doesn't see; the sweep gives a posts-off profile its
    // post-role rows, but none of them is delivered to the user.
    it('a qualified post role hidden by post search off is not a new match', async () => {
      const u = await waitingUser('posts');
      await exec(
        db.raw
          .sql`UPDATE profiles SET "postSearch" = false WHERE id = ${u.profileId}::uuid`,
      );
      expect(await pausedIn(POSTS)).toEqual([]);
      expect((await states(u.userId)).posts.paused).toBe(false);
    });

    it('a listing hidden by the board switch off is not a new match', async () => {
      const u = await waitingUser('board');
      await exec(
        db.raw
          .sql`UPDATE profiles SET "boardSearch" = false WHERE id = ${u.profileId}::uuid`,
      );
      expect(await paused()).toEqual([]);
    });

    it('a new match counts for a scope only while that switch is on', async () => {
      const userId = await seedUser();
      const profileId = await seedProfile(userId);
      const board = await seedBuilder({ channel: BOARD });
      const indeed = await seedBuilder({ channel: INDEED });
      await link(profileId, board);
      await link(profileId, indeed);
      await cleanTicks('board', [board]);
      await cleanTicks('indeed', [indeed]);
      await exec(
        db.raw
          .sql`UPDATE profiles SET "boardSearch" = false WHERE id = ${profileId}::uuid`,
      );
      await seedMatch(
        userId,
        profileId,
        await seedJob({ channels: [BOARD, INDEED] }),
      );
      expect(await pausedIn(BOARD)).toEqual([]);
      expect(await pausedIn(INDEED)).toEqual([indeed]);
    });

    it('a post role in Held or Disqualified is not a new match', async () => {
      // Held: the post states a contact email and reads hiring.
      const held = await waitingUser('posts', { ticks: 0 });
      await exec(
        db.raw
          .sql`DELETE FROM job_matches WHERE "userId" = ${held.userId}::uuid`,
      );
      const heldRole = await seedJob({ emailPending: true });
      await seedMatch(held.userId, held.profileId, heldRole);
      await cleanTicks('posts', [held.builderId]);
      // Disqualified: the same, with the contact address blocked.
      const blocked = await waitingUser('posts', { ticks: 0 });
      await exec(
        db.raw
          .sql`DELETE FROM job_matches WHERE "userId" = ${blocked.userId}::uuid`,
      );
      const blockedRole = await seedJob({ emailPending: true });
      await seedMatch(blocked.userId, blocked.profileId, blockedRole);
      await exec(
        db.raw
          .sql`INSERT INTO blocked_addresses ("userId", address, "createdAt", "updatedAt")
          SELECT ${blocked.userId}::uuid,
                 public.post_role_contact_email(${blockedRole.jobId}::uuid), now(), now()`,
      );
      await cleanTicks('posts', [blocked.builderId]);
      const place = async (userId: string, jobId: string) =>
        (
          await db.query(
            db.raw
              .sql`SELECT public.post_list_place(${userId}::uuid, ${jobId}::uuid, false) AS place`
              .returnsRow({ place: 'pg/text@1' })
              .build(),
          )
        )[0]!.place;
      expect(await place(held.userId, heldRole.jobId)).toBe('held');
      expect(await place(blocked.userId, blockedRole.jobId)).toBe(
        'disqualified',
      );
      expect(await pausedIn(POSTS)).toEqual([]);
      expect((await states(held.userId)).posts.newMatches).toBe(0);
      expect((await states(blocked.userId)).posts.newMatches).toBe(0);
    });

    it('a rescued role is not a new match', async () => {
      const u = await waitingUser('posts');
      await exec(
        db.raw
          .sql`INSERT INTO post_rescues (id, "userId", "jobId", origin, snapshot, "createdAt", "updatedAt")
        VALUES (${randomUUID()}::uuid, ${u.userId}::uuid, ${u.job.jobId}::uuid, 'junk', '{}'::jsonb, now(), now())`,
      );
      expect(await pausedIn(POSTS)).toEqual([]);
    });

    it('a role whose post has a live Junk rescue is not a new match', async () => {
      const u = await waitingUser('posts');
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

    it('a decided match is not new', async () => {
      const u = await waitingUser('board');
      // Decided before the match was made: no signal after the match, but no new match left.
      await seedDecision(
        u.userId,
        u.job.jobId,
        'dismissed',
        new Date(MATCHED.getTime() - 60_000),
      );
      expect(await paused()).toEqual([]);
    });

    it('review rows and draft profiles never make a new match', async () => {
      const userId = await seedUser();
      const profileId = await seedProfile(userId);
      const builderId = await seedBuilder();
      await link(profileId, builderId);
      await cleanTicks('board', [builderId]);
      await seedMatch(userId, profileId, await seedJob(), {
        outcome: 'review',
      });
      const draft = await seedProfile(userId, { state: 'draft' });
      await seedMatch(userId, draft, await seedJob());
      expect(await paused()).toEqual([]);
      expect((await states(userId)).board.paused).toBe(false);
    });

    // A paused scope stops seeing its jobs: the match was delivered, so it holds the pause.
    it.each([
      ['its own closed flag', { closed: true }],
      ['closed job facts', { factsClosed: true }],
      ['a LinkedIn expiry before the tick', { expiresAt: hoursBefore(2) }],
      ['a last sighting over 7 days ago', { lastSeenAt: hoursBefore(8 * 24) }],
    ] as const)(
      'a match on a job closed or unseen by %s still holds the pause',
      async (_, job) => {
        const userId = await seedUser();
        const profileId = await seedProfile(userId);
        const builderId = await seedBuilder();
        await link(profileId, builderId);
        await cleanTicks('board', [builderId]);
        await seedMatch(userId, profileId, await seedJob(job));
        expect(await paused()).toEqual([builderId]);
      },
    );
  });

  describe('posts follow Gmail', () => {
    it('Gmail sending never pauses posts', async () => {
      const u = await waitingUser('posts');
      await seedGmail(u.userId);
      expect(await pausedIn(POSTS)).toEqual([]);
      expect((await states(u.userId)).posts).toMatchObject({ paused: false });
    });

    it('a connected Gmail with sendingSince null counts as sending', async () => {
      const u = await waitingUser('posts');
      await seedGmail(u.userId, { sendingSince: null });
      expect(await pausedIn(POSTS)).toEqual([]);
    });

    it('expired Gmail pauses posts only by the rule', async () => {
      const idle = await postsUser();
      await cleanTicks('posts', [idle.builderId]);
      await seedGmail(idle.userId, { expiresAt: hoursBefore(1) });
      expect(await pausedIn(POSTS)).toEqual([]);
      expect((await states(idle.userId)).posts).toMatchObject({
        paused: false,
        gmail: 'expired',
      });
      const waiting = await waitingUser('posts');
      await seedGmail(waiting.userId, { status: 'revoked' });
      expect(await pausedIn(POSTS)).toEqual([waiting.builderId]);
      expect((await states(waiting.userId)).posts).toMatchObject({
        paused: true,
        gmail: 'expired',
      });
    });

    it.each(['user'] as const)(
      'Gmail with sending paused (%s) follows the rule',
      async (reason) => {
        const idle = await postsUser();
        await cleanTicks('posts', [idle.builderId]);
        await seedGmail(idle.userId, { paused: reason });
        expect(await pausedIn(POSTS)).toEqual([]);
        const waiting = await waitingUser('posts');
        await seedGmail(waiting.userId, { paused: reason });
        expect(await pausedIn(POSTS)).toEqual([waiting.builderId]);
      },
    );

    it('Gmail never affects board or indeed', async () => {
      const b = await waitingUser('board');
      const i = await waitingUser('indeed');
      await seedGmail(b.userId);
      await seedGmail(i.userId, { status: 'revoked' });
      expect(await pausedIn(BOARD)).toEqual([b.builderId]);
      expect(await pausedIn(INDEED)).toEqual([i.builderId]);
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

  describe('each signal counts for its scopes', () => {
    it.each(['applied', 'dismissed', 'expired'] as const)(
      'a %s decision',
      async (status) => {
        const u = await waitingUser('board');
        await seedDecision(
          u.userId,
          (await seedJob()).jobId,
          status,
          hoursBefore(1),
        );
        expect(await paused()).toEqual([]);
      },
    );

    it('a bare webhook callback is not a signal', async () => {
      const u = await waitingUser('board');
      await seedCallback(u.userId, hoursBefore(1));
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a job view is not a signal', async () => {
      const u = await waitingUser('board');
      // The viewed job is the matched one: RLS only lets a user view a job they have a match for.
      await seedView(u.userId, u.job.jobId, hoursBefore(1));
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a delivered, failed or test webhook delivery is not a signal', async () => {
      const u = await waitingUser('board');
      await seedDelivery(u.userId, u.profileId, {
        deliveredAt: hoursBefore(1),
      });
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

    it.each(['board', 'indeed', 'posts'] as const)(
      'turning on the %s switch keeps that scope active',
      async (scope) => {
        const u = await waitingUser(scope);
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
      // The switch is on another published profile, so turning it off hides no new match.
      const u = await waitingUser('board');
      const other = await seedProfile(u.userId);
      await seedSwitchOn(other, 'boardSearchOnAt', hoursBefore(1));
      await exec(
        db.raw
          .sql`UPDATE profiles SET "boardSearch" = false WHERE id = ${other}::uuid`,
      );
      expect(await paused()).toEqual([]);
    });

    it('a switch turned on in a draft profile is not a signal', async () => {
      const u = await waitingUser('board');
      const draftId = await seedProfile(u.userId, { state: 'draft' });
      await seedSwitchOn(draftId, 'boardSearchOnAt', hoursBefore(1));
      expect(await paused()).toEqual([u.builderId]);
    });

    it('a callback that wrote a decision counts', async () => {
      // The webhook-source decision keeps the user active; the bare callback alone would not.
      const u = await waitingUser('board');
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

    it('a review choice on an Indeed-only job keeps indeed active, not board', async () => {
      const u = await waitingEverywhere();
      const job = await scopeJob('indeed');
      const matchId = await seedMatch(u.userId, u.profileId, job, {
        outcome: 'review',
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
      const u = await waitingUser('board');
      expect(await paused()).toEqual([u.builderId]);
      await seedSwitchOn(
        u.profileId,
        'boardSearchOnAt',
        new Date(at.getTime() + 60_000),
      );
      const later = new Date(at.getTime() + 120_000);
      expect(await pausedIn(BOARD, later)).toEqual([]);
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

    it.each(['board', 'indeed', 'posts'] as const)(
      'a %s switch on-time before the match, or after the tick, is not a signal',
      async (scope) => {
        const before = await waitingUser(scope);
        await seedSwitchOn(
          before.profileId,
          SWITCH_ON_AT[scope],
          new Date(MATCHED.getTime() - 60_000),
        );
        const after = await waitingUser(scope);
        await seedSwitchOn(
          after.profileId,
          SWITCH_ON_AT[scope],
          hoursBefore(-1),
        );
        expect(await pausedIn(CHANNEL_OF[scope])).toEqual(
          [before.builderId, after.builderId].sort(),
        );
      },
    );
  });

  it('keeps a shared builder runnable while one owner is active', async () => {
    const active = await waitingUser('board');
    await seedDecision(
      active.userId,
      (await seedJob()).jobId,
      'applied',
      hoursBefore(2),
    );
    const idle = await waitingUser('board');
    await link(idle.profileId, active.builderId);

    expect(await paused()).toEqual([idle.builderId]);
  });

  it('a board builder ignores an owner paused only in posts', async () => {
    // A is paused in board. B is paused in posts but active in board (a board decision).
    const a = await waitingUser('board');
    const b = await waitingUser('posts');
    await seedMatch(b.userId, b.profileId, await scopeJob('board'));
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
    const u = await waitingUser('board');
    const second = await seedProfile(u.userId);
    const secondBuilder = await seedBuilder();
    await link(second, secondBuilder);
    const posts = await seedBuilder({ channel: POSTS });
    await link(second, posts);
    await cleanTicks('posts', [posts]);

    expect(await paused()).toEqual([u.builderId, secondBuilder].sort());
    // No new match in posts yet.
    expect(await pausedIn(POSTS)).toEqual([]);
    // A new post role on the first profile pauses the second profile's posts builder.
    await seedMatch(u.userId, u.profileId, await scopeJob('posts'));
    expect(await pausedIn(POSTS)).toEqual([posts]);
  });

  it('pauses only active builders with a published owner', async () => {
    const u = await waitingUser('board');
    await link(u.profileId, await seedBuilder({ isActive: false }));
    await link(u.profileId, await seedBuilder({ isDeleted: true }));
    const draft = await seedProfile(u.userId, { state: 'draft' });
    await link(draft, await seedBuilder());
    await seedBuilder();

    expect(await paused()).toEqual([u.builderId]);
  });

  it('userStates: paused only when a builder of theirs in that scope is paused', async () => {
    const active = await waitingUser('board');
    await repo.resume(active.userId, 'board', hoursBefore(1));
    // Idle is paused in board, but shares its only builder with the active user.
    const idle = await seedUser();
    const idleProfile = await seedProfile(idle);
    await link(idleProfile, active.builderId);
    await seedMatch(idle, idleProfile, await seedJob());

    expect(await states(idle)).toMatchObject({
      board: { paused: false, newMatches: 1, ticks: 6 },
      indeed: { paused: false },
    });
  });

  it('userStates returns newMatches, newMatchesSince and ticks per scope', async () => {
    const userId = await seedUser();
    const profileId = await seedProfile(userId);
    const board = await seedBuilder({ channel: BOARD });
    const posts = await seedBuilder({ channel: POSTS });
    await link(profileId, board);
    await link(profileId, posts);
    // Board: two new matches (a third on the same job of another profile counts once), and a
    // match decided before the last board signal, which is not new.
    await seedMatch(userId, profileId, await seedJob(), {
      decidedAt: utc(6, 12),
    });
    await seedDecision(userId, (await seedJob()).jobId, 'applied', MATCHED);
    const shared = await seedJob();
    await seedMatch(userId, profileId, shared, { decidedAt: utc(7, 9) });
    const other = await seedProfile(userId);
    await seedMatch(userId, other, shared, { decidedAt: utc(7, 11) });
    await seedMatch(userId, profileId, await seedJob(), {
      decidedAt: utc(8, 9),
    });
    await cleanTicks('board', [board]);
    // Posts: one new role and three clean ticks.
    await seedMatch(userId, profileId, await scopeJob('posts'));
    await cleanTicks('posts', [posts], 3);

    expect(await states(userId)).toEqual({
      board: {
        paused: true,
        lastActiveAt: MATCHED,
        newMatches: 2,
        newMatchesSince: utc(7, 9),
        ticks: 6,
      },
      indeed: {
        paused: false,
        lastActiveAt: hoursBefore(30 * 24),
        newMatches: 0,
        newMatchesSince: null,
        ticks: 0,
      },
      posts: {
        paused: false,
        lastActiveAt: hoursBefore(30 * 24),
        newMatches: 1,
        newMatchesSince: MATCHED,
        ticks: 3,
        gmail: 'none',
      },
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
      board: { paused: false, lastActiveAt: hoursBefore(40), ...noNewMatch },
      indeed: { paused: false, lastActiveAt: hoursBefore(50), ...noNewMatch },
      posts: {
        paused: false,
        lastActiveAt: hoursBefore(50),
        ...noNewMatch,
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
    const none = { paused: false, lastActiveAt: null, ...noNewMatch };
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
    const none = { paused: false, lastActiveAt: null, ...noNewMatch };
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
