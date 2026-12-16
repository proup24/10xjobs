import {
  QueryClient,
  QueryClientProvider,
  type InfiniteData,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchedJob } from '@/lib/matches/group';
import type { PostListItem } from '@/lib/posts/load';
import type { AppPage, DecisionRow, ListPage } from './fetch';
import {
  appCountsKey,
  appsKey,
  countsKey,
  decidedJobKey,
  listKey,
  type Cursor,
  type ListName,
  type ListParams,
} from './keys';

const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ rpc }),
}));

import {
  dropJob,
  editAppJob,
  invalidateAfterDecision,
  removeJob,
  setViewed,
} from './cache-edits';
import { usePagedList } from './use-paged-list';

type Pages = InfiniteData<ListPage, Cursor | null>;
type Counts = Record<ListName, { '24h': number; '7d': number }>;

const HOUR = 3600_000;
const posts: ListParams = {
  scope: 'posts',
  list: 'matches',
  window: '7d',
  profile: 'all',
  source: 'all',
  sort: 'recent',
};
const board: ListParams = { ...posts, scope: 'board' };

const item = (jobId: string, hoursOld: number): PostListItem =>
  ({
    jobId,
    postedAt: new Date(Date.now() - hoursOld * HOUR),
    firstSeenAt: new Date(Date.now() - hoursOld * HOUR),
    job: { jobId, viewed: false } as MatchedJob,
  }) as PostListItem;
const job = (jobId: string, hoursOld = 1): MatchedJob =>
  ({
    jobId,
    viewed: false,
    postedAt: new Date(Date.now() - hoursOld * HOUR),
  }) as MatchedJob;
const page = (
  over: Partial<ListPage>,
  next: Cursor | null = null,
): ListPage => ({
  items: [],
  jobs: [],
  extras: {},
  failedReasons: {},
  next,
  ...over,
});
const cursor = (jobId: string): Cursor => ({
  tier: 9,
  k1: 'a',
  k2: 'b',
  jobId,
});
const counts = (matches: { '24h': number; '7d': number }): Counts => ({
  matches,
  held: { '24h': 7, '7d': 8 },
  review: { '24h': 1, '7d': 2 },
  disqualified: { '24h': 3, '7d': 4 },
  junk: { '24h': 5, '7d': 6 },
});

/** Two posts pages: A (2 h), B (30 h) | C (3 h), D (50 h); counts 24h 2, 7d 4. */
function seeded() {
  const qc = new QueryClient();
  const pages: Pages = {
    pages: [
      page({ items: [item('A', 2), item('B', 30)] }, cursor('B')),
      page({ items: [item('C', 3), item('D', 50)] }),
    ],
    pageParams: [null, cursor('B')],
  };
  qc.setQueryData(listKey(posts), pages);
  qc.setQueryData(countsKey(posts), counts({ '24h': 2, '7d': 4 }));
  return { qc, pages };
}
const ids = (qc: QueryClient, p = posts) =>
  qc
    .getQueryData<Pages>(listKey(p))
    ?.pages.map((pg) => [...pg.items, ...pg.jobs].map((x) => x.jobId));
const countsOf = (qc: QueryClient, p = posts) =>
  qc.getQueryData<Counts>(countsKey(p))?.matches;

