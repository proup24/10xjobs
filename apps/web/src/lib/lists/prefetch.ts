import type { QueryClient } from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { fetchCounts, fetchListPage, fetchSources } from './fetch';
import {
  countsKey,
  listKey,
  sourcesKey,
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
