'use client';

import {
  useQueryClient,
  useSuspenseInfiniteQuery,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { MatchedJob } from '@/lib/matches/group';
import type { PostListItem } from '@/lib/posts/load';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { fetchListPage, type ListPage } from './fetch';
import { listKey, type Cursor, type ListParams } from './keys';

const STALE_MS = 30_000;

type Pages = InfiniteData<ListPage, Cursor | null>;

/**
 * Cuts a cached infinite list to its first page, keeping the data's age.
 *
 * Each page call recomputes the whole list on the server, and TanStack v5 has no `refetchPage`:
 * a refetch of an infinite query walks every cached page again. So before an invalidation or a
 * focus refetch the cache is trimmed to page one, and the refetch then reads exactly one page;
 * later pages load again on scroll. `updatedAt` is kept so the trim does not make stale data fresh.
 */
export function resetToFirstPage(qc: QueryClient, key: QueryKey): void {
  const state = qc.getQueryState<Pages>(key);
  const data = state?.data;
  if (!data || data.pages.length <= 1) return;
  qc.setQueryData<Pages>(
    key,
    { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
    { updatedAt: state.dataUpdatedAt },
  );
}

export type PagedList = {
  items: PostListItem[];
  jobs: MatchedJob[];
  extras: ListPage['extras'];
  failedReasons: ListPage['failedReasons'];
  hasMore: boolean;
  loadMore: () => void;
  loadingMore: boolean;
};

/** One list, read one keyset page at a time. Suspends until the first page (or the cache) is there. */
export function usePagedList(p: ListParams): PagedList {
  const qc = useQueryClient();
  const [supabase] = useState(createSupabaseBrowserClient);
  const key = listKey(p);
  const q = useSuspenseInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => fetchListPage(supabase, p, pageParam),
    initialPageParam: null as Cursor | null,
    getNextPageParam: (last) => last.next ?? undefined,
    // Focus: a stale list refetches its first page only (see resetToFirstPage).
    refetchOnWindowFocus: (query) => {
      if (!query.isStaleByTime(STALE_MS)) return false;
      resetToFirstPage(qc, query.queryKey);
      return true;
    },
  });

  const { pages } = q.data;
  const flat = useMemo(() => {
    const seen = new Set<string>();
    const items: PostListItem[] = [];
    const jobs: MatchedJob[] = [];
    const extras: ListPage['extras'] = {};
    const failedReasons: ListPage['failedReasons'] = {};
    for (const pg of pages) {
      for (const it of pg.items) {
        if (seen.has(it.jobId)) continue;
        seen.add(it.jobId);
        items.push(it);
      }
      for (const j of pg.jobs) {
        if (seen.has(j.jobId)) continue;
        seen.add(j.jobId);
        jobs.push(j);
      }
      Object.assign(extras, pg.extras);
      Object.assign(failedReasons, pg.failedReasons);
    }
    return { items, jobs, extras, failedReasons };
  }, [pages]);

  return {
    ...flat,
    hasMore: q.hasNextPage,
    loadMore: () => {
      if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
    },
    loadingMore: q.isFetchingNextPage,
  };
}
