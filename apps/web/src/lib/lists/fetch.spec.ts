import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { describe, expect, it } from 'vitest';
import { hoursAgo, matchRow, P1 } from '@/components/matches/test-fixtures';
import { fetchCounts, fetchListPage, fetchSources } from './fetch';
import { FIRST_PAGE, MORE_PAGE, type ListParams } from './keys';

type Call = {
  fn: string;
  args: Record<string, unknown>;
  /** The PostgREST `.in()` filters chained on the call. */
  filters: { column: string; values: unknown[] }[];
};

function stub(
  handlers: Record<
    string,
    (args: Record<string, unknown>, call: Call) => unknown
  >,
) {
  const calls: Call[] = [];
  const supabase = {
    // A filter builder: awaitable, with `.in()` chainable before it is awaited.
    rpc: (fn: string, args: Record<string, unknown> = {}) => {
      const call: Call = { fn, args, filters: [] };
      calls.push(call);
      const builder = {
        in: (column: string, values: unknown[]) => {
          call.filters.push({ column, values });
          return builder;
        },
        then: <T>(
          resolve: (r: { data: unknown; error: null }) => T,
          reject?: (e: unknown) => T,
        ) => {
          const h = handlers[fn];
          return Promise.resolve({
            data: h ? h(args, call) : [],
            error: null,
          }).then(resolve, reject);
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient<Database>;
  return { supabase, calls };
}

const board: ListParams = {
  scope: 'board',
  list: 'matches',
  profile: 'all',
  source: 'all',
  sort: 'recent',
};
const posts = (list: ListParams['list']): ListParams => ({
  ...board,
  scope: 'posts',
  list,
});

const page = (ids: string[]) =>
  ids.map((jobId, i) => ({
    jobId,
    tier: 9,
    k1: `2026-11-10T20:00:00.${String(900000 - i).padStart(6, '0')}+00:00`,
    k2: `2026-11-10T19:00:00.${String(100000 + i).padStart(6, '0')}+00:00`,
    rescueOrigin: null,
    profileIds: [P1],
  }));

describe('fetchListPage', () => {
  it('always sends the week window, on a first page and a cursor page', async () => {
    const { supabase, calls } = stub({});
    await fetchListPage(supabase, board, null);
    await fetchListPage(supabase, board, {
      tier: 9,
      k1: 'a',
      k2: 'b',
      jobId: 'c',
    });
    const pages = calls.filter((c) => c.fn === 'match_list_page');
    expect(pages.map((c) => c.args.p_window)).toEqual(['7d', '7d']);
  });

  it('sends p_sort only for top', async () => {
    const run = async (sort: 'recent' | 'top') => {
      const { supabase, calls } = stub({});
      await fetchListPage(supabase, { ...board, sort }, null);
      return calls.find((c) => c.fn === 'match_list_page')?.args as Record<
        string,
        unknown
      >;
    };
    expect((await run('top')).p_sort).toBe('top');
    expect('p_sort' in (await run('recent'))).toBe(false);
  });

  it('first page asks for 20, later pages for 10', async () => {
    const { supabase, calls } = stub({});
    await fetchListPage(supabase, board, null);
    await fetchListPage(supabase, board, {
      tier: 9,
      k1: 'a',
      k2: 'b',
      jobId: 'c',
    });
    const pages = calls.filter((c) => c.fn === 'match_list_page');
    expect(pages[0].args.p_limit).toBe(FIRST_PAGE);
    expect(pages[1].args.p_limit).toBe(MORE_PAGE);
    expect(pages[0].args.p_profile_id).toBeNull();
    expect(pages[0].args.p_source).toBeNull();
    expect(pages[0].args.p_after_job).toBeNull();
    // The first page never sends the tier, so it also reads a database still on the
    // function without p_after_tier.
    expect('p_after_tier' in pages[0].args).toBe(false);
    expect(pages[1].args.p_after_tier).toBe(9);
  });

  it('the cursor sends the last row missing count with its tier', async () => {
    const { supabase, calls } = stub({});
    await fetchListPage(supabase, board, {
      tier: 1,
      missing: 2,
      k1: 'a',
      k2: 'b',
      jobId: 'c',
    });
    const args = calls.find((c) => c.fn === 'match_list_page')!.args;
    expect(args.p_after_tier).toBe(1);
    expect(args.p_after_missing).toBe(2);
  });

  it('next carries the last row missing count (99 when it has none)', async () => {
    const full = page(Array.from({ length: 20 }, (_, i) => `J${i}`)).map(
      (r) => ({ ...r, missing: 99 }),
    );
    full[19].missing = 3;
    const { supabase } = stub({
      match_list_page: () => full,
      match_details: (a) =>
        (a.p_job_ids as string[]).map((jobId) => matchRow({ jobId })),
    });
    const r = await fetchListPage(supabase, board, null);
    expect(r.next?.missing).toBe(3);
  });

  it('a cursor with no tier (a page from a database before tiers) sends no tier', async () => {
    const { supabase, calls } = stub({});
    await fetchListPage(supabase, board, {
      k1: 'a',
      k2: 'b',
      jobId: 'c',
    } as unknown as Parameters<typeof fetchListPage>[2]);
    const args = calls.find((c) => c.fn === 'match_list_page')!.args;
    expect('p_after_tier' in args).toBe(false);
    expect(args.p_after_k1).toBe('a');
  });

  it('next is the last job keys, null on a short page', async () => {
    const full = page(Array.from({ length: 20 }, (_, i) => `J${i}`));
    const { supabase } = stub({
      match_list_page: () => full,
      match_details: (a) =>
        (a.p_job_ids as string[]).map((jobId) => matchRow({ jobId })),
    });
    const r = await fetchListPage(supabase, board, null);
    expect(r.next).toEqual({
      tier: 9,
      missing: undefined,
      k1: full[19].k1,
      k2: full[19].k2,
      jobId: 'J19',
    });
    const short = stub({
      match_list_page: () => page(['J0']),
      match_details: () => [matchRow({ jobId: 'J0' })],
    });
    expect((await fetchListPage(short.supabase, board, null)).next).toBeNull();
  });

  it('items keep the page order even when match_details returns rows in another order', async () => {
    const { supabase } = stub({
      match_list_page: () => page(['A', 'B', 'C']),
      match_details: () => [
        matchRow({ jobId: 'C', postedAt: hoursAgo(1) }),
        matchRow({ jobId: 'A', postedAt: hoursAgo(9) }),
        matchRow({ jobId: 'B', postedAt: hoursAgo(5) }),
      ],
    });
    const r = await fetchListPage(supabase, board, null);
    expect(r.jobs.map((j) => j.jobId)).toEqual(['A', 'B', 'C']);
  });

  it("a job is timed by the page's posted key: its earliest fitting place's time when that differs", async () => {
    const own = hoursAgo(21 * 24);
    // The job's own effective posted time: its published date at 00:00 UTC.
    const ownDay = `${own.slice(0, 10)}T00:00:00.000Z`;
    const place = hoursAgo(1);
    const { supabase } = stub({
      match_list_page: () =>
        page(['A', 'B']).map((r) => ({
          ...r,
          // A: a place posted an hour ago fits; B: no place times, the job's own time.
          k1: r.jobId === 'A' ? place : ownDay,
          k2: r.jobId === 'A' ? place : ownDay,
        })),
      match_details: (a) =>
        (a.p_job_ids as string[]).map((jobId) =>
          matchRow({ jobId, postedAt: null, publishedAt: own.slice(0, 10) }),
        ),
    });
    const r = await fetchListPage(supabase, board, null);
    const [a, b] = r.jobs;
    expect(a.postedAt.toISOString()).toBe(place);
    expect(a.postedExact).toBe(true);
    // B keeps the job's own (date-only) time, and is never "New".
    expect(b.postedAt.toISOString()).toBe(ownDay);
    expect(b.postedExact).toBe(false);
  });

  it('the cursor passes k1 and k2 through as the strings the rpc returned', async () => {
    const after = {
      tier: 2,
      k1: '2026-11-10T20:00:00.123456+00:00',
      k2: '2026-11-10T19:00:00.654321+00:00',
      jobId: 'J9',
    };
    const { supabase, calls } = stub({});
    await fetchListPage(supabase, board, after);
    const args = calls.find((c) => c.fn === 'match_list_page')!.args;
    expect(args.p_after_tier).toBe(2);
    expect(args.p_after_k1).toBe(after.k1);
    expect(args.p_after_k2).toBe(after.k2);
    expect(args.p_after_job).toBe('J9');
  });

  it('labels a job on location tier 2 or 3 with its location reason, none on tier 1 or without a tier', async () => {
    const reasons: Record<string, [number, string | null]> = {
      A: [3, 'US only, the form may ask for work authorization'],
      B: [1, 'in your places'],
      C: [2, 'region not stated'],
      D: [9, null],
    };
    const { supabase } = stub({
      match_list_page: () =>
        page(['A', 'B', 'C', 'D']).map((r) => ({
          ...r,
          tier: reasons[r.jobId][0],
          tierReason: reasons[r.jobId][1],
        })),
      match_details: (a) =>
        (a.p_job_ids as string[]).map((jobId) => matchRow({ jobId })),
    });
    const r = await fetchListPage(supabase, board, null);
    expect(r.jobs.map((j) => j.tierLabel ?? null)).toEqual([
      'US only, the form may ask for work authorization',
      null,
      'region not stated',
      null,
    ]);
  });

  it('under the recent sort (tier 9) a row with a reason keeps its label; a tier 1 row with a reason does not', async () => {
    const reasons: Record<string, [number, string | null]> = {
      A: [9, 'US only, the form may ask for work authorization'],
      B: [1, 'in your places'],
      C: [9, null],
    };
    const { supabase } = stub({
      match_list_page: () =>
        page(['A', 'B', 'C']).map((r) => ({
          ...r,
          tier: reasons[r.jobId][0],
          tierReason: reasons[r.jobId][1],
        })),
      match_details: (a) =>
        (a.p_job_ids as string[]).map((jobId) => matchRow({ jobId })),
    });
    const r = await fetchListPage(supabase, board, null);
    expect(r.jobs.map((j) => j.tierLabel ?? null)).toEqual([
      'US only, the form may ask for work authorization',
      null,
      null,
    ]);
  });

  it('labels a post role on location tier 2 or 3 with its location reason, as the job path does', async () => {
    const reasons: Record<string, [number, string | null]> = {
      A: [3, 'US only, the form may ask for work authorization'],
      B: [1, 'open anywhere'],
      C: [2, 'region not stated'],
    };
    const { supabase } = stub({
      match_list_page: () =>
        page(['A', 'B', 'C']).map((r) => ({
          ...r,
          tier: reasons[r.jobId][0],
          tierReason: reasons[r.jobId][1],
        })),
      match_details: (a) =>
        (a.p_job_ids as string[]).map((jobId) =>
          matchRow({ jobId, kind: 'post_role' }),
        ),
    });
    const r = await fetchListPage(supabase, posts('matches'), null);
    expect(r.items.map((i) => i.job?.tierLabel ?? null)).toEqual([
      'US only, the form may ask for work authorization',
      null,
      'region not stated',
    ]);
  });

  it('disqualified reads details and fills failedReasons', async () => {
    const checks = [{ rule: 'stack', outcome: 'fail', reason: 'no stack' }];
    const { supabase, calls } = stub({
      match_list_page: () => page(['A']),
      match_details: () => [
        matchRow({
          jobId: 'A',
          outcome: 'rejected',
          kind: 'post_role',
          checks,
        }),
      ],
    });
    const r = await fetchListPage(supabase, posts('disqualified'), null);
    const d = calls.find((c) => c.fn === 'match_details')!.args;
    expect(d.p_details).toBe(true);
    expect(d.p_outcome).toBe('rejected');
    expect(d.p_since).toBeNull();
    expect(d.p_kind).toBe('post_role');
    expect(r.failedReasons).toEqual({ A: { [P1]: 'no stack' } });
    expect(r.items[0].job?.rows[0].checks).toBeNull();
  });

  it('held reads details with outcome qualified', async () => {
    const { supabase, calls } = stub({
      match_list_page: () => page(['A']),
      match_details: () => [
        matchRow({ jobId: 'A', outcome: 'qualified', kind: 'post_role' }),
      ],
    });
    const r = await fetchListPage(supabase, posts('held'), null);
    expect(calls.find((c) => c.fn === 'match_details')!.args.p_outcome).toBe(
      'qualified',
    );
    expect(r.items.map((i) => i.jobId)).toEqual(['A']);
  });

  it('a disqualified blocked-address row reads as qualified and keeps page order', async () => {
    const { supabase, calls } = stub({
      match_list_page: () => [
        { ...page(['A'])[0], blockedAddress: false },
        { ...page(['B'])[0], blockedAddress: true },
        { ...page(['C'])[0], blockedAddress: false },
      ],
      match_details: (args) =>
        (args.p_job_ids as string[]).map((jobId) =>
          matchRow({
            jobId,
            outcome: args.p_outcome as 'qualified' | 'rejected',
            kind: 'post_role',
          }),
        ),
    });
    const r = await fetchListPage(supabase, posts('disqualified'), null);
    const outcomes = calls
      .filter((c) => c.fn === 'match_details')
      .map((c) => [c.args.p_outcome, c.args.p_job_ids]);
    expect(outcomes).toContainEqual(['rejected', ['A', 'C']]);
    expect(outcomes).toContainEqual(['qualified', ['B']]);
    expect(r.items.map((i) => i.jobId)).toEqual(['A', 'B', 'C']);
    expect(r.items.map((i) => i.blockedAddress ?? false)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('a rescue with no match rows becomes a rescue item', async () => {
    const rescue = {
      jobId: 'R',
      kind: 'post_role',
      title: 'Rescued',
      companyName: null,
      postingUrl: null,
      postedAt: hoursAgo(3),
      firstSeenAt: hoursAgo(4),
      profileIds: ['old'],
      decisionStatus: null,
      authorName: 'Ann',
      origin: 'junk',
      coveredJobIds: [],
    };
    const { supabase, calls } = stub({
      match_list_page: () => [
        { ...page(['R'])[0], rescueOrigin: 'junk', profileIds: [P1] },
      ],
      post_rescue_list: () => [rescue],
    });
    const r = await fetchListPage(supabase, posts('matches'), null);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      jobId: 'R',
      rescueOrigin: 'junk',
      profileIds: [P1],
      job: null,
    });
    expect(calls.some((c) => c.fn === 'post_rescue_list')).toBe(true);
  });
  it('a junk page asks post_junk_list only for its own job ids', async () => {
    const junkRow = (jobId: string, hoursOld: number) => ({
      jobId,
      profileIds: [P1],
      verdict: 'not_hiring',
      confidence: 'sure',
      reason: 'looking for a job',
      postingUrl: null,
      postedAt: hoursAgo(hoursOld),
      firstSeenAt: hoursAgo(hoursOld),
      authorName: 'Ann',
      authorUrl: null,
      authorKey: 'ann',
      text: 'Open to work',
    });
    // The server holds more junk than the page lists: only the page's rows come back.
    const all = [junkRow('A', 1), junkRow('X', 2), junkRow('B', 3)];
    const { supabase, calls } = stub({
      match_list_page: () => page(['B', 'A']),
      post_junk_list: (_args, call) => {
        const ids = call.filters.find((f) => f.column === 'jobId')?.values;
        return ids ? all.filter((r) => ids.includes(r.jobId)) : all;
      },
    });
    const r = await fetchListPage(supabase, posts('junk'), null);
    const junk = calls.filter((c) => c.fn === 'post_junk_list');
    expect(junk).toHaveLength(1);
    expect(junk[0].filters).toEqual([{ column: 'jobId', values: ['B', 'A'] }]);
    expect(typeof junk[0].args.p_since).toBe('string');
    // The page's order, not the junk list's.
    expect(r.items.map((i) => i.jobId)).toEqual(['B', 'A']);
  });
});

describe('fetchCounts and fetchSources', () => {
  it('counts per list, zero for a list the scope lacks', async () => {
    const { supabase } = stub({
      match_list_counts: () => [{ list: 'matches', count24h: 2, count7d: 5 }],
    });
    const c = await fetchCounts(supabase, board);
    expect(c.matches).toBe(5);
    expect(c.junk).toBe(0);
    expect(c.held).toBe(0);
  });

  it('counts are the week counts', async () => {
    const { supabase } = stub({
      match_list_counts: () => [{ list: 'matches', count24h: 3, count7d: 9 }],
    });
    expect(await fetchCounts(supabase, board)).toEqual({
      matches: 9,
      held: 0,
      review: 0,
      disqualified: 0,
      junk: 0,
    });
  });

  it('counts the held list', async () => {
    const { supabase } = stub({
      match_list_counts: () => [{ list: 'held', count24h: 3, count7d: 108 }],
    });
    expect((await fetchCounts(supabase, board)).held).toBe(108);
  });

  it('sources are labelled and sorted by label', async () => {
    const { supabase } = stub({
      match_list_sources: () => [{ source: 'INDEED' }, { source: 'ASHBY' }],
    });
    expect(await fetchSources(supabase, board)).toEqual([
      { value: 'ASHBY', label: 'Ashby' },
      { value: 'INDEED', label: 'Indeed' },
    ]);
  });
});