describe('removeJob', () => {
  it('removeJob takes the job out of whichever page holds it', () => {
    const { qc } = seeded();
    removeJob(qc, posts, 'C');
    expect(ids(qc)).toEqual([['A', 'B'], ['D']]);
    removeJob(qc, posts, 'A');
    expect(ids(qc)).toEqual([['B'], ['D']]);
    // Board pages hold jobs, not items.
    qc.setQueryData(listKey(board), {
      pages: [page({ jobs: [job('X'), job('Y')] }, cursor('Y'))],
      pageParams: [null],
    });
    removeJob(qc, board, 'Y');
    expect(ids(qc, board)).toEqual([['X']]);
  });

  it('keeps the page cursors, so the next page still continues from the same place', () => {
    const { qc } = seeded();
    removeJob(qc, posts, 'B');
    const data = qc.getQueryData<Pages>(listKey(posts));
    expect(data?.pages[0].next).toEqual(cursor('B'));
    expect(data?.pageParams).toEqual([null, cursor('B')]);
  });

  it('removeJob lowers the counts by one', () => {
    const { qc } = seeded();
    // The 7d page holds only jobs older than 24 hours: only the 7d count lowers, whatever the time.
    removeJob(qc, posts, 'C');
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 3 });
    removeJob(qc, posts, 'D');
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 2 });
    // Other lists' counts stay.
    expect(qc.getQueryData<Counts>(countsKey(posts))?.review).toEqual({
      '24h': 1,
      '7d': 2,
    });
  });

  it('on the 24h window a job within 24 hours lowers both counts', () => {
    const qc = new QueryClient();
    const p24: ListParams = { ...posts, window: '24h' };
    qc.setQueryData(listKey(p24), {
      pages: [page({ items: [item('R', 2)] })],
      pageParams: [null],
    });
    qc.setQueryData(countsKey(p24), counts({ '24h': 1, '7d': 1 }));
    removeJob(qc, p24, 'R');
    expect(countsOf(qc, p24)).toEqual({ '24h': 0, '7d': 0 });
  });

  it('on the 24h window the job counts in 24h whatever its date', () => {
    const qc = new QueryClient();
    const p24: ListParams = { ...posts, window: '24h', sort: 'top' };
    qc.setQueryData(listKey(p24), {
      pages: [page({ items: [item('R', 200)] })],
      pageParams: [null],
    });
    qc.setQueryData(countsKey(p24), counts({ '24h': 1, '7d': 1 }));
    removeJob(qc, p24, 'R');
    expect(countsOf(qc, p24)).toEqual({ '24h': 0, '7d': 0 });
  });

  it('a job held only in a 7d page does not lower 24h, even with a time inside 24 hours', () => {
    const qc = new QueryClient();
    qc.setQueryData(listKey(posts), {
      pages: [page({ items: [item('S', 2)] })],
      pageParams: [null],
    });
    qc.setQueryData(countsKey(posts), counts({ '24h': 3, '7d': 5 }));
    removeJob(qc, posts, 'S');
    expect(countsOf(qc)).toEqual({ '24h': 3, '7d': 4 });
  });

  it('a job older than 24 hours on the 7d window lowers only the 7d count', () => {
    const qc = new QueryClient();
    qc.setQueryData(listKey(posts), {
      pages: [page({ items: [item('O', 50)] })],
      pageParams: [null],
    });
    qc.setQueryData(countsKey(posts), counts({ '24h': 3, '7d': 5 }));
    removeJob(qc, posts, 'O');
    expect(countsOf(qc)).toEqual({ '24h': 3, '7d': 4 });
  });

  it('removeJob takes the job out of both sorts and both windows, lowering counts once', () => {
    const qc = new QueryClient();
    const recent: ListParams = { ...posts, window: '24h' };
    const top: ListParams = { ...recent, sort: 'top' };
    for (const p of [recent, top])
      qc.setQueryData(listKey(p), {
        pages: [page({ items: [item('A', 2), item('B', 3)] })],
        pageParams: [null],
      });
    qc.setQueryData(countsKey(posts), counts({ '24h': 3, '7d': 5 }));
    const undo = removeJob(qc, recent, 'A');
    expect(ids(qc, recent)).toEqual([['B']]);
    expect(ids(qc, top)).toEqual([['B']]);
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 4 });
    undo();
    expect(ids(qc, recent)).toEqual([['A', 'B']]);
    expect(ids(qc, top)).toEqual([['A', 'B']]);
    expect(countsOf(qc)).toEqual({ '24h': 3, '7d': 5 });
  });

  it('Junk counts 24h by first seen', () => {
    const qc = new QueryClient();
    const junk: ListParams = { ...posts, list: 'junk', window: '24h' };
    const it = { ...item('J', 2), postedAt: new Date(Date.now() - 90 * HOUR) };
    qc.setQueryData(listKey(junk), {
      pages: [page({ items: [it] })],
      pageParams: [null],
    });
    qc.setQueryData(countsKey(junk), {
      ...counts({ '24h': 0, '7d': 0 }),
      junk: { '24h': 1, '7d': 1 },
    });
    removeJob(qc, junk, 'J');
    expect(qc.getQueryData<Counts>(countsKey(junk))?.junk).toEqual({
      '24h': 0,
      '7d': 0,
    });
  });

  it('also takes the job out of the same list in the other window', () => {
    const { qc } = seeded();
    const p24: ListParams = { ...posts, window: '24h' };
    qc.setQueryData(listKey(p24), {
      pages: [page({ items: [item('A', 2), item('C', 3)] })],
      pageParams: [null],
    });
    removeJob(qc, posts, 'C');
    expect(ids(qc, p24)).toEqual([['A']]);
  });

  it('changes nothing when the job is not in the cached list', () => {
    const { qc, pages } = seeded();
    removeJob(qc, posts, 'Z');
    expect(qc.getQueryData(listKey(posts))).toBe(pages);
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 4 });
  });

  it('the undo restores pages and counts', () => {
    const { qc, pages } = seeded();
    const p24: ListParams = { ...posts, window: '24h' };
    const pages24 = {
      pages: [page({ items: [item('C', 3)] })],
      pageParams: [null],
    };
    qc.setQueryData(listKey(p24), pages24);
    const before = qc.getQueryState(listKey(posts))?.dataUpdatedAt;
    const undo = removeJob(qc, posts, 'C');
    undo();
    expect(qc.getQueryData(listKey(posts))).toEqual(pages);
    expect(ids(qc)).toEqual([
      ['A', 'B'],
      ['C', 'D'],
    ]);
    expect(qc.getQueryData(listKey(p24))).toEqual(pages24);
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 4 });
    // The restored list is not made fresher than it was.
    expect(qc.getQueryState(listKey(posts))?.dataUpdatedAt).toBe(before);
  });

  it('undo after a second removal brings back only the first job', () => {
    const { qc } = seeded();
    const undoC = removeJob(qc, posts, 'C');
    removeJob(qc, posts, 'D');
    expect(ids(qc)).toEqual([['A', 'B'], []]);
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 2 });
    undoC();
    expect(ids(qc)).toEqual([['A', 'B'], ['C']]);
    // C counted in 7d only; D's removal stays counted.
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 3 });
    // A second call does nothing.
    undoC();
    expect(ids(qc)).toEqual([['A', 'B'], ['C']]);
    expect(countsOf(qc)).toEqual({ '24h': 2, '7d': 3 });
  });

  it('the undo keeps what changed since: a fresh page one and fresh counts stay', () => {
    const { qc } = seeded();
    const undoC = removeJob(qc, posts, 'C');
    const fresh = page({ items: [item('N', 1), item('A', 2)] }, cursor('A'));
    qc.setQueryData<Pages>(listKey(posts), (d) =>
      d ? { ...d, pages: [fresh, ...d.pages.slice(1)] } : d,
    );
    qc.setQueryData(countsKey(posts), counts({ '24h': 7, '7d': 9 }));
    undoC();
    expect(ids(qc)).toEqual([
      ['N', 'A'],
      ['C', 'D'],
    ]);
    expect(countsOf(qc)).toEqual({ '24h': 7, '7d': 10 });
  });

  it('the undo puts the job at the end of a shorter page, skips a page that is gone, and never doubles it', () => {
    const { qc } = seeded();
    const undoD = removeJob(qc, posts, 'D');
    qc.setQueryData<Pages>(listKey(posts), (d) =>
      d ? { ...d, pages: [d.pages[0], { ...d.pages[1], items: [] }] } : d,
    );
    undoD();
    expect(ids(qc)).toEqual([['A', 'B'], ['D']]);

    const undoB = removeJob(qc, posts, 'B');
    qc.setQueryData<Pages>(listKey(posts), (d) =>
      d ? { ...d, pages: [page({ items: [item('B', 30)] })] } : d,
    );
    undoB();
    expect(ids(qc)).toEqual([['B']]);

    const undoGone = removeJob(qc, posts, 'B');
    qc.setQueryData<Pages>(listKey(posts), (d) =>
      d ? { ...d, pages: [] } : d,
    );
    undoGone();
    expect(ids(qc)).toEqual([]);
  });
});

