import type { QueryClient } from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import type { AppStatus } from '@/lib/applications/view-state';
import {
  fetchAppCounts,
  fetchAppsPage,
  fetchCounts,
  fetchListPage,
  fetchSources,
} from './fetch';
import {
  appCountsKey,
  appsKey,
  countsKey,
  listKey,
  sourcesKey,
  type AppCursor,
  type Cursor,
  type ListParams,
} from './keys';

type Client = SupabaseClient<Database>;

/**
 * The URL's list first page and its counts into the request's query client, under the keys the
 * view reads (`usePagedList`, the counts query). With `sources`, the list's source options too.
 */
export function prefetchList(
  qc: QueryClient,
  supabase: Client,
  p: ListParams,
  { sources = false }: { sources?: boolean } = {},
) {
  return Promise.all([
    qc.prefetchInfiniteQuery({
      queryKey: listKey(p),
      queryFn: ({ pageParam }) => fetchListPage(supabase, p, pageParam),
      initialPageParam: null as Cursor | null,
      getNextPageParam: (last) => last.next ?? undefined,
    }),
    qc.prefetchQuery({
      queryKey: countsKey(p),
      queryFn: () => fetchCounts(supabase, p),
    }),
    sources
      ? qc.prefetchQuery({
          queryKey: sourcesKey(p),
          queryFn: () => fetchSources(supabase, p),
        })
      : null,
  ]);
}

/** An Applications status's first page into the request's query client (`useAppsList`'s key). */
export const prefetchApps = (
  qc: QueryClient,
  supabase: Client,
  status: AppStatus,
) =>
  qc.prefetchInfiniteQuery({
    queryKey: appsKey(status),
    queryFn: ({ pageParam }) => fetchAppsPage(supabase, status, pageParam),
    initialPageParam: null as AppCursor | null,
    getNextPageParam: (last) => last.next ?? undefined,
  });

/** The Applications status counts into the request's query client. */
export const prefetchAppCounts = (qc: QueryClient, supabase: Client) =>
  qc.prefetchQuery({
    queryKey: appCountsKey(),
    queryFn: () => fetchAppCounts(supabase),
  });
