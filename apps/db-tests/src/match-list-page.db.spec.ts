import { afterAll, describe, expect, it } from 'vitest';
import { admin, anon } from './support/admin.js';
import { seedSend } from './support/email-fixtures.js';
import {
  cleanupDetailedJobs,
  enablePostSearch,
  publishProfile,
  seedDetailedJob,
  seedMatchOn,
  seedPost,
  seedPostQuery,
  seedPostRawItem,
  seedPostRole,
  seedProfile,
  type SeededJob,
} from './support/fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// Detailed jobs reference the users' profiles, so they go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

type PageRow = {
  jobId: string;
  tier: number;
  missing: number;
  tierReason: string | null;
  k1: string;
  k2: string;
  rescueOrigin: string | null;
  profileIds: string[];
  blockedAddress: boolean;
};

type PageArgs = {
  scope: 'board' | 'indeed' | 'posts';
  list: 'matches' | 'held' | 'review' | 'disqualified' | 'junk';
  window?: '24h' | '7d';
  profileId?: string | null;
  source?: string | null;
  after?: {
    tier?: number;
    missing?: number;
    k1: string;
    k2: string;
    jobId: string;
  } | null;
  limit?: number;
  sort?: 'recent' | 'top';
};

const args = (p: PageArgs) => ({
  p_scope: p.scope,
  p_list: p.list,
  p_window: p.window ?? '7d',
  p_profile_id: p.profileId ?? null,
  p_source: p.source ?? null,
  p_after_tier: p.after?.tier ?? null,
  p_after_missing: p.after?.missing ?? null,
  p_after_k1: p.after?.k1 ?? null,
  p_after_k2: p.after?.k2 ?? null,
  p_after_job: p.after?.jobId ?? null,
  p_limit: p.limit ?? 100,
  p_sort: p.sort ?? 'recent',
});

async function pageOf(
  user: TestUser,
  p: PageArgs,
  window: '24h' | '7d',
): Promise<PageRow[]> {
  const { data, error } = await user.client.rpc('match_list_page', {
    ...args(p),
    p_window: window,
  });
  expect(error).toBeNull();
  return (data ?? []) as PageRow[];
}

/** One page; with no window, the whole week ('7d'), as the web reads it. */
async function page(user: TestUser, p: PageArgs): Promise<PageRow[]> {
  return pageOf(user, p, p.window ?? '7d');
}

const ids = async (user: TestUser, p: PageArgs): Promise<string[]> =>
  (await page(user, p)).map((r) => r.jobId);

const sorted = (xs: string[]) => [...xs].sort();

/** A signed-in user with one published profile (board search on, as by default). */
async function userWithProfile(
  profile: Record<string, unknown> = {},
): Promise<{ user: TestUser; profileId: string }> {
  const user = await createTestUser();
  const profileId = await seedProfile(user.id, profile);
  await publishProfile(profileId);
  return { user, profileId };
}

async function updateJob(jobId: string, values: Record<string, unknown>) {
  const { error } = await admin()
    .from('normalized_jobs')
    .update(values)
    .eq('id', jobId);
  expect(error).toBeNull();
}