describe('setViewed', () => {
  it('setViewed marks the job in every cached page', () => {
    const qc = new QueryClient();
    qc.setQueryData(listKey(posts), {
      pages: [page({ items: [item('A', 1)] }), page({ items: [item('B', 1)] })],
      pageParams: [null, cursor('A')],
    });
    const review: ListParams = { ...posts, list: 'review', window: '24h' };
    qc.setQueryData(listKey(review), {
      pages: [page({ items: [item('B', 1)] })],
      pageParams: [null],
    });
    qc.setQueryData(listKey(board), {
      pages: [page({ jobs: [job('B')] })],
      pageParams: [null],
    });
    setViewed(qc, 'posts', 'B');
    const viewed = (p: ListParams) =>
      qc
        .getQueryData<Pages>(listKey(p))
        ?.pages.flatMap((pg) => [
          ...pg.items.map((i) => [i.jobId, i.job?.viewed]),
          ...pg.jobs.map((j) => [j.jobId, j.viewed]),
        ]);
    expect(viewed(posts)).toEqual([
      ['A', false],
      ['B', true],
    ]);
    expect(viewed(review)).toEqual([['B', true]]);
    // Another scope is left alone.
    expect(viewed(board)).toEqual([['B', false]]);
    setViewed(qc, 'board', 'B');
    expect(viewed(board)).toEqual([['B', true]]);
  });
});

