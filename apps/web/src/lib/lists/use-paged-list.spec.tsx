import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listKey, type ListParams } from './keys';
import type { ListPage } from './fetch';

const fetchListPage = vi.fn();
vi.mock('./fetch', () => ({
  fetchListPage: (...a: unknown[]) => fetchListPage(...a),
}));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({}),
}));

import { usePagedList } from './use-paged-list';

const p: ListParams = {
  scope: 'board',
  list: 'matches',
  window: '7d',
  profile: 'all',
  source: 'all',
  sort: 'recent',
};

const job = (jobId: string) => ({ jobId }) as never;
const page = (ids: string[], more: boolean): ListPage => ({
  items: [],
  jobs: ids.map(job),
  extras: {},
  failedReasons: {},
  next: more ? { tier: 9, k1: 'a', k2: 'b', jobId: ids[ids.length - 1] } : null,
});
const ids = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => `J${from + i}`);

function setup(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <Suspense fallback={null}>{children}</Suspense>
    </QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => fetchListPage.mockReset());

describe('usePagedList', () => {
  it('shows the first 20, then 10 more on loadMore', async () => {
    fetchListPage
      .mockResolvedValueOnce(page(ids(0, 20), true))
      .mockResolvedValueOnce(page(ids(20, 10), true));
    const { wrapper } = setup();
    const { result } = renderHook(() => usePagedList(p), { wrapper });
    await waitFor(() => expect(result.current?.jobs).toHaveLength(20));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.jobs).toHaveLength(30));
    expect(fetchListPage).toHaveBeenCalledTimes(2);
    expect(fetchListPage.mock.calls[1][2]).toEqual({
      tier: 9,
      k1: 'a',
      k2: 'b',
      jobId: 'J19',
    });
  });

  it('stops after a page shorter than its limit, including an empty one', async () => {
    fetchListPage
      .mockResolvedValueOnce(page(ids(0, 20), true))
      .mockResolvedValueOnce(page([], false));
    const { wrapper } = setup();
    const { result } = renderHook(() => usePagedList(p), { wrapper });
    await waitFor(() => expect(result.current?.jobs).toHaveLength(20));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    act(() => result.current.loadMore());
    expect(result.current.jobs).toHaveLength(20);
    expect(fetchListPage).toHaveBeenCalledTimes(2);
  });

  it('drops a job id an earlier page already listed', async () => {
    fetchListPage
      .mockResolvedValueOnce(page(ids(0, 20), true))
      .mockResolvedValueOnce(page(['J19', 'J20', 'J21'], false));
    const { wrapper } = setup();
    const { result } = renderHook(() => usePagedList(p), { wrapper });
    await waitFor(() => expect(result.current?.jobs).toHaveLength(20));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.jobs).toHaveLength(22));
    expect(
      result.current.jobs.map((j) => j.jobId).filter((i) => i === 'J19'),
    ).toHaveLength(1);
  });

  it('a cached list renders at once without suspending, then refetches', async () => {
    const { client, wrapper } = setup(
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 0 } },
      }),
    );
    // A suspense query is never fresher than 1 s: use data a minute old.
    client.setQueryData(
      listKey(p),
      { pages: [page(ids(0, 20), true)], pageParams: [null] },
      { updatedAt: Date.now() - 60_000 },
    );
    fetchListPage.mockResolvedValue(page(ids(100, 20), true));
    const { result } = renderHook(() => usePagedList(p), { wrapper });
    expect(result.current.jobs[0].jobId).toBe('J0');
    await waitFor(() => expect(result.current.jobs[0].jobId).toBe('J100'));
    expect(fetchListPage).toHaveBeenCalledTimes(1);
  });

  /** Loads 20 + 10 rows; page one's next cursor is {a,b,J19}. */
  async function loaded(client?: QueryClient) {
    fetchListPage
      .mockResolvedValueOnce(page(ids(0, 20), true))
      .mockResolvedValueOnce(page(ids(20, 10), true));
    const s = setup(
      client ??
        new QueryClient({
          defaultOptions: {
            queries: {
              retry: false,
              staleTime: 30_000,
              refetchOnWindowFocus: true,
            },
          },
        }),
    );
    const view = renderHook(() => usePagedList(p), { wrapper: s.wrapper });
    await waitFor(() => expect(view.result.current?.jobs).toHaveLength(20));
    act(() => view.result.current.loadMore());
    await waitFor(() => expect(view.result.current.jobs).toHaveLength(30));
    fetchListPage.mockReset();
    return { ...s, ...view };
  }
  const age = (client: QueryClient) => {
    const q = client.getQueryCache().find({ queryKey: listKey(p) });
    act(() => {
      q?.setState({ ...q.state, dataUpdatedAt: Date.now() - 60_000 });
    });
  };

  it('a focus refetch reads one page, not every loaded page', async () => {
    const { client, result } = await loaded();
    age(client);
    fetchListPage.mockResolvedValueOnce(page(ids(200, 20), true));
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(result.current.jobs[0].jobId).toBe('J200'));
    expect(fetchListPage).toHaveBeenCalledTimes(1);
    expect(fetchListPage.mock.calls[0][2]).toBeNull();
  });

  it('a remount refetch reads one page', async () => {
    const { client, wrapper } = await loaded();
    age(client);
    fetchListPage.mockResolvedValueOnce(page(ids(200, 20), true));
    const again = renderHook(() => usePagedList(p), { wrapper });
    expect(again.result.current.jobs).toHaveLength(30);
    await waitFor(() => expect(fetchListPage).toHaveBeenCalledTimes(1));
    expect(fetchListPage.mock.calls[0][2]).toBeNull();
  });

  it('an invalidation refetches one page, not every loaded page', async () => {
    const { client, result } = await loaded();
    fetchListPage.mockResolvedValueOnce(page(ids(200, 20), true));
    await act(() => client.invalidateQueries({ queryKey: listKey(p) }));
    expect(fetchListPage).toHaveBeenCalledTimes(1);
    expect(fetchListPage.mock.calls[0][2]).toBeNull();
    await waitFor(() => expect(result.current.jobs[0].jobId).toBe('J200'));
  });

  it('a refetch whose first page is unchanged keeps the later pages', async () => {
    const { client, result } = await loaded();
    fetchListPage.mockResolvedValueOnce(page(ids(0, 20), true));
    await act(() => client.invalidateQueries({ queryKey: listKey(p) }));
    expect(fetchListPage).toHaveBeenCalledTimes(1);
    expect(result.current.jobs).toHaveLength(30);
    expect(result.current.jobs[29].jobId).toBe('J29');
  });

  it('a refetch whose first page changed keeps only the fresh first page', async () => {
    const { client, result } = await loaded();
    fetchListPage.mockResolvedValueOnce(page(['N0', ...ids(0, 19)], true));
    await act(() => client.invalidateQueries({ queryKey: listKey(p) }));
    await waitFor(() => expect(result.current.jobs[0].jobId).toBe('N0'));
    expect(result.current.jobs).toHaveLength(20);
  });

  it('rows stay on screen while the refetch is in flight', async () => {
    const { client, result } = await loaded();
    let release: (v: ListPage) => void = () => undefined;
    fetchListPage.mockReturnValueOnce(new Promise((r) => (release = r)));
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = client.invalidateQueries({ queryKey: listKey(p) });
    });
    await waitFor(() => expect(fetchListPage).toHaveBeenCalledTimes(1));
    expect(result.current.jobs).toHaveLength(30);
    await act(async () => {
      release(page(ids(0, 20), true));
      await done;
    });
    expect(result.current.jobs).toHaveLength(30);
  });

  it('exposes fetching during a background refetch', async () => {
    const { client, result } = await loaded();
    expect(result.current.fetching).toBe(false);
    let release: (v: ListPage) => void = () => undefined;
    fetchListPage.mockReturnValueOnce(new Promise((r) => (release = r)));
    act(() => {
      void client.invalidateQueries({ queryKey: listKey(p) });
    });
    await waitFor(() => expect(result.current.fetching).toBe(true));
    expect(result.current.loadingMore).toBe(false);
    await act(async () => release(page(ids(0, 20), true)));
    await waitFor(() => expect(result.current.fetching).toBe(false));
  });

  it('loadMore does nothing while a refetch is running', async () => {
    const { client, result } = await loaded();
    fetchListPage.mockReturnValueOnce(new Promise(() => undefined));
    act(() => {
      void client.invalidateQueries({ queryKey: listKey(p) });
    });
    await waitFor(() => expect(fetchListPage).toHaveBeenCalledTimes(1));
    act(() => result.current.loadMore());
    expect(fetchListPage).toHaveBeenCalledTimes(1);
  });
});
