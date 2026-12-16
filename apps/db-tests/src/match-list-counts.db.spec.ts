import { randomUUID } from 'node:crypto';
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
  setPlaceTimes,
} from './support/fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

type CountRow = {
  list: string;
  count24h: number;
  count7d: number;
};
type Counts = Record<string, { count24h: number; count7d: number }>;
type PageRow = { jobId: string; tier: number; k1: string; k2: string };

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const SENIORITY = { rule: 'seniority', field: 'seniority' };

async function counts(
  user: TestUser,
  scope: string,
  source: string | null = null,
  profileId: string | null = null,
): Promise<Counts> {
  const { data, error } = await user.client.rpc('match_list_counts', {
    p_scope: scope,
    p_profile_id: profileId,
    p_source: source,
  });
  expect(error).toBeNull();
  return Object.fromEntries(
    ((data ?? []) as CountRow[]).map((r) => [
      r.list,
      { count24h: r.count24h, count7d: r.count7d },
    ]),
  );
}

/** match_list_counts' rows, in order, every column. */
async function countRows(user: TestUser, scope: string): Promise<CountRow[]> {
  const { data, error } = await user.client.rpc('match_list_counts', {
    p_scope: scope,
    p_profile_id: null,
    p_source: null,
  });
  expect(error).toBeNull();
  return (data ?? []) as CountRow[];
}

/**
 * Pages a list to the end, ten at a time, and returns every job id. The page's '7d' window is the
 * jobs older than 24 hours; the count's '7d' is the whole week, so this reads both pages for it.
 */
async function pageAll(
  user: TestUser,
  scope: string,
  list: string,
  window: '24h' | '7d',
  source: string | null = null,
): Promise<string[]> {
  if (window === '7d')
    return [
      ...(await pageWindow(user, scope, list, '24h', source)),
      ...(await pageWindow(user, scope, list, '7d', source)),
    ];
  return pageWindow(user, scope, list, window, source);
}

async function pageWindow(
  user: TestUser,
  scope: string,
  list: string,
  window: '24h' | '7d',
  source: string | null,
): Promise<string[]> {
  const out: string[] = [];
  let after: PageRow | null = null;
  for (;;) {
    const { data, error } = await user.client.rpc('match_list_page', {
      p_scope: scope,
      p_list: list,
      p_window: window,
      p_profile_id: null,
      p_source: source,
      p_after_tier: after?.tier ?? null,
      p_after_k1: after?.k1 ?? null,
      p_after_k2: after?.k2 ?? null,
      p_after_job: after?.jobId ?? null,
      p_limit: 10,
    });
    expect(error).toBeNull();
    const rows = (data ?? []) as PageRow[];
    out.push(...rows.map((r) => r.jobId));
    if (rows.length < 10) return out;
    after = rows[rows.length - 1];
  }
}

async function jobPostedAt(jobId: string): Promise<string | null> {
  const { data, error } = await admin()
    .from('normalized_jobs')
    .select('postedAt')
    .eq('id', jobId)
    .single();
  expect(error).toBeNull();
  return (data as { postedAt: string | null }).postedAt;
}

async function userWithProfile(profile: Record<string, unknown> = {}) {
  const user = await createTestUser();
  const profileId = await seedProfile(user.id, profile);
  await publishProfile(profileId);
  return { user, profileId };
}

const sources = async (user: TestUser, scope: string, list: string) => {
  const { data, error } = await user.client.rpc('match_list_sources', {
    p_scope: scope,
    p_list: list,
    p_profile_id: null,
  });
  expect(error).toBeNull();
  return ((data ?? []) as { source: string }[]).map((r) => r.source).sort();
};