describe('listing scopes', () => {
  const indeed: ListParams = { ...board, scope: 'indeed' };
  it('viewed marks the job in both listing scopes', () => {
    const qc = new QueryClient();
    for (const p of [board, indeed, posts])
      qc.setQueryData(listKey(p), {
        pages: [page({ jobs: [job('B')], items: [item('B', 1)] })],
        pageParams: [null],
      });
    setViewed(qc, 'indeed', 'B');
    const viewed = (p: ListParams) =>
      qc.getQueryData<Pages>(listKey(p))?.pages[0].jobs[0].viewed;
    expect(viewed(board)).toBe(true);
    expect(viewed(indeed)).toBe(true);
    expect(viewed(posts)).toBe(false);
  });

  it('a decision on a listing scope drops the job from the other one, and the undo restores both', () => {
    const qc = new QueryClient();
    for (const p of [board, indeed, posts])
      qc.setQueryData(listKey(p), {
        pages: [page({ jobs: [job('A'), job('X')] })],
        pageParams: [null],
      });
    const ids = (p: ListParams) =>
      qc.getQueryData<Pages>(listKey(p))?.pages[0].jobs.map((j) => j.jobId);
    const undo = dropJob(qc, 'board', 'X', ['matches']);
    expect(ids(board)).toEqual(['A']);
    expect(ids(indeed)).toEqual(['A']);
    expect(ids(posts)).toEqual(['A', 'X']);
    undo();
    expect(ids(board)).toEqual(['A', 'X']);
    expect(ids(indeed)).toEqual(['A', 'X']);
  });

  it('the invalidation and the detail drop cover both listing scopes, not posts', async () => {
    const qc = new QueryClient();
    const keys = [
      listKey(board),
      listKey(indeed),
      listKey(posts),
      ['job', 'board', 'J1'],
      ['job', 'indeed', 'J1'],
      ['job', 'posts', 'J1'],
    ];
    for (const k of keys) qc.setQueryData(k, {});
    await invalidateAfterDecision(qc, 'indeed', 'J1');
    const inv = (k: readonly unknown[]) => qc.getQueryState(k)?.isInvalidated;
    expect(keys.map(inv)).toEqual([true, true, false, true, true, false]);
    await invalidateAfterDecision(qc, 'board', 'J1', { left: true });
    expect(keys.map((k) => qc.getQueryState(k) !== undefined)).toEqual([
      true,
      true,
      true,
      false,
      false,
      true,
    ]);
  });
});

