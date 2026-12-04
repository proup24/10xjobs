'use client';

import {
  replaceEqualDeep,
  useSuspenseInfiniteQuery,
  type InfiniteData,
} from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { MatchedJob } from '@/lib/matches/group';
import type { PostListItem } from '@/lib/posts/load';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { fetchListPage, type ListPage } from './fetch';
import { listKey, type Cursor, type ListParams } from './keys';

const ONE_PAGE: object = { pages: 1 };

type Pages = InfiniteData<ListPage, Cursor | null>;

/**
 * Keeps the later pages across a one-page refetch while page one's `next` cursor is unchanged
 * (nothing was inserted before the old page boundary), so scroll stays and there is no gap.
 * Otherwise the fresh first page stands alone and the later pages load again on scroll.
 */
export function keepLaterPages(
  old: unknown,
  next: unknown,
): InfiniteData<ListPage, Cursor | null> {
  const o = old as Pages | undefined;
  const n = next as Pages;
  if (o && n.pages.length === 1 && o.pages.length > 1) {
    const a = o.pages[0].next;
    const b = n.pages[0].next;
    if (a && b && a.k1 === b.k1 && a.k2 === b.k2 && a.jobId === b.jobId) {
      return {
        pages: [n.pages[0], ...o.pages.slice(1)],
        pageParams: o.pageParams,
      };
    }
  }
  return replaceEqualDeep(o, n) as Pages;
}

export type PagedList = {
  items: PostListItem[];
  jobs: MatchedJob[];
  extras: ListPage['extras'];
  failedReasons: ListPage['failedReasons'];
  hasMore: boolean;
  loadMore: () => void;
  loadingMore: boolean;
  /** Any fetch is running, a background refetch included. */
  fetching: boolean;
};

/** One list, read one keyset page at a time. Suspends until the first page (or the cache) is there. */
export function usePagedList(p: ListParams): PagedList {
  const [supabase] = useState(createSupabaseBrowserClient);
  const key = listKey(p);
  const q = useSuspenseInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => fetchListPage(supabase, p, pageParam),
    initialPageParam: null as Cursor | null,
    getNextPageParam: (last) => last.next ?? undefined,
    // Every refetch (focus, remount, invalidation) reads page one only: each page call recomputes
    // the whole list on the server. `pages` is missing from the observer
    // option types but Query.fetch reads it (infiniteQueryBehavior(this.options.pages)).
    ...ONE_PAGE,
    structuralSharing: keepLaterPages,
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
      if (q.hasNextPage && !q.isFetching) void q.fetchNextPage();
    },
    loadingMore: q.isFetchingNextPage,
    fetching: q.isFetching,
  };
}
