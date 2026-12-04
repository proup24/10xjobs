'use client';

import {
  replaceEqualDeep,
  useSuspenseInfiniteQuery,
  type InfiniteData,
  type QueryKey,
} from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import type { AppStatus } from '@/lib/applications/view-state';
import type { MatchedJob } from '@/lib/matches/group';
import type { PostListItem } from '@/lib/posts/load';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  fetchAppsPage,
  fetchListPage,
  type AppPage,
  type DecisionRow,
  type ListPage,
} from './fetch';
import {
  appsKey,
  listKey,
  type AppCursor,
  type Cursor,
  type ListParams,
} from './keys';

const ONE_PAGE: object = { pages: 1 };

/** A keyset page: whatever it holds, and the cursor of the page after it (null at the end). */
type KeysetPage = { next: object | null };
type Pages = InfiniteData<KeysetPage, unknown>;

/** Two cursors name the same place: the same keys with the same exact values. */
function sameCursor(a: object | null, b: object | null): boolean {
  if (!a || !b) return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every(
      (k) =>
        (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k],
    )
  );
}

/**
 * Keeps the later pages across a one-page refetch while page one's `next` cursor is unchanged
 * (nothing was inserted before the old page boundary), so scroll stays and there is no gap.
 * Otherwise the fresh first page stands alone and the later pages load again on scroll.
 */
export function keepLaterPages<P extends KeysetPage = ListPage>(
  old: unknown,
  next: unknown,
): InfiniteData<P, unknown> {
  const o = old as Pages | undefined;
  const n = next as Pages;
  if (
    o &&
    n.pages.length === 1 &&
    o.pages.length > 1 &&
    sameCursor(o.pages[0].next, n.pages[0].next)
  ) {
    return {
      pages: [n.pages[0], ...o.pages.slice(1)],
      pageParams: o.pageParams,
    } as InfiniteData<P, unknown>;
  }
  return replaceEqualDeep(o, n) as InfiniteData<P, unknown>;
}

type Paging = {
  hasMore: boolean;
  loadMore: () => void;
  loadingMore: boolean;
  /** Any fetch is running, a background refetch included. */
  fetching: boolean;
};

/**
 * A list read one keyset page at a time under `key` (`fetchPage(after)`; null reads the first).
 * Suspends until the first page (or the cache) is there. Every refetch (focus, remount,
 * invalidation) reads page one only: each page call recomputes the whole list on the server.
 */
function usePagedQuery<P extends KeysetPage, C>(
  key: QueryKey,
  fetchPage: (after: C | null) => Promise<P>,
): Paging & { pages: P[] } {
  const q = useSuspenseInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => fetchPage(pageParam as C | null),
    initialPageParam: null as C | null,
    getNextPageParam: (last) => (last.next as C | null) ?? undefined,
    // `pages` is missing from the observer option types but Query.fetch reads it
    // (infiniteQueryBehavior(this.options.pages)).
    ...ONE_PAGE,
    structuralSharing: keepLaterPages<P>,
  });
  return {
    pages: q.data.pages,
    hasMore: q.hasNextPage,
    loadMore: () => {
      if (q.hasNextPage && !q.isFetching) void q.fetchNextPage();
    },
    loadingMore: q.isFetchingNextPage,
    fetching: q.isFetching,
  };
}

/** Each entry once, at its first place: a job seen on an earlier page is not shown again. */
function firstOf<T extends { jobId: string }>(
  seen: Set<string>,
  xs: T[],
  out: T[],
) {
  for (const x of xs) {
    if (seen.has(x.jobId)) continue;
    seen.add(x.jobId);
    out.push(x);
  }
}

export type PagedList = Paging & {
  items: PostListItem[];
  jobs: MatchedJob[];
  extras: ListPage['extras'];
  failedReasons: ListPage['failedReasons'];
};

/** One list, read one keyset page at a time. Suspends until the first page (or the cache) is there. */
export function usePagedList(p: ListParams): PagedList {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { pages, ...paging } = usePagedQuery<ListPage, Cursor>(
    listKey(p),
    (after) => fetchListPage(supabase, p, after),
  );
  const flat = useMemo(() => {
    const seen = new Set<string>();
    const items: PostListItem[] = [];
    const jobs: MatchedJob[] = [];
    const extras: ListPage['extras'] = {};
    const failedReasons: ListPage['failedReasons'] = {};
    for (const pg of pages) {
      firstOf(seen, pg.items, items);
      firstOf(seen, pg.jobs, jobs);
      Object.assign(extras, pg.extras);
      Object.assign(failedReasons, pg.failedReasons);
    }
    return { items, jobs, extras, failedReasons };
  }, [pages]);
  return { ...flat, ...paging };
}

export type AppsList = Paging & {
  rows: DecisionRow[];
  emails: AppPage['emails'];
};

/** One Applications status, read one keyset page at a time, like `usePagedList`. */
export function useAppsList(status: AppStatus): AppsList {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { pages, ...paging } = usePagedQuery<AppPage, AppCursor>(
    appsKey(status),
    (after) => fetchAppsPage(supabase, status, after),
  );
  const flat = useMemo(() => {
    const seen = new Set<string>();
    const rows: DecisionRow[] = [];
    const emails: AppPage['emails'] = {};
    for (const pg of pages) {
      firstOf(seen, pg.rows, rows);
      Object.assign(emails, pg.emails);
    }
    return { rows, emails };
  }, [pages]);
  return { ...flat, ...paging };
}