describe('invalidateAfterDecision', () => {
  beforeEach(() => rpc.mockReset());

  it('invalidates the scope lists, counts and job, and the Applications keys, in one call', async () => {
    const qc = new QueryClient();
    const keys = [
      ['list', 'posts', 'matches', '7d', 'all', 'all'],
      ['list', 'posts', 'junk', '24h', 'p1', 'all'],
      ['counts', 'posts', 'all', 'all'],
      ['job', 'posts', 'J1'],
      ['apps', 'applied'],
      ['appCounts'],
      ['list', 'board', 'matches', '7d', 'all', 'all'],
      ['counts', 'board', 'all', 'all'],
      ['job', 'posts', 'J2'],
      ['sources', 'posts', 'matches', 'all'],
    ];
    for (const k of keys) qc.setQueryData(k, 1);
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await invalidateAfterDecision(qc, 'posts', 'J1');
    expect(spy).toHaveBeenCalledTimes(1);
    const stale = keys.filter((k) => qc.getQueryState(k)?.isInvalidated);
    expect(stale).toEqual(keys.slice(0, 6));
  });

  it('an invalidation after a decision includes the decided-job keys', async () => {
    for (const left of [false, true]) {
      const qc = new QueryClient();
      // Which copy of a linked group holds the decision may change with any decision.
      qc.setQueryData(decidedJobKey('J1'), 'J1');
      qc.setQueryData(decidedJobKey('J9'), 'J9');
      await invalidateAfterDecision(qc, 'board', 'J1', { left });
      expect(qc.getQueryState(decidedJobKey('J1'))?.isInvalidated).toBe(true);
      expect(qc.getQueryState(decidedJobKey('J9'))?.isInvalidated).toBe(true);
    }
  });

  it('with left, drops the job detail instead of invalidating it', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['job', 'posts', 'J1'], 1);
    qc.setQueryData(['job', 'posts', 'J2'], 1);
    qc.setQueryData(['list', 'posts', 'matches', '7d', 'all', 'all'], 1);
    await invalidateAfterDecision(qc, 'posts', 'J1', { left: true });
    expect(qc.getQueryState(['job', 'posts', 'J1'])).toBeUndefined();
    expect(qc.getQueryState(['job', 'posts', 'J2'])?.isInvalidated).toBe(false);
    expect(
      qc.getQueryState(['list', 'posts', 'matches', '7d', 'all', 'all'])
        ?.isInvalidated,
    ).toBe(true);
  });

  /** Same mechanism as use-paged-list.spec's test of this name, through invalidateAfterDecision. */
  it('an invalidation refetches one page, not every loaded page', async () => {
    const rows = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        jobId: `J${from + i}`,
        k1: 'a',
        k2: 'b',
      }));
    let served = 0;
    rpc.mockImplementation(
      async (fn: string, args: { p_limit: number; p_after_job: string }) => {
        if (fn !== 'match_list_page') return { data: [], error: null };
        const from = served;
        served += args.p_limit;
        return { data: rows(from, args.p_limit), error: null };
      },
    );
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(Suspense, { fallback: null }, children),
      );
    const { result } = renderHook(() => usePagedList(board), { wrapper });
    await waitFor(() => expect(result.current?.hasMore).toBe(true));
    const pageCalls = () =>
      rpc.mock.calls.filter(([fn]) => fn === 'match_list_page').length;
    for (const loaded of [2, 3]) {
      act(() => result.current.loadMore());
      await waitFor(() => expect(pageCalls()).toBe(loaded));
      await waitFor(() => expect(result.current.fetching).toBe(false));
    }
    expect(qc.getQueryData<Pages>(listKey(board))?.pages).toHaveLength(3);
    rpc.mockClear();
    await act(() => invalidateAfterDecision(qc, 'board', 'J1'));
    expect(pageCalls()).toBe(1);
    expect(
      rpc.mock.calls.find(([fn]) => fn === 'match_list_page')?.[1],
    ).toMatchObject({ p_after_job: null, p_limit: 20 });
  });
});

