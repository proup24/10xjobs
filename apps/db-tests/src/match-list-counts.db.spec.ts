import { afterAll, describe, expect, it } from 'vitest';
import { admin, anon } from './support/admin.js';
import {
  actAs,
  blockOn,
  postedAt,
  seedEmailable,
  seedSend,
  SEND_FIT_CHECKS,
  withSendingOn,
} from './support/email-fixtures.js';
import {
  cleanupDetailedJobs,
  enablePostSearch,
  postDetail,
  publishProfile,
  seedDetailedJob,
  seedMatchOn,
  seedPost,
  seedPostQuery,
  seedPostRawItem,
  seedPostRole,
  seedProfile,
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
  needYou24h: number;
  needYou7d: number;
};
type Counts = Record<string, { count24h: number; count7d: number }>;
type PageRow = { jobId: string; k1: string; k2: string };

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

/** Pages a list to the end, ten at a time, and returns every job id. */
async function pageAll(
  user: TestUser,
  scope: string,
  list: string,
  window: '24h' | '7d',
  source: string | null = null,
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

  it('posts counts list held between matches and review with need-you columns', async () => {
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
    // Before switch-on the held role's code is not_switched_on: it needs the user.
    expect(rows).toEqual([
      {
        list: 'matches',
        count24h: 1,
        count7d: 1,
        needYou24h: 0,
        needYou7d: 0,
      },
      { list: 'held', count24h: 1, count7d: 1, needYou24h: 1, needYou7d: 1 },
      { list: 'review', count24h: 0, count7d: 0, needYou24h: 0, needYou7d: 0 },
      {
        list: 'disqualified',
        count24h: 0,
        count7d: 0,
        needYou24h: 0,
        needYou7d: 0,
      },
      { list: 'junk', count24h: 0, count7d: 0, needYou24h: 0, needYou7d: 0 },
    ]);
    for (const list of ['matches', 'held']) {
      expect((await pageAll(user, 'posts', list, '7d')).length).toBe(
        rows.find((r) => r.list === list)?.count7d,
      );
    }
  });

  it('need-you counts only Held roles whose code needs the user', async () => {
    // Emailable: code null once sending is on.
    const e = await seedEmailable();
    // Covered: its sibling's email went out.
    const coveredPost = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'b', email: 'b@beta.test', title: 'Platform Engineer' },
        { roleKey: 'b2', email: 'b@beta.test', title: 'Data Engineer' },
      ],
      sources: [postDetail({ authorKey: 'profile:beta' })],
    });
    const covered = await seedPostRole(coveredPost, 'b');
    const sibling = await seedPostRole(coveredPost, 'b2');
    await postedAt(covered.jobId);
    await seedMatchOn(e.user.id, e.profileId, covered, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    await seedSend(e, {
      to: 'b@beta.test',
      ago: '2 days',
      status: 'sent',
      job: { jobId: sibling.jobId, postJobId: coveredPost.jobId },
    });
    // Too old: posted 4 days ago, still within 7 days.
    const oldPost = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'c', email: 'c@gamma.test', title: 'Site Engineer' },
      ],
      sources: [postDetail({ authorKey: 'profile:gamma' })],
    });
    const old = await seedPostRole(oldPost, 'c');
    await postedAt(old.jobId, `now() - interval '4 days'`);
    await seedMatchOn(e.user.id, e.profileId, old, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });

    const { codes, rows } = await withSendingOn(async (c) => {
      const codes = [];
      for (const jobId of [e.role.jobId, covered.jobId, old.jobId])
        codes.push((await blockOn(c, e.user.id, jobId)).block);
      await actAs(c, e.user.id);
      const { rows } = await c.query<CountRow>(
        `SELECT * FROM public.match_list_counts('posts')`,
      );
      return { codes, rows };
    });
    expect(codes).toEqual([null, 'covered', 'too_old']);
    expect(rows.find((r) => r.list === 'held')).toEqual({
      list: 'held',
      count24h: 2,
      count7d: 3,
      needYou24h: 0,
      needYou7d: 1,
    });
  });

  it('a role with a live hand email is not counted as need-you', async () => {
    const { user, profileId } = await userWithProfile();
    await enablePostSearch(profileId);
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'h', email: 'jobs@acme.test' }],
    });
    const h = await seedPostRole(post, 'h');
    await seedMatchOn(user.id, profileId, h);
    const held = async () =>
      (await countRows(user, 'posts')).find((r) => r.list === 'held');
    // Not switched on: the role needs the user.
    expect(await held()).toMatchObject({ count7d: 1, needYou7d: 1 });
    await seedSend(
      { user, profileId },
      {
        to: 'jobs@acme.test',
        ago: '1 hour',
        status: 'pending',
        source: 'hand',
        job: { jobId: h.jobId, postJobId: post.jobId },
      },
    );
    expect(await held()).toMatchObject({ count7d: 1, needYou7d: 0 });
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
          needYou24h: 0,
          needYou7d: 0,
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
});
