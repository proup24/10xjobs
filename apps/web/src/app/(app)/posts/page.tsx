import {
  dehydrate,
  HydrationBoundary,
  type QueryClient,
} from '@tanstack/react-query';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { SearchesNotice } from '@/components/matches/searches-notice';
import { PostsView } from '@/components/posts/posts-view';
import { fetchCounts, fetchListPage } from '@/lib/lists/fetch';
import { fetchJobDetail, selectedFor } from '@/lib/lists/job-detail';
import {
  countsKey,
  emailEnvKey,
  jobKey,
  listKey,
  type Cursor,
  type ListParams,
} from '@/lib/lists/keys';
import { getServerQueryClient } from '@/lib/lists/query-client';
import { decidedJobHref, decidedJobId } from '@/lib/matches/selected';
import { loadEmailEnv } from '@/lib/posts/email-env';
import { readPostsView } from '@/lib/posts/view-state';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { preferenceLists, preferenceProfiles } from '../preferences/data';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;

function toParams(sp: SearchParams): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const first = Array.isArray(v) ? v[0] : v;
    if (first !== undefined) q.set(k, first);
  }
  return q;
}

/** The URL's list first page and its counts, into the request's query client (same keys as the view). */
function prefetchList(
  qc: QueryClient,
  supabase: SupabaseClient<Database>,
  p: ListParams,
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
  ]);
}

/**
 * Matches' social posts sub-page: post roles and junk posts, for profiles with post search on.
 * The server reads only what the URL shows (its list's first page, the counts, the open post)
 * into the query cache; the view reads the rest in the browser as the user moves.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) redirect('/sign-in');

  const { items, labels: names } = await preferenceProfiles();
  const profiles = items
    .filter((p) => p.postSearch)
    .map((p) => ({
      id: p.id,
      label: names[p.id] ?? p.position,
      state: p.state,
    }));
  // With post search off everywhere there are no social posts: the job board is all of Matches.
  if (profiles.length === 0) redirect('/');
  const tabs = { indeed: items.some((p) => p.indeedSearch), posts: true };

  const now = new Date();
  // A stale or foreign profile link shows the default profile, not an empty one.
  const state = readPostsView(toParams(await searchParams), profiles);
  const params: ListParams = {
    scope: 'posts',
    list: state.list,
    window: state.tab,
    profile: state.profile,
    source: 'all',
  };
  const isDraft =
    profiles.find((p) => p.id === state.profile)?.state === 'draft';
  const qc = getServerQueryClient();
  const job = state.job;
  const [lists, , detail] = await Promise.all([
    preferenceLists(),
    qc.prefetchQuery({
      queryKey: emailEnvKey(),
      queryFn: () => loadEmailEnv(supabase, userId, now),
    }),
    job
      ? qc.fetchQuery({
          queryKey: jobKey('posts', job),
          queryFn: () => fetchJobDetail(supabase, userId, job),
        })
      : null,
    // A draft profile shows "finish setup", no list.
    isDraft ? null : prefetchList(qc, supabase, params),
  ]);

  // A decided job opened by link shows where it now lives.
  const selected =
    job && detail ? selectedFor(detail, job, state.list, profiles) : null;
  const decided = decidedJobHref(
    selected,
    await decidedJobId(supabase, selected),
  );
  if (decided) redirect(decided);

  return (
    <HydrationBoundary state={dehydrate(qc)}>
      <PostsView
        profiles={profiles}
        labels={{
          positions: lists.positions,
          seniorities: lists.seniorities,
          techs: lists.techs,
          countries: lists.countries,
          regions: lists.regions,
          cities: lists.cities,
          languages: lists.languages,
          currencies: lists.currencies,
          contractTypes: lists.contractTypes,
        }}
        now={now.toISOString()}
        userId={userId}
        tabs={tabs}
        notice={
          // Streamed in: the engine's state read never holds up the list.
          <Suspense fallback={null}>
            <SearchesNotice scope="posts" />
          </Suspense>
        }
      />
    </HydrationBoundary>
  );
}