describe('dropJob', () => {
  const pages = (ids: string[]): Pages => ({
    pages: [page({ items: ids.map((id) => item(id, 2)) })],
    pageParams: [null],
  });
  const ids = (qc: QueryClient, p: ListParams) =>
    qc
      .getQueryData<Pages>(listKey(p))
      ?.pages.flatMap((pg) => pg.items.map((i) => i.jobId));

  it('takes the job out of every cached window and profile of the lists named, with their counts, and leaves the others', () => {
    const qc = new QueryClient();
    const disq = { ...posts, list: 'disqualified' as const };
    const keys: ListParams[] = [
      { ...disq, window: '24h' },
      { ...disq, window: '7d' },
      { ...disq, profile: 'p1' },
      { ...posts, list: 'junk' },
      { ...posts, list: 'held' },
      { ...posts, list: 'matches' },
      { ...board, list: 'review' },
    ];
    for (const p of keys) qc.setQueryData(listKey(p), pages(['A', 'X']));
    const counts = {
      matches: { '24h': 2, '7d': 2 },
      held: { '24h': 2, '7d': 2 },
      review: { '24h': 2, '7d': 2 },
      disqualified: { '24h': 2, '7d': 2 },
      junk: { '24h': 2, '7d': 2 },
    };
    qc.setQueryData(countsKey(posts), counts);
    qc.setQueryData(countsKey({ ...posts, profile: 'p1' }), counts);
    dropJob(qc, 'posts', 'X', ['review', 'disqualified', 'junk', 'held']);
    for (const p of keys.slice(0, 5)) expect(ids(qc, p)).toEqual(['A']);
    expect(ids(qc, keys[5])).toEqual(['A', 'X']);
    expect(ids(qc, keys[6])).toEqual(['A', 'X']);
    const all = qc.getQueryData<Counts>(countsKey(posts));
    expect(all?.disqualified).toEqual({ '24h': 1, '7d': 1 });
    expect(all?.junk).toEqual({ '24h': 2, '7d': 1 });
    expect(all?.matches).toEqual({ '24h': 2, '7d': 2 });
    expect(
      qc.getQueryData<Counts>(countsKey({ ...posts, profile: 'p1' }))
        ?.disqualified,
    ).toEqual({ '24h': 2, '7d': 1 });
  });

  it('takes the job out of the top and recent entries of one list, lowering counts once', () => {
    const qc = new QueryClient();
    const recent: ListParams = { ...posts, window: '24h' };
    const top: ListParams = { ...recent, sort: 'top' };
    for (const p of [recent, top])
      qc.setQueryData(listKey(p), pages(['A', 'X']));
    qc.setQueryData(countsKey(posts), {
      matches: { '24h': 2, '7d': 2 },
      held: { '24h': 0, '7d': 0 },
      review: { '24h': 0, '7d': 0 },
      disqualified: { '24h': 0, '7d': 0 },
      junk: { '24h': 0, '7d': 0 },
    });
    dropJob(qc, 'posts', 'X', ['matches']);
    expect(ids(qc, recent)).toEqual(['A']);
    expect(ids(qc, top)).toEqual(['A']);
    expect(qc.getQueryData<Counts>(countsKey(posts))?.matches).toEqual({
      '24h': 1,
      '7d': 1,
    });
  });

  it('its undo puts the job back in every list it left, with the counts', () => {
    const qc = new QueryClient();
    const keys: ListParams[] = [
      { ...posts, list: 'matches' },
      { ...posts, list: 'review', profile: 'p1' },
      { ...posts, list: 'matches', window: '24h', profile: 'p1' },
    ];
    for (const p of keys) qc.setQueryData(listKey(p), pages(['A', 'X']));
    const counts = {
      matches: { '24h': 2, '7d': 2 },
      held: { '24h': 2, '7d': 2 },
      review: { '24h': 2, '7d': 2 },
      disqualified: { '24h': 0, '7d': 0 },
      junk: { '24h': 0, '7d': 0 },
    };
    qc.setQueryData(countsKey(posts), counts);
    qc.setQueryData(countsKey({ ...posts, profile: 'p1' }), counts);
    const undo = dropJob(qc, 'posts', 'X', ['matches', 'review']);
    for (const p of keys) expect(ids(qc, p)).toEqual(['A']);
    undo();
    for (const p of keys) expect(ids(qc, p)).toEqual(['A', 'X']);
    expect(qc.getQueryData(countsKey(posts))).toEqual(counts);
    expect(qc.getQueryData(countsKey({ ...posts, profile: 'p1' }))).toEqual(
      counts,
    );
  });
});