async function setDecidedAt(matchId: string, at: string) {
  const { error } = await admin()
    .from('job_matches')
    .update({ decidedAt: at })
    .eq('id', matchId);
  expect(error).toBeNull();
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const SENIORITY = { rule: 'seniority', field: 'seniority' };

/** Four matches: A tier 3 newest, C tier 2, D no tier, B tier 1 oldest (posted newest to oldest A, C, D, B). */
async function seedMixedTiers(userId: string, profileId: string) {
  const location = (tier: number, reason: string) => [
    {
      rule: 'location',
      outcome: 'pass',
      reason,
      detail: { tier, openings: [] },
    },
  ];
  const a = await seedDetailedJob({ postedAt: ago(1 * HOUR) });
  await seedMatchOn(userId, profileId, a, {
    locationTier: 3,
    checks: location(3, 'Likely United States'),
  });
  const b = await seedDetailedJob({ postedAt: ago(5 * HOUR) });
  await seedMatchOn(userId, profileId, b, {
    locationTier: 1,
    checks: location(1, 'in your places'),
  });
  const c = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
  await seedMatchOn(userId, profileId, c, {
    locationTier: 2,
    checks: location(2, 'region not stated'),
  });
  const d = await seedDetailedJob({ postedAt: ago(3 * HOUR) });
  await seedMatchOn(userId, profileId, d);
  return { a: a.jobId, b: b.jobId, c: c.jobId, d: d.jobId };
}

describe('match_list_page', () => {
  it('board matches: qualified, undecided, published, open, board-channel jobs only', async () => {
    const { user, profileId } = await userWithProfile({ indeedSearch: true });
    const draft = await seedProfile(user.id);

    const good = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, good);
    const rejected = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, rejected, { outcome: 'rejected' });
    const decided = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, decided);
    const mark = await user.client
      .from('job_decisions')
      .insert({ userId: user.id, jobId: decided.jobId, status: 'dismissed' });
    expect(mark.error).toBeNull();
    const onDraft = await seedDetailedJob();
    await seedMatchOn(user.id, draft, onDraft);
    const closed = await seedDetailedJob({ factsClosed: true });
    await seedMatchOn(user.id, profileId, closed);
    const indeedOnly = await seedDetailedJob({ channels: ['INDEED'] });
    await seedMatchOn(user.id, profileId, indeedOnly);

    expect(await ids(user, { scope: 'board', list: 'matches' })).toEqual([
      good.jobId,
    ]);
  });

  it('matches sort by location tier, then newest first; paging follows the same order', async () => {
    const { user, profileId } = await userWithProfile();
    const location = (tier: number, reason: string) => [
      {
        rule: 'location',
        outcome: 'pass',
        reason,
        detail: { tier, openings: [] },
      },
    ];
    // A is tier 3 and newest, B tier 1 and oldest, C tier 2, D has no tier (decided before tiers).
    const a = await seedDetailedJob({ postedAt: ago(1 * HOUR) });
    await seedMatchOn(user.id, profileId, a, {
      locationTier: 3,
      checks: location(3, 'Likely United States'),
    });
    const b = await seedDetailedJob({ postedAt: ago(5 * HOUR) });
    await seedMatchOn(user.id, profileId, b, {
      locationTier: 1,
      checks: location(1, 'in your places'),
    });
    const c = await seedDetailedJob({ postedAt: ago(3 * HOUR) });
    await seedMatchOn(user.id, profileId, c, {
      locationTier: 2,
      checks: location(2, 'region not stated'),
    });
    const d = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, d);

    const all = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '24h',
      sort: 'top',
    });
    expect(all.map((r) => r.jobId)).toEqual([
      b.jobId,
      c.jobId,
      a.jobId,
      d.jobId,
    ]);
    expect(all.map((r) => r.tier)).toEqual([1, 2, 3, 9]);
    expect(all[2].tierReason).toBe('Likely United States');

    const paged: string[] = [];
    let after: PageRow | null = null;
    for (;;) {
      const rows: PageRow[] = await page(user, {
        scope: 'board',
        list: 'matches',
        window: '24h',
        sort: 'top',
        limit: 1,
        after,
      });
      if (rows.length === 0) break;
      paged.push(rows[0].jobId);
      after = rows[0];
    }
    expect(paged).toEqual(all.map((r) => r.jobId));

    // Only Matches sorts by tier: Review has none.
    const review = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, review, {
      outcome: 'review',
      review: SENIORITY,
      locationTier: 2,
    });
    expect(
      (await page(user, { scope: 'board', list: 'review' })).map((r) => r.tier),
    ).toEqual([9]);
  });

  it('Top orders tier 2 rows by location rank, then date, ignoring the stack count', async () => {
    const { user, profileId } = await userWithProfile();
    // A rank 2 newest, B rank 1 oldest with stackMissing 5, C rank null (decided before ranks).
    const a = await seedDetailedJob({ postedAt: ago(1 * HOUR) });
    await seedMatchOn(user.id, profileId, a, {
      locationTier: 2,
      locationRank: 2,
    });
    const b = await seedDetailedJob({ postedAt: ago(5 * HOUR) });
    await seedMatchOn(user.id, profileId, b, {
      locationTier: 2,
      locationRank: 1,
      stackMissing: 5,
    });
    const c = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, c, { locationTier: 2 });
    // A tier-1 job with no rank still comes before every tier-2 job.
    const d = await seedDetailedJob({ postedAt: ago(6 * HOUR) });
    await seedMatchOn(user.id, profileId, d, { locationTier: 1 });

    const all = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '24h',
      sort: 'top',
    });
    expect(all.map((r) => r.jobId)).toEqual([
      d.jobId,
      b.jobId,
      a.jobId,
      c.jobId,
    ]);
    expect(all.map((r) => r.missing)).toEqual([3, 1, 2, 3]);

    // Only Matches sorts by rank: Review has none.
    const review = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, review, {
      outcome: 'review',
      review: SENIORITY,
      locationTier: 2,
      locationRank: 1,
    });
    expect(
      (await page(user, { scope: 'board', list: 'review' })).map(
        (r) => r.missing,
      ),
    ).toEqual([99]);
  });

  it('under All profiles a job takes the rank of its best row (Review Focus 4)', async () => {
    const { user, profileId: p1 } = await userWithProfile();
    const p2 = await seedProfile(user.id);
    await publishProfile(p2);
    const p3 = await seedProfile(user.id);
    await publishProfile(p3);
    // p1 tier 2 rank 2, p2 tier 2 rank 1, p3 tier 3 rank 1: tier 2, rank 1.
    const job = await seedDetailedJob();
    await seedMatchOn(user.id, p1, job, { locationTier: 2, locationRank: 2 });
    await seedMatchOn(user.id, p2, job, { locationTier: 2, locationRank: 1 });
    await seedMatchOn(user.id, p3, job, { locationTier: 3, locationRank: 1 });

    const [row] = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '7d',
      sort: 'top',
    });
    expect([row.tier, row.missing]).toEqual([2, 1]);
    // With a profile filter, over that profile's rows only.
    const [only1] = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '7d',
      profileId: p1,
      sort: 'top',
    });
    expect([only1.tier, only1.missing]).toEqual([2, 2]);
  });

  it('paging across a rank-null row neither skips nor repeats (Review Focus 5)', async () => {
    const { user, profileId } = await userWithProfile();
    const specs: [number, number | null][] = [
      [1, 2],
      [2, null],
      [3, 1],
      [4, 2],
      [5, 1],
    ];
    for (const [hours, rank] of specs) {
      const j = await seedDetailedJob({ postedAt: ago(hours * HOUR) });
      await seedMatchOn(user.id, profileId, j, {
        locationTier: 2,
        locationRank: rank,
      });
    }
    const all = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '24h',
      sort: 'top',
    });
    expect(all.map((r) => r.missing)).toEqual([1, 1, 2, 2, 3]);
    const paged: string[] = [];
    let after: PageRow | null = null;
    for (;;) {
      const rows: PageRow[] = await page(user, {
        scope: 'board',
        list: 'matches',
        window: '24h',
        sort: 'top',
        limit: 2,
        after,
      });
      if (rows.length === 0) break;
      paged.push(...rows.map((r) => r.jobId));
      after = rows[rows.length - 1];
    }
    expect(paged).toEqual(all.map((r) => r.jobId));
  });

  it('Recent stays date only', async () => {
    const { user, profileId } = await userWithProfile();
    const a = await seedDetailedJob({ postedAt: ago(1 * HOUR) });
    await seedMatchOn(user.id, profileId, a, {
      locationTier: 2,
      locationRank: 2,
    });
    const b = await seedDetailedJob({ postedAt: ago(5 * HOUR) });
    await seedMatchOn(user.id, profileId, b, {
      locationTier: 2,
      locationRank: 1,
    });
    const c = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, c, { locationTier: 2 });
    const rows = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '24h',
      sort: 'recent',
    });
    expect(rows.map((r) => r.jobId)).toEqual([a.jobId, c.jobId, b.jobId]);
    expect(rows.map((r) => r.missing)).toEqual([99, 99, 99]);
  });

  it('matches under recent sort newest first whatever the tier; every row has tier 9 and missing 99', async () => {
    const { user, profileId } = await userWithProfile();
    const { a, b, c, d } = await seedMixedTiers(user.id, profileId);
    const all = await page(user, { scope: 'board', list: 'matches' });
    expect(all.map((r) => r.jobId)).toEqual([a, c, d, b]);
    expect(all.map((r) => r.tier)).toEqual([9, 9, 9, 9]);
    expect(all.map((r) => r.missing)).toEqual([99, 99, 99, 99]);
    expect(all[0].tierReason).toBe('Likely United States');
  });

  it('recent keeps the tier reason of a tier 2 or 3 job and gives a tier 1 job none; top keeps the tier 1 reason', async () => {
    const { user, profileId } = await userWithProfile();
    const { a, b, c, d } = await seedMixedTiers(user.id, profileId);
    const reasons = async (sort: 'recent' | 'top') =>
      Object.fromEntries(
        (
          await page(user, {
            scope: 'board',
            list: 'matches',
            window: '24h',
            sort,
          })
        ).map((r) => [r.jobId, r.tierReason]),
      );
    expect(await reasons('recent')).toEqual({
      [a]: 'Likely United States',
      [c]: 'region not stated',
      [d]: null,
      [b]: null,
    });
    expect((await reasons('top'))[b]).toBe('in your places');
    expect((await reasons('top'))[c]).toBe('region not stated');
  });

  it('pages across the 24-hour line: the week holds every job in order, none twice, under both sorts; 24h only the young', async () => {
    const { user, profileId } = await userWithProfile();
    // Young: 1, 3, 5 hours ago; older: 30, 50, 70 hours ago. All tier 1 so top and recent differ
    // only in the labels, and the order inside each window is newest first either way.
    const seed = async (hours: number) => {
      const job = await seedDetailedJob({ postedAt: ago(hours * HOUR) });
      await seedMatchOn(user.id, profileId, job, { locationTier: 1 });
      return job.jobId;
    };
    const young = [await seed(1), await seed(3), await seed(5)];
    const older = [await seed(30), await seed(50), await seed(70)];
    const read = async (window: '24h' | '7d', sort: 'recent' | 'top') => {
      const got: string[] = [];
      let after: PageRow | null = null;
      for (;;) {
        const rows: PageRow[] = await page(user, {
          scope: 'board',
          list: 'matches',
          window,
          sort,
          limit: 2,
          after,
        });
        if (rows.length === 0) break;
        got.push(...rows.map((r) => r.jobId));
        after = rows[rows.length - 1];
      }
      return got;
    };
    for (const sort of ['recent', 'top'] as const) {
      expect(await read('24h', sort)).toEqual(young);
      expect(await read('7d', sort)).toEqual([...young, ...older]);
    }
  });

  it('the week under top pages in tier order across the 24-hour line, each job once', async () => {
    const { user, profileId } = await userWithProfile();
    const oldTier1 = await seedDetailedJob({ postedAt: ago(3 * DAY) });
    await seedMatchOn(user.id, profileId, oldTier1, { locationTier: 1 });
    const youngTier2 = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, youngTier2, { locationTier: 2 });
    const got: string[] = [];
    let after: PageRow | null = null;
    for (;;) {
      const rows: PageRow[] = await page(user, {
        scope: 'board',
        list: 'matches',
        window: '7d',
        sort: 'top',
        limit: 1,
        after,
      });
      if (rows.length === 0) break;
      got.push(...rows.map((r) => r.jobId));
      after = rows[rows.length - 1];
    }
    expect(got).toEqual([oldTier1.jobId, youngTier2.jobId]);
  });

  it('an unknown window returns no rows', async () => {
    const { user, profileId } = await userWithProfile();
    const job = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, job);
    expect(
      await page(user, {
        scope: 'board',
        list: 'matches',
        window: 'bogus' as never,
      }),
    ).toEqual([]);
  });

  it('recent paging over mixed tiers: pages of 2 follow the full order with no gap or repeat', async () => {
    const { user, profileId } = await userWithProfile();
    await seedMixedTiers(user.id, profileId);
    const all = await ids(user, { scope: 'board', list: 'matches' });
    const paged: string[] = [];
    let after: PageRow | null = null;
    for (;;) {
      const rows: PageRow[] = await page(user, {
        scope: 'board',
        list: 'matches',
        window: '24h',
        limit: 2,
        after,
      });
      if (rows.length === 0) break;
      paged.push(...rows.map((r) => r.jobId));
      after = rows[rows.length - 1];
    }
    expect(all).toHaveLength(4);
    expect(paged).toEqual(all);
  });

  it('an unknown sort returns no rows', async () => {
    const { user, profileId } = await userWithProfile();
    await seedMixedTiers(user.id, profileId);
    expect(
      await page(user, {
        scope: 'board',
        list: 'matches',
        window: '24h',
        sort: 'oldest' as never,
      }),
    ).toEqual([]);
  });

  it('indeed matches: an INDEED job only', async () => {
    const { user, profileId } = await userWithProfile({ indeedSearch: true });
    const board = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, board);
    const indeed = await seedDetailedJob({ channels: ['INDEED'] });
    await seedMatchOn(user.id, profileId, indeed);

    expect(await ids(user, { scope: 'indeed', list: 'matches' })).toEqual([
      indeed.jobId,
    ]);
  });

  it('source INDEED keeps only INDEED jobs', async () => {
    const { user, profileId } = await userWithProfile({ indeedSearch: true });
    const indeed = await seedDetailedJob({ channels: ['INDEED'] });
    await seedMatchOn(user.id, profileId, indeed);
    const board = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, board);
    const ashby = await seedDetailedJob({ channels: ['ASHBY'] });
    await seedMatchOn(user.id, profileId, ashby);

    expect(
      await ids(user, { scope: 'indeed', list: 'matches', source: 'INDEED' }),
    ).toEqual([indeed.jobId]);
  });

  it('review: a review row the user moved to Matches is on Matches, not Review', async () => {
    const { user, profileId } = await userWithProfile();
    const moved = await seedDetailedJob();
    const movedMatch = await seedMatchOn(user.id, profileId, moved, {
      outcome: 'review',
      review: SENIORITY,
    });
    const waiting = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, waiting, {
      outcome: 'review',
      review: SENIORITY,
    });
    const choice = await user.client.from('match_reviews').insert({
      userId: user.id,
      profileId,
      matchId: movedMatch,
      jobId: moved.jobId,
      choice: 'qualified',
      rule: SENIORITY.rule,
      field: SENIORITY.field,
    });
    expect(choice.error).toBeNull();

    expect(await ids(user, { scope: 'board', list: 'matches' })).toEqual([
      moved.jobId,
    ]);
    expect(await ids(user, { scope: 'board', list: 'review' })).toEqual([
      waiting.jobId,
    ]);
  });

  it('posts: a rescued job leaves Disqualified and joins Matches with its rescueOrigin, even when last seen 10 days ago', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'old', email: null },
        { roleKey: 'fresh', email: null },
      ],
    });
    const old = await seedPostRole(post, 'old');
    const tenDaysAgo = ago(10 * DAY);
    await updateJob(old.jobId, {
      firstSeenAt: tenDaysAgo,
      lastSeenAt: tenDaysAgo,
    });
    await seedMatchOn(user.id, profileId, old, { outcome: 'rejected' });
    const fresh = await seedPostRole(post, 'fresh');
    await seedMatchOn(user.id, profileId, fresh, { outcome: 'rejected' });
    const rescue = await user.client.rpc('post_rescue', {
      p_job_id: old.jobId,
    });
    expect(rescue.error).toBeNull();

    expect(await ids(user, { scope: 'posts', list: 'disqualified' })).toEqual([
      fresh.jobId,
    ]);
    expect(await page(user, { scope: 'posts', list: 'matches' })).toEqual([
      expect.objectContaining({
        jobId: old.jobId,
        rescueOrigin: 'disqualified',
      }),
    ]);
  });

  it('posts junk: one item per job, newest firstSeenAt first', async () => {
    const { user, profileId: p1 } = await userWithProfile();
    await enablePostSearch(p1);
    const p2 = await seedProfile(user.id);
    await publishProfile(p2);
    await enablePostSearch(p2);
    const q1 = await seedPostQuery(p1);
    const q2 = await seedPostQuery(p2);
    const older = await seedPost({
      verdict: 'junk',
      firstSeenAt: ago(2 * HOUR),
    });
    await seedPostRawItem(older.jobId, [q1, q2]);
    const newer = await seedPost({ verdict: 'junk', firstSeenAt: ago(HOUR) });
    await seedPostRawItem(newer.jobId, [q1]);

    const rows = await page(user, { scope: 'posts', list: 'junk' });
    expect(rows.map((r) => r.jobId)).toEqual([newer.jobId, older.jobId]);
    expect(new Date(rows[0].k1).getTime()).toBeGreaterThan(
      new Date(rows[1].k1).getTime(),
    );
    // The post both profiles found is one item, and on either profile's list.
    expect(
      await ids(user, { scope: 'posts', list: 'junk', profileId: p2 }),
    ).toEqual([older.jobId]);
  });

  it('posts junk 24h window goes by firstSeenAt, not posted time', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const q = await seedPostQuery(profileId);
    // Both posts were posted on 2026-11-26 (seedPost); only one was first seen today.
    const seenNow = await seedPost({ verdict: 'junk', firstSeenAt: ago(HOUR) });
    await seedPostRawItem(seenNow.jobId, [q]);
    const seenEarlier = await seedPost({
      verdict: 'junk',
      firstSeenAt: ago(2 * DAY),
    });
    await seedPostRawItem(seenEarlier.jobId, [q]);

    expect(
      await ids(user, { scope: 'posts', list: 'junk', window: '24h' }),
    ).toEqual([seenNow.jobId]);
  });

  it('posts junk 7d window holds junk first seen within 24 hours and before', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const q = await seedPostQuery(profileId);
    const seenNow = await seedPost({ verdict: 'junk', firstSeenAt: ago(HOUR) });
    await seedPostRawItem(seenNow.jobId, [q]);
    const seenEarlier = await seedPost({
      verdict: 'junk',
      firstSeenAt: ago(2 * DAY),
    });
    await seedPostRawItem(seenEarlier.jobId, [q]);

    expect(
      sorted(await ids(user, { scope: 'posts', list: 'junk', window: '7d' })),
    ).toEqual(sorted([seenNow.jobId, seenEarlier.jobId]));
  });

  it('posts Review leaves out a review row the user rejected; it is on Disqualified', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'a', email: null },
        { roleKey: 'b', email: null },
      ],
    });
    const rejected = await seedPostRole(post, 'a');
    const rejectedMatch = await seedMatchOn(user.id, profileId, rejected, {
      outcome: 'review',
      review: SENIORITY,
    });
    const waiting = await seedPostRole(post, 'b');
    await seedMatchOn(user.id, profileId, waiting, {
      outcome: 'review',
      review: SENIORITY,
    });
    const choice = await user.client.from('match_reviews').insert({
      userId: user.id,
      profileId,
      matchId: rejectedMatch,
      jobId: rejected.jobId,
      choice: 'rejected',
      rule: SENIORITY.rule,
      field: SENIORITY.field,
    });
    expect(choice.error).toBeNull();

    expect(await ids(user, { scope: 'posts', list: 'review' })).toEqual([
      waiting.jobId,
    ]);
    expect(await ids(user, { scope: 'posts', list: 'disqualified' })).toEqual([
      rejected.jobId,
    ]);
  });

  it('24h window keeps jobs posted within 24 hours; 7d keeps them and the older ones, newest first', async () => {
    const { user, profileId } = await userWithProfile();
    // postedAt two hours ago.
    const recent = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, recent);
    // No postedAt, published today: today 00:00 UTC is within 24 hours.
    const today = await seedDetailedJob();
    await updateJob(today.jobId, {
      publishedAt: new Date().toISOString().slice(0, 10),
    });
    await seedMatchOn(user.id, profileId, today);
    // First seen now, but published on 2026-11-01: out of 24h.
    const old = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, old);

    expect(
      sorted(
        await ids(user, { scope: 'board', list: 'matches', window: '24h' }),
      ),
    ).toEqual(sorted([recent.jobId, today.jobId]));
    const week = await ids(user, {
      scope: 'board',
      list: 'matches',
      window: '7d',
    });
    expect(sorted(week.slice(0, 2))).toEqual(sorted([recent.jobId, today.jobId]));
    expect(week.slice(2)).toEqual([old.jobId]);
  });

  it('source LINKEDIN_JOB_BOARD includes a LINKEDIN_JOB_BOARD_CHEAP job', async () => {
    const { user, profileId } = await userWithProfile({ indeedSearch: true });
    const cheap = await seedDetailedJob({
      channels: ['LINKEDIN_JOB_BOARD_CHEAP'],
    });
    await seedMatchOn(user.id, profileId, cheap);
    const both = await seedDetailedJob({
      channels: ['LINKEDIN_JOB_BOARD', 'INDEED'],
    });
    await seedMatchOn(user.id, profileId, both);
    const board = (source: string) =>
      ids(user, { scope: 'board', list: 'matches', source });

    expect(sorted(await board('LINKEDIN_JOB_BOARD'))).toEqual(
      sorted([cheap.jobId, both.jobId]),
    );
    expect(await board('INDEED')).toEqual([both.jobId]);
    // A trial channel is no source of its own, as sourceOf has it.
    expect(await board('LINKEDIN_JOB_BOARD_CHEAP')).toEqual([]);
  });

  it("profile filter keeps jobs one of whose rows is that profile's", async () => {
    const { user, profileId: p1 } = await userWithProfile();
    const p2 = await seedProfile(user.id);
    await publishProfile(p2);
    const shared = await seedDetailedJob();
    await seedMatchOn(user.id, p1, shared);
    await seedMatchOn(user.id, p2, shared);
    const onlyP2 = await seedDetailedJob();
    await seedMatchOn(user.id, p2, onlyP2);
    const onlyP1 = await seedDetailedJob();
    await seedMatchOn(user.id, p1, onlyP1);

    expect(
      sorted(
        await ids(user, { scope: 'board', list: 'matches', profileId: p1 }),
      ),
    ).toEqual(sorted([shared.jobId, onlyP1.jobId]));
    // One row per job, never one per match row.
    expect(
      sorted(await ids(user, { scope: 'board', list: 'matches' })),
    ).toEqual(sorted([shared.jobId, onlyP2.jobId, onlyP1.jobId]));
  });

  it('keyset tie: 25 jobs with the same publishedAt page as 20 + 5 with no gap or repeat', async () => {
    const { user, profileId } = await userWithProfile();
    const jobs: SeededJob[] = [];
    // All have publishedAt 2026-11-01 and no postedAt: one sort key for all 25.
    for (let i = 0; i < 25; i++) {
      const job = await seedDetailedJob();
      await seedMatchOn(user.id, profileId, job);
      jobs.push(job);
    }

    const first = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '7d',
      limit: 20,
    });
    expect(first).toHaveLength(20);
    const last = first[first.length - 1];
    const second = await page(user, {
      scope: 'board',
      list: 'matches',
      window: '7d',
      limit: 20,
      after: {
        tier: last.tier,
        missing: last.missing,
        k1: last.k1,
        k2: last.k2,
        jobId: last.jobId,
      },
    });
    expect(second).toHaveLength(5);
    const all = [...first, ...second].map((r) => r.jobId);
    expect(new Set(all).size).toBe(25);
    expect(all).toEqual(sorted(jobs.map((j) => j.jobId)));
  }, 120_000);

  it('disqualified orders by newest decidedAt, then posted time', async () => {
    const { user, profileId: p1 } = await userWithProfile();
    await enablePostSearch(p1);
    const p2 = await seedProfile(user.id);
    await publishProfile(p2);
    await enablePostSearch(p2);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'a', email: null },
        { roleKey: 'b', email: null },
        { roleKey: 'c', email: null },
      ],
    });
    const sameDecision = ago(HOUR);
    // a: decided three hours ago on p1, ten minutes ago on p2 (its newest).
    const a = await seedPostRole(post, 'a');
    await updateJob(a.jobId, { postedAt: ago(6 * HOUR) });
    await setDecidedAt(
      await seedMatchOn(user.id, p1, a, { outcome: 'rejected' }),
      ago(3 * HOUR),
    );
    await setDecidedAt(
      await seedMatchOn(user.id, p2, a, { outcome: 'rejected' }),
      ago(10 * 60_000),
    );
    // b and c: decided at the same time; c was posted later.
    const b = await seedPostRole(post, 'b');
    await updateJob(b.jobId, { postedAt: ago(5 * HOUR) });
    await setDecidedAt(
      await seedMatchOn(user.id, p1, b, { outcome: 'rejected' }),
      sameDecision,
    );
    const c = await seedPostRole(post, 'c');
    await updateJob(c.jobId, { postedAt: ago(4 * HOUR) });
    await setDecidedAt(
      await seedMatchOn(user.id, p1, c, { outcome: 'rejected' }),
      sameDecision,
    );

    expect(await ids(user, { scope: 'posts', list: 'disqualified' })).toEqual([
      a.jobId,
      c.jobId,
      b.jobId,
    ]);
    // A page boundary between b and c keeps the order.
    const [, second] = await page(user, {
      scope: 'posts',
      list: 'disqualified',
      limit: 2,
    });
    expect(
      await ids(user, {
        scope: 'posts',
        list: 'disqualified',
        after: second,
      }),
    ).toEqual([b.jobId]);
  });

  it("another user's matches never appear", async () => {
    const { user: a, profileId: pa } = await userWithProfile();
    const { user: b, profileId: pb } = await userWithProfile();
    const jobA = await seedDetailedJob();
    await seedMatchOn(a.id, pa, jobA);
    const jobB = await seedDetailedJob();
    await seedMatchOn(b.id, pb, jobB);

    expect(await ids(a, { scope: 'board', list: 'matches' })).toEqual([
      jobA.jobId,
    ]);
    expect(await ids(b, { scope: 'board', list: 'matches' })).toEqual([
      jobB.jobId,
    ]);
    // Naming the other user's profile reads nothing.
    expect(
      await ids(a, { scope: 'board', list: 'matches', profileId: pb }),
    ).toEqual([]);
  });

  it("returns profileIds: every profile with a row on a plain job, merged with the rescue's on a rescue", async () => {
    const { user, profileId: p1 } = await userWithProfile();
    const p2 = await seedProfile(user.id);
    await publishProfile(p2);
    const job = await seedDetailedJob();
    await seedMatchOn(user.id, p1, job);
    await seedMatchOn(user.id, p2, job);
    expect(
      (await page(user, { scope: 'board', list: 'matches' }))[0].profileIds,
    ).toEqual([p1, p2].sort());

    // A rescue of a rejected role: the match job's rejecting profile and the rescue's own.
    const p3 = await seedProfile(user.id);
    await publishProfile(p3);
    await enablePostSearch(p1);
    await enablePostSearch(p3);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'r', email: null }],
    });
    const role = await seedPostRole(post, 'r');
    await seedMatchOn(user.id, p1, role, { outcome: 'rejected' });
    expect(
      (await user.client.rpc('post_rescue', { p_job_id: role.jobId })).error,
    ).toBeNull();
    // The rescue snapshot names p1; a second profile's rejected row merges in.
    await seedMatchOn(user.id, p3, role, { outcome: 'rejected' });
    const rows = await page(user, { scope: 'posts', list: 'matches' });
    expect(rows).toEqual([
      expect.objectContaining({
        jobId: role.jobId,
        rescueOrigin: 'disqualified',
      }),
    ]);
    expect([...rows[0].profileIds].sort()).toEqual([p1, p3].sort());
  });

  it('a role covered by a live Junk rescue is hidden from every posts list', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({ verdict: 'junk', reason: 'funnel' });
    const queryId = await seedPostQuery(profileId);
    await seedPostRawItem(post.jobId, [queryId]);
    expect(
      (await user.client.rpc('post_rescue', { p_job_id: post.jobId })).error,
    ).toBeNull();
    const q = await seedPostRole(post, 'q');
    const rv = await seedPostRole(post, 'rv');
    const rj = await seedPostRole(post, 'rj');
    await seedMatchOn(user.id, profileId, q);
    await seedMatchOn(user.id, profileId, rv, {
      outcome: 'review',
      review: SENIORITY,
    });
    await seedMatchOn(user.id, profileId, rj, { outcome: 'rejected' });

    // Only the rescue itself is listed, on Matches.
    expect(await ids(user, { scope: 'posts', list: 'matches' })).toEqual([
      post.jobId,
    ]);
    for (const list of ['review', 'disqualified', 'junk'] as const)
      expect(await ids(user, { scope: 'posts', list })).toEqual([]);
  });

  /** A Junk post found by the user's profile, with a qualified, a review and a rejected role. */
  async function junkPostWithRoles() {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({ verdict: 'junk', reason: 'funnel' });
    const queryId = await seedPostQuery(profileId);
    await seedPostRawItem(post.jobId, [queryId]);
    const q = await seedPostRole(post, 'q');
    const rv = await seedPostRole(post, 'rv');
    const rj = await seedPostRole(post, 'rj');
    await seedMatchOn(user.id, profileId, q);
    await seedMatchOn(user.id, profileId, rv, {
      outcome: 'review',
      review: SENIORITY,
    });
    await seedMatchOn(user.id, profileId, rj, { outcome: 'rejected' });
    const rescue = async (jobId: string) =>
      expect(
        (await user.client.rpc('post_rescue', { p_job_id: jobId })).error,
      ).toBeNull();
    return { user, post, q, rv, rj, rescue };
  }

  it("a covered role's own Disqualified rescue is dropped so the post shows once", async () => {
    const { user, post, q, rj, rescue } = await junkPostWithRoles();
    // The role is rescued from Disqualified first, then its post from Junk.
    await rescue(rj.jobId);
    await rescue(post.jobId);

    expect(await ids(user, { scope: 'posts', list: 'matches' })).toEqual([
      post.jobId,
    ]);
    expect(
      await ids(user, { scope: 'posts', list: 'disqualified' }),
    ).not.toContain(rj.jobId);
    expect(await ids(user, { scope: 'posts', list: 'matches' })).not.toContain(
      q.jobId,
    );
  });

  it('a decided Junk rescue still hides its roles from every list', async () => {
    const { user, post, rescue } = await junkPostWithRoles();
    await rescue(post.jobId);
    const mark = await user.client
      .from('job_decisions')
      .insert({ userId: user.id, jobId: post.jobId, status: 'applied' });
    expect(mark.error).toBeNull();

    for (const list of ['matches', 'review', 'disqualified', 'junk'] as const)
      expect(await ids(user, { scope: 'posts', list })).toEqual([]);
  });

  it('after Undo of a Junk rescue its roles return to their lists', async () => {
    const { user, post, q, rv, rj, rescue } = await junkPostWithRoles();
    await rescue(post.jobId);
    expect(
      (await user.client.rpc('post_rescue_undo', { p_job_id: post.jobId }))
        .error,
    ).toBeNull();

    expect(await ids(user, { scope: 'posts', list: 'matches' })).toEqual([
      q.jobId,
    ]);
    expect(await ids(user, { scope: 'posts', list: 'review' })).toEqual([
      rv.jobId,
    ]);
    expect(await ids(user, { scope: 'posts', list: 'disqualified' })).toEqual([
      rj.jobId,
    ]);
  });

  it('a decided rescue is hidden from every posts list and listed nowhere', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'r', email: null }],
    });
    const role = await seedPostRole(post, 'r');
    await seedMatchOn(user.id, profileId, role, { outcome: 'rejected' });
    expect(
      (await user.client.rpc('post_rescue', { p_job_id: role.jobId })).error,
    ).toBeNull();
    const mark = await user.client
      .from('job_decisions')
      .insert({ userId: user.id, jobId: role.jobId, status: 'applied' });
    expect(mark.error).toBeNull();

    for (const list of ['matches', 'review', 'disqualified', 'junk'] as const)
      expect(await ids(user, { scope: 'posts', list })).toEqual([]);
  });

  it('posts Review leaves out a rescued job', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'a', email: null },
        { roleKey: 'b', email: null },
      ],
    });
    const rescued = await seedPostRole(post, 'a');
    const waiting = await seedPostRole(post, 'b');
    await seedMatchOn(user.id, profileId, rescued, {
      outcome: 'rejected',
    });
    await seedMatchOn(user.id, profileId, waiting, {
      outcome: 'review',
      review: SENIORITY,
    });
    expect(
      (await user.client.rpc('post_rescue', { p_job_id: rescued.jobId })).error,
    ).toBeNull();
    // A second row on the rescued job that would otherwise put it on Review.
    const p2 = await seedProfile(user.id);
    await publishProfile(p2);
    await enablePostSearch(p2);
    await seedMatchOn(user.id, p2, rescued, {
      outcome: 'review',
      review: SENIORITY,
    });

    expect(await ids(user, { scope: 'posts', list: 'review' })).toEqual([
      waiting.jobId,
    ]);
  });

  it("a rescue with an open match job sorts by that job's publishedAt-based posted time", async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'resc', email: null },
        { roleKey: 'mid', email: null },
      ],
    });
    const resc = await seedPostRole(post, 'resc');
    const mid = await seedPostRole(post, 'mid');
    // The rescued job has no postedAt, only a publishedAt date; its firstSeenAt is today.
    await updateJob(resc.jobId, { postedAt: null, publishedAt: '2026-11-20' });
    await updateJob(mid.jobId, {
      postedAt: '2026-11-25T00:00:00.000Z',
    });
    await seedMatchOn(user.id, profileId, resc, { outcome: 'rejected' });
    await seedMatchOn(user.id, profileId, mid);
    expect(
      (await user.client.rpc('post_rescue', { p_job_id: resc.jobId })).error,
    ).toBeNull();

    const rows = await page(user, { scope: 'posts', list: 'matches' });
    expect(rows.map((r) => r.jobId)).toEqual([mid.jobId, resc.jobId]);
    expect(new Date(rows[1].k1).toISOString()).toBe('2026-11-20T00:00:00.000Z');
  });

  it('called with only its required arguments it returns the first page', async () => {
    const { user, profileId } = await userWithProfile();
    const job = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, job);
    const { data, error } = await user.client.rpc('match_list_page', {
      p_scope: 'board',
      p_list: 'matches',
      p_window: '7d',
    });
    expect(error).toBeNull();
    expect((data as PageRow[]).map((r) => r.jobId)).toEqual([job.jobId]);
  });

  it('anon cannot execute match_list_page', async () => {
    const { data, error } = await anon().rpc(
      'match_list_page',
      args({ scope: 'board', list: 'matches' }),
    );
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/permission denied/);
    expect(data).toBeNull();
  });

  it('match_list_keys is internal: a signed-in user cannot execute it', async () => {
    const { user } = await userWithProfile();
    const { error } = await user.client.rpc('match_list_keys', {
      p_scope: 'board',
      p_list: 'matches',
      p_profile_id: null,
    });
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/permission denied/);
  });

  /**
   * A user with post search on and one role of a new post, with a match of `outcome`. The post's
   * verdict is `verdict` (hiring by default) and `confidence` (sure by default); the role states
   * `email` (none by default).
   */
  async function roleOf(
    outcome: 'qualified' | 'rejected' | 'review',
    opts: {
      email?: string | null;
      verdict?: 'hiring' | 'not_hiring' | 'junk';
      confidence?: 'sure' | 'unsure';
    } = {},
  ) {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: opts.verdict ?? 'hiring',
      confidence: opts.confidence,
      roles: [{ roleKey: 'a', email: opts.email ?? null }],
    });
    const role = await seedPostRole(post, 'a');
    const matchId = await seedMatchOn(
      user.id,
      profileId,
      role,
      outcome === 'qualified'
        ? {}
        : outcome === 'review'
          ? { outcome, review: SENIORITY }
          : { outcome },
    );
    return {
      user,
      profileId,
      post,
      role,
      matchId,
      job: { jobId: role.jobId, postJobId: post.jobId },
    };
  }

  const matches = (user: TestUser) =>
    ids(user, { scope: 'posts', list: 'matches' });
  const held = (user: TestUser) => ids(user, { scope: 'posts', list: 'held' });
  const review = (user: TestUser) =>
    ids(user, { scope: 'posts', list: 'review' });

  async function blockAddress(user: TestUser, address: string) {
    const { error } = await admin()
      .from('blocked_addresses')
      .insert({ userId: user.id, address });
    expect(error).toBeNull();
  }

  describe('Held', () => {
    it('a qualified role with a contact email and a hiring verdict is on Held, not Matches', async () => {
      const m = await roleOf('qualified', { email: 'jobs@acme.test' });
      expect(await held(m.user)).toEqual([m.role.jobId]);
      expect(await matches(m.user)).toEqual([]);
      expect(await review(m.user)).toEqual([]);
    });

    it('an unsure hiring role approved on any rule is on Held', async () => {
      const m = await roleOf('review', {
        email: 'jobs@acme.test',
        confidence: 'unsure',
      });
      expect(await review(m.user)).toEqual([m.role.jobId]);
      expect(await held(m.user)).toEqual([]);
      const choice = await m.user.client.from('match_reviews').insert({
        userId: m.user.id,
        profileId: m.profileId,
        matchId: m.matchId,
        jobId: m.role.jobId,
        choice: 'qualified',
        rule: SENIORITY.rule,
        field: SENIORITY.field,
      });
      expect(choice.error).toBeNull();
      expect(await held(m.user)).toEqual([m.role.jobId]);
      expect(await matches(m.user)).toEqual([]);
      expect(await review(m.user)).toEqual([]);
    });

    it('a role with no contact email stays on Matches', async () => {
      const m = await roleOf('qualified');
      expect(await matches(m.user)).toEqual([m.role.jobId]);
      expect(await held(m.user)).toEqual([]);
    });

    it('a contact email that does not normalize stays on Matches', async () => {
      const m = await roleOf('qualified', { email: 'not an address' });
      expect(await matches(m.user)).toEqual([m.role.jobId]);
      expect(await held(m.user)).toEqual([]);
    });

    it('an approved role of a not-hiring post stays on Matches', async () => {
      const m = await roleOf('qualified', {
        email: 'jobs@acme.test',
        verdict: 'not_hiring',
      });
      expect(await matches(m.user)).toEqual([m.role.jobId]);
      expect(await held(m.user)).toEqual([]);
    });

    it('a blocked address puts the role on Disqualified with blockedAddress true', async () => {
      const m = await roleOf('qualified', { email: 'Jobs@Acme.test' });
      await blockAddress(m.user, 'jobs@acme.test');
      expect(await matches(m.user)).toEqual([]);
      expect(await held(m.user)).toEqual([]);
      const rows = await page(m.user, {
        scope: 'posts',
        list: 'disqualified',
      });
      expect(rows).toEqual([
        expect.objectContaining({ jobId: m.role.jobId, blockedAddress: true }),
      ]);
      // Sorted by its posted time: no decision time.
      expect(rows[0].k1).toBe(rows[0].k2);
    });

    it('a rejected role on Disqualified has blockedAddress false', async () => {
      const m = await roleOf('rejected', { email: 'jobs@acme.test' });
      expect(
        await page(m.user, { scope: 'posts', list: 'disqualified' }),
      ).toEqual([
        expect.objectContaining({ jobId: m.role.jobId, blockedAddress: false }),
      ]);
    });

    it('a blocked address leaves a Review role on Review', async () => {
      const m = await roleOf('review', { email: 'jobs@acme.test' });
      await blockAddress(m.user, 'jobs@acme.test');
      expect(await review(m.user)).toEqual([m.role.jobId]);
      expect(
        await ids(m.user, { scope: 'posts', list: 'disqualified' }),
      ).toEqual([]);
    });

    it('held is a posts list only', async () => {
      const { user, profileId } = await userWithProfile();
      const job = await seedDetailedJob();
      await seedMatchOn(user.id, profileId, job);
      expect(await ids(user, { scope: 'board', list: 'held' })).toEqual([]);
      expect(await ids(user, { scope: 'indeed', list: 'held' })).toEqual([]);
    });

    it('the 24h window goes by posted time', async () => {
      const m = await roleOf('qualified', { email: 'jobs@acme.test' });
      await updateJob(m.role.jobId, { postedAt: ago(2 * DAY) });
      expect(
        await ids(m.user, { scope: 'posts', list: 'held', window: '24h' }),
      ).toEqual([]);
      expect(await held(m.user)).toEqual([m.role.jobId]);
    });
  });

  describe('a live hand email', () => {
    const hand = (
      m: Awaited<ReturnType<typeof roleOf>>,
      status: 'pending' | 'sending' | 'cancelled' | 'skipped' | 'failed',
      source: 'hand' | 'auto' = 'hand',
    ) =>
      seedSend(m, {
        to: 'a@acme.test',
        ago: '1 hour',
        status,
        source,
        job: m.job,
      });

    const rescue = async (m: Awaited<ReturnType<typeof roleOf>>) =>
      expect(
        (await m.user.client.rpc('post_rescue', { p_job_id: m.role.jobId }))
          .error,
      ).toBeNull();

    it('a live hand email puts the role on Held, rescued or not; cancelled puts it back by the rules', async () => {
      for (const status of ['pending', 'sending'] as const) {
        // A no-email rescue: Matches, then Held while the email is live.
        const r = await roleOf('rejected');
        await rescue(r);
        expect(await matches(r.user)).toEqual([r.role.jobId]);
        const id = await hand(r, status);
        expect(await held(r.user)).toEqual([r.role.jobId]);
        expect(await matches(r.user)).toEqual([]);
        await admin()
          .from('email_sends')
          .update({ status: 'cancelled' })
          .eq('id', id);
        expect(await matches(r.user)).toEqual([r.role.jobId]);
        expect(await held(r.user)).toEqual([]);

        // A role with no email: Held while live, then back on Matches.
        const n = await roleOf('qualified');
        const nid = await hand(n, status);
        expect(await held(n.user)).toEqual([n.role.jobId]);
        expect(await matches(n.user)).toEqual([]);
        await admin()
          .from('email_sends')
          .update({ status: 'cancelled' })
          .eq('id', nid);
        expect(await matches(n.user)).toEqual([n.role.jobId]);

        // An email + hiring role: Held both times.
        const e = await roleOf('qualified', { email: 'jobs@acme.test' });
        const eid = await hand(e, status);
        expect(await held(e.user)).toEqual([e.role.jobId]);
        await admin()
          .from('email_sends')
          .update({ status: 'cancelled' })
          .eq('id', eid);
        expect(await held(e.user)).toEqual([e.role.jobId]);
        expect(await matches(e.user)).toEqual([]);
      }
    });

    it('a role whose hand email was cancelled, skipped or failed is back on Matches', async () => {
      for (const status of ['cancelled', 'skipped', 'failed'] as const) {
        const m = await roleOf('qualified');
        await hand(m, status);
        expect(await matches(m.user)).toEqual([m.role.jobId]);
        expect(await held(m.user)).toEqual([]);
      }
    });

    it('a live hand email keeps a role off Review', async () => {
      const r = await roleOf('review');
      expect(await review(r.user)).toEqual([r.role.jobId]);
      await hand(r, 'pending');
      expect(await review(r.user)).toEqual([]);
    });

    it('a pending automatic email changes nothing', async () => {
      const m = await roleOf('qualified');
      await hand(m, 'pending', 'auto');
      expect(await matches(m.user)).toEqual([m.role.jobId]);
      expect(await held(m.user)).toEqual([]);
    });

    it("another user's hand email changes nothing", async () => {
      const m = await roleOf('qualified');
      const other = await userWithProfile();
      await seedSend(other, {
        to: 'a@acme.test',
        ago: '1 hour',
        status: 'pending',
        source: 'hand',
        job: m.job,
      });
      expect(await matches(m.user)).toEqual([m.role.jobId]);
      expect(await held(m.user)).toEqual([]);
    });
  });
});
