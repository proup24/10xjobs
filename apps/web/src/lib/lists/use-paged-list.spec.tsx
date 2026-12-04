import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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

import { resetToFirstPage, usePagedList } from './use-paged-list';

const p: ListParams = {
  scope: 'board',
  list: 'matches',
  window: '7d',
  profile: 'all',
  source: 'all',
};

const job = (jobId: string) => ({ jobId }) as never;
const page = (ids: string[], more: boolean): ListPage => ({
  items: [],
  jobs: ids.map(job),
  extras: {},
  failedReasons: {},
  next: more ? { k1: 'a', k2: 'b', jobId: ids[ids.length - 1] } : null,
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

  it('a focus refetch reads one page, not every loaded page', async () => {
    fetchListPage
      .mockResolvedValueOnce(page(ids(0, 20), true))
      .mockResolvedValueOnce(page(ids(20, 10), true));
    const { client, wrapper } = setup(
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
    const { result } = renderHook(() => usePagedList(p), { wrapper });
    await waitFor(() => expect(result.current?.jobs).toHaveLength(20));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.jobs).toHaveLength(30));
    expect(fetchListPage).toHaveBeenCalledTimes(2);

    // Age the data past staleTime, then focus the window.
    const q = client.getQueryCache().find({ queryKey: listKey(p) });
    act(() => {
      q?.setState({ ...q.state, dataUpdatedAt: Date.now() - 60_000 });
    });
    fetchListPage.mockClear();
    fetchListPage.mockResolvedValueOnce(page(ids(200, 20), true));
    const { focusManager } = await import('@tanstack/react-query');
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(result.current.jobs[0].jobId).toBe('J200'));
    expect(fetchListPage).toHaveBeenCalledTimes(1);
    expect(fetchListPage.mock.calls[0][2]).toBeNull();
    expect(result.current.jobs).toHaveLength(20);
  });

  it('resetToFirstPage keeps only the first page and its age', () => {
    const { client } = setup();
    client.setQueryData(listKey(p), {
      pages: [page(['A'], true), page(['B'], false)],
      pageParams: [null, { k1: 'a', k2: 'b', jobId: 'A' }],
    });
    const at = client.getQueryState(listKey(p))?.dataUpdatedAt;
    resetToFirstPage(client, listKey(p));
    const d = client.getQueryData<{ pages: unknown[]; pageParams: unknown[] }>(
      listKey(p),
    );
    expect(d?.pages).toHaveLength(1);
    expect(d?.pageParams).toEqual([null]);
    expect(client.getQueryState(listKey(p))?.dataUpdatedAt).toBe(at);
  });
});