describe('Applications', () => {
  const row = (jobId: string, status = 'applied') =>
    ({ jobId, status, reason: null, note: null }) as unknown as DecisionRow;
  const appPage = (rows: DecisionRow[], next: AppPage['next'] = null) => ({
    rows,
    emails: Object.fromEntries(
      rows.map((r) => [r.jobId, { maybeSent: false }]),
    ),
    next,
  });
  const ids = (qc: QueryClient, status: 'applied' | 'dismissed' | 'expired') =>
    qc
      .getQueryData<InfiniteData<AppPage>>(appsKey(status))
      ?.pages.map((pg) => pg.rows.map((r) => r.jobId));
  function seededApps() {
    const qc = new QueryClient();
    qc.setQueryData(appsKey('applied'), {
      pages: [
        appPage([row('A'), row('B')], { at: 't', jobId: 'B' }),
        appPage([row('C')]),
      ],
      pageParams: [null, { at: 't', jobId: 'B' }],
    });
    qc.setQueryData(appsKey('dismissed'), {
      pages: [appPage([row('D', 'dismissed')])],
      pageParams: [null],
    });
    qc.setQueryData(appCountsKey(), { applied: 3, dismissed: 1, expired: 0 });
    return qc;
  }

  it('a move takes the job out of its status, puts it first in the new one and moves the counts; undo puts back exactly that', () => {
    const qc = seededApps();
    const undo = editAppJob(qc, row('C'), row('C', 'dismissed'));
    expect(ids(qc, 'applied')).toEqual([['A', 'B'], []]);
    expect(ids(qc, 'dismissed')).toEqual([['C', 'D']]);
    expect(
      qc.getQueryData<InfiniteData<AppPage>>(appsKey('dismissed'))?.pages[0]
        .emails.C,
    ).toEqual({ maybeSent: false });
    expect(qc.getQueryData(appCountsKey())).toEqual({
      applied: 2,
      dismissed: 2,
      expired: 0,
    });
    // Another edit meanwhile is kept.
    editAppJob(qc, row('A'), null);
    undo();
    expect(ids(qc, 'applied')).toEqual([['B'], ['C']]);
    expect(ids(qc, 'dismissed')).toEqual([['D']]);
    expect(qc.getQueryData(appCountsKey())).toEqual({
      applied: 2,
      dismissed: 1,
      expired: 0,
    });
  });

  it('the same status changes the row in place', () => {
    const qc = seededApps();
    const after = { ...row('D', 'dismissed'), reason: 'salary' } as DecisionRow;
    const undo = editAppJob(qc, row('D', 'dismissed'), after);
    const first = () =>
      qc.getQueryData<InfiniteData<AppPage>>(appsKey('dismissed'))?.pages[0]
        .rows[0];
    expect(first()?.reason).toBe('salary');
    expect(qc.getQueryData(appCountsKey())).toMatchObject({ dismissed: 1 });
    undo();
    expect(first()?.reason).toBeNull();
  });

  it('a decision from Applications invalidates every scope and drops every detail of the job when it left', async () => {
    const qc = new QueryClient();
    const keys = [
      listKey(board),
      listKey(posts),
      countsKey(posts),
      ['job', 'applications', 'J1'],
      ['job', 'posts', 'J1'],
      ['apps', 'applied'],
      ['appCounts'],
    ];
    for (const k of keys) qc.setQueryData(k, 1);
    await invalidateAfterDecision(qc, 'applications', 'J1');
    expect(keys.every((k) => qc.getQueryState(k)?.isInvalidated)).toBe(true);
    await invalidateAfterDecision(qc, 'applications', 'J1', { left: true });
    expect(qc.getQueryState(['job', 'applications', 'J1'])).toBeUndefined();
    expect(qc.getQueryState(['job', 'posts', 'J1'])).toBeUndefined();
  });

  it('viewed from Applications marks the job in every cached list', () => {
    const qc = new QueryClient();
    for (const p of [board, posts])
      qc.setQueryData(listKey(p), {
        pages: [page({ jobs: [job('B')] })],
        pageParams: [null],
      });
    setViewed(qc, 'applications', 'B');
    for (const p of [board, posts])
      expect(qc.getQueryData<Pages>(listKey(p))?.pages[0].jobs[0].viewed).toBe(
        true,
      );
  });

  it("a Matches or posts decision also invalidates the job's Applications detail", async () => {
    for (const scope of ['board', 'indeed', 'posts'] as const) {
      const qc = new QueryClient();
      qc.setQueryData(['job', 'applications', 'J1'], 1);
      qc.setQueryData(['job', 'applications', 'J2'], 1);
      await invalidateAfterDecision(qc, scope, 'J1');
      expect(
        qc.getQueryState(['job', 'applications', 'J1'])?.isInvalidated,
      ).toBe(true);
      expect(
        qc.getQueryState(['job', 'applications', 'J2'])?.isInvalidated,
      ).toBe(false);
    }
  });
});