describe('match_list_counts and match_list_sources', () => {
  it('each count equals the number of jobs match_list_page returns when paged to the end', async () => {
    const { user, profileId } = await userWithProfile();
    for (let i = 0; i < 23; i++) {
      // 9 within 24h, 14 older (within 7 days).
      const job = await seedDetailedJob({
        postedAt: ago(i < 9 ? (i + 1) * HOUR : (2 + (i % 4)) * DAY),
      });
      await seedMatchOn(user.id, profileId, job);
    }
    for (let i = 0; i < 4; i++) {
      const job = await seedDetailedJob({
        postedAt: ago(i < 1 ? HOUR : 3 * DAY),
      });
      await seedMatchOn(user.id, profileId, job, {
        outcome: 'review',
        review: SENIORITY,
      });
    }

    const c = await counts(user, 'board');
    expect(Object.keys(c).sort()).toEqual(['matches', 'review']);
    expect(c.matches).toEqual({ count24h: 9, count7d: 23 });
    expect(c.review).toEqual({ count24h: 1, count7d: 4 });
    for (const list of ['matches', 'review']) {
      for (const window of ['24h', '7d'] as const) {
        const paged = await pageAll(user, 'board', list, window);
        expect(paged.length).toBe(
          window === '24h' ? c[list].count24h : c[list].count7d,
        );
      }
    }
  });

  it('posts counts include junk and disqualified', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const query = await seedPostQuery(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'a', email: null },
        { roleKey: 'b', email: null },
      ],
    });
    const a = await seedPostRole(post, 'a');
    await seedMatchOn(user.id, profileId, a);
    const b = await seedPostRole(post, 'b');
    await seedMatchOn(user.id, profileId, b, { outcome: 'rejected' });
    const junk = await seedPost({ verdict: 'junk', firstSeenAt: ago(HOUR) });
    await seedPostRawItem(junk.jobId, [query]);

    const c = await counts(user, 'posts');
    expect(Object.keys(c).sort()).toEqual([
      'disqualified',
      'held',
      'junk',
      'matches',
      'review',
    ]);
    expect(c.disqualified.count7d).toBe(1);
    expect(c.junk).toEqual({ count24h: 1, count7d: 1 });
    expect(c.matches.count7d).toBe(1);
    expect(c.review).toEqual({ count24h: 0, count7d: 0 });
    for (const list of ['matches', 'disqualified', 'junk']) {
      expect((await pageAll(user, 'posts', list, '7d')).length).toBe(
        c[list].count7d,
      );
    }
  });

  it('a pending hand email moves a role from the posts Matches counts to Held', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'a', email: null },
        { roleKey: 'b', email: null },
      ],
    });
    const a = await seedPostRole(post, 'a');
    const b = await seedPostRole(post, 'b');
    for (const role of [a, b]) {
      const { error } = await admin()
        .from('normalized_jobs')
        .update({ postedAt: ago(HOUR) })
        .eq('id', role.jobId);
      expect(error).toBeNull();
      await seedMatchOn(user.id, profileId, role);
    }
    expect((await counts(user, 'posts')).matches).toEqual({
      count24h: 2,
      count7d: 2,
    });
    await seedSend(
      { user, profileId },
      {
        to: 'a@acme.test',
        ago: '1 hour',
        status: 'pending',
        source: 'hand',
        job: { jobId: a.jobId, postJobId: post.jobId },
      },
    );
    const c = await counts(user, 'posts');
    expect(c.matches).toEqual({ count24h: 1, count7d: 1 });
    expect(c.held).toEqual({ count24h: 1, count7d: 1 });
  });

  it('posts counts list held between matches and review', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'a', email: null },
        { roleKey: 'h', email: 'jobs@acme.test' },
      ],
    });
    const a = await seedPostRole(post, 'a');
    const h = await seedPostRole(post, 'h');
    for (const role of [a, h]) {
      const { error } = await admin()
        .from('normalized_jobs')
        .update({ postedAt: ago(HOUR) })
        .eq('id', role.jobId);
      expect(error).toBeNull();
      await seedMatchOn(user.id, profileId, role);
    }
    const rows = await countRows(user, 'posts');
    expect(rows.map((r) => r.list)).toEqual([
      'matches',
      'held',
      'review',
      'disqualified',
      'junk',
    ]);
    expect(rows).toEqual([
      {
        list: 'matches',
        count24h: 1,
        count7d: 1,
      },
      { list: 'held', count24h: 1, count7d: 1 },
      { list: 'review', count24h: 0, count7d: 0 },
      {
        list: 'disqualified',
        count24h: 0,
        count7d: 0,
      },
      { list: 'junk', count24h: 0, count7d: 0 },
    ]);
    for (const list of ['matches', 'held']) {
      expect((await pageAll(user, 'posts', list, '7d')).length).toBe(
        rows.find((r) => r.list === list)?.count7d,
      );
    }
  });

  it('posts counts equal the pages for every list, placed keys included', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'm', email: null },
        { roleKey: 'h', email: 'jobs@acme.test' },
        { roleKey: 'b', email: 'blocked@acme.test' },
        { roleKey: 'x', email: null },
        { roleKey: 'r', email: 'jobs@acme.test' },
        { roleKey: 'v', email: null },
        { roleKey: 'o', email: 'jobs@acme.test' },
      ],
    });
    const role = async (key: string, posted: number, opts = {}) => {
      const r = await seedPostRole(post, key);
      const { error } = await admin()
        .from('normalized_jobs')
        .update({ postedAt: ago(posted) })
        .eq('id', r.jobId);
      expect(error).toBeNull();
      await seedMatchOn(user.id, profileId, r, opts);
      return r;
    };
    await role('m', HOUR);
    await role('h', HOUR);
    await role('b', 2 * DAY);
    const x = await role('x', HOUR);
    await role('r', HOUR, { outcome: 'rejected' });
    await role('v', HOUR, { outcome: 'review', review: SENIORITY });
    await role('o', 3 * DAY);
    const block = await admin()
      .from('blocked_addresses')
      .insert({ userId: user.id, address: 'blocked@acme.test' });
    expect(block.error).toBeNull();
    // A live hand email moves a no-email role to Held.
    await seedSend(
      { user, profileId },
      {
        to: 'a@acme.test',
        ago: '1 hour',
        status: 'pending',
        source: 'hand',
        job: { jobId: x.jobId, postJobId: post.jobId },
      },
    );

    const c = await counts(user, 'posts');
    expect(c).toMatchObject({
      matches: { count24h: 1, count7d: 1 },
      held: { count24h: 2, count7d: 3 },
      review: { count24h: 1, count7d: 1 },
      disqualified: { count24h: 1, count7d: 2 },
    });
    for (const list of ['matches', 'held', 'review', 'disqualified'])
      for (const window of ['24h', '7d'] as const)
        expect((await pageAll(user, 'posts', list, window)).length).toBe(
          window === '24h' ? c[list].count24h : c[list].count7d,
        );
  });

  it('a source filter narrows the counts', async () => {
    const { user, profileId } = await userWithProfile({ indeedSearch: true });
    for (const channels of [
      ['LINKEDIN_JOB_BOARD'],
      ['LINKEDIN_JOB_BOARD_CHEAP'],
      ['INDEED', 'LINKEDIN_JOB_BOARD'],
      ['INDEED'],
    ] as const) {
      const job = await seedDetailedJob({
        channels: [...channels],
        postedAt: ago(HOUR),
      });
      await seedMatchOn(user.id, profileId, job);
    }

    const all = await counts(user, 'board');
    const linkedin = await counts(user, 'board', 'LINKEDIN_JOB_BOARD');
    const indeed = await counts(user, 'indeed', 'INDEED');
    expect(all.matches.count7d).toBe(3);
    expect(linkedin.matches).toEqual({ count24h: 3, count7d: 3 });
    expect(indeed.matches.count7d).toBe(2);
    expect(
      (await pageAll(user, 'board', 'matches', '7d', 'LINKEDIN_JOB_BOARD'))
        .length,
    ).toBe(linkedin.matches.count7d);
    expect((await counts(user, 'board', 'ASHBY')).matches.count7d).toBe(0);
  });

  it('sources lists LINKEDIN_JOB_BOARD once for a harvestapi and a cheap job', async () => {
    const { user, profileId } = await userWithProfile({ indeedSearch: true });
    for (const channels of [
      ['LINKEDIN_JOB_BOARD'],
      ['LINKEDIN_JOB_BOARD_CHEAP'],
      ['INDEED', 'LINKEDIN_JOB_BOARD_BEBITY'],
    ] as const) {
      const job = await seedDetailedJob({ channels: [...channels] });
      await seedMatchOn(user.id, profileId, job);
    }
    expect(await sources(user, 'board', 'matches')).toEqual([
      'INDEED',
      'LINKEDIN_JOB_BOARD',
    ]);
    expect(await sources(user, 'board', 'review')).toEqual([]);
  });

  it('anon cannot execute either', async () => {
    const c = await anon().rpc('match_list_counts', {
      p_scope: 'board',
      p_profile_id: null,
      p_source: null,
    });
    expect(c.error?.message).toMatch(/permission denied/);
    const s = await anon().rpc('match_list_sources', {
      p_scope: 'board',
      p_list: 'matches',
      p_profile_id: null,
    });
    expect(s.error?.message).toMatch(/permission denied/);
  });

  it('called with only the required arguments they return counts and sources', async () => {
    const { user, profileId } = await userWithProfile();
    const job = await seedDetailedJob();
    await seedMatchOn(user.id, profileId, job);
    const c = await user.client.rpc('match_list_counts', { p_scope: 'board' });
    expect(c.error).toBeNull();
    expect(c.data).toEqual(
      expect.arrayContaining([
        {
          list: 'matches',
          count24h: expect.any(Number),
          count7d: 1,
        },
      ]),
    );
    const s = await user.client.rpc('match_list_sources', {
      p_scope: 'board',
      p_list: 'matches',
    });
    expect(s.error).toBeNull();
    expect(s.data).toEqual([{ source: 'LINKEDIN_JOB_BOARD' }]);
  });
  it("a job's posted time is that of its earliest place that fits the profile; under All profiles the latest row's", async () => {
    // One role, a US place posted three weeks ago and a Canada place posted an hour ago.
    const { user, profileId: canadaOnly } = await userWithProfile();
    const usOnly = await seedProfile(user.id);
    await publishProfile(usOnly);
    const job = await seedDetailedJob({ postedAt: ago(21 * DAY) });
    const canadaMatch = await seedMatchOn(user.id, canadaOnly, job);
    await setPlaceTimes(canadaMatch, {
      fitSources: [randomUUID()],
      placePostedAt: ago(HOUR),
      placeFirstSeenAt: ago(HOUR),
    });
    // Every place the US profile wants fits it: no place times, the job's own time.
    await seedMatchOn(user.id, usOnly, job);

    expect((await counts(user, 'board', null, canadaOnly)).matches).toEqual({
      count24h: 1,
      count7d: 1,
    });
    expect((await counts(user, 'board', null, usOnly)).matches).toEqual({
      count24h: 0,
      count7d: 1,
    });
    // All profiles: the latest over the job's rows, so a role fresh for any profile is fresh.
    expect((await counts(user, 'board')).matches).toEqual({
      count24h: 1,
      count7d: 1,
    });

    for (const profileId of [canadaOnly, null]) {
      const { data, error } = await user.client.rpc('match_list_page', {
        p_scope: 'board',
        p_list: 'matches',
        p_window: '24h',
        p_profile_id: profileId,
      });
      expect(error).toBeNull();
      const rows = (data ?? []) as PageRow[];
      expect(rows.map((r) => r.jobId)).toEqual([job.jobId]);
      expect(
        Math.abs(new Date(rows[0].k1).getTime() - (Date.now() - HOUR)),
      ).toBeLessThan(60_000);
    }
    // The US profile alone: the job's own time, three weeks ago.
    const { data: us } = await user.client.rpc('match_list_page', {
      p_scope: 'board',
      p_list: 'matches',
      p_window: '7d',
      p_profile_id: usOnly,
    });
    const usRows = (us ?? []) as PageRow[];
    expect(usRows.map((r) => r.jobId)).toEqual([job.jobId]);
    expect(
      Math.abs(new Date(usRows[0].k1).getTime() - (Date.now() - 21 * DAY)),
    ).toBeLessThan(60_000);
  });

  it('a job with no place times keeps its own posted time', async () => {
    const { user, profileId } = await userWithProfile();
    const job = await seedDetailedJob({ postedAt: ago(2 * HOUR) });
    await seedMatchOn(user.id, profileId, job);
    const { data, error } = await user.client.rpc('match_list_page', {
      p_scope: 'board',
      p_list: 'matches',
      p_window: '24h',
      p_profile_id: profileId,
    });
    expect(error).toBeNull();
    const rows = (data ?? []) as PageRow[];
    expect(rows.map((r) => r.jobId)).toEqual([job.jobId]);
    expect(new Date(rows[0].k1).getTime()).toBe(
      new Date((await jobPostedAt(job.jobId)) as string).getTime(),
    );
  });
});
