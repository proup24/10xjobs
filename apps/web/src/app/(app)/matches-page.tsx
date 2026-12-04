import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { MatchesView } from '@/components/matches/matches-view';
import { SearchesNotice } from '@/components/matches/searches-notice';
import { SourceSwitch } from '@/components/matches/source-switch';
import { fetchJobDetail, selectedFor } from '@/lib/lists/job-detail';
import { jobKey } from '@/lib/lists/keys';
import { prefetchList } from '@/lib/lists/prefetch';
import { getServerQueryClient } from '@/lib/lists/query-client';
import { toParams, type SearchParams } from '@/lib/lists/search-params';
import { inScope, type ListScope } from '@/lib/matches/scope';
import { decidedJobHref, decidedJobId } from '@/lib/matches/selected';
import { matchesListParams, readMatchesView } from '@/lib/matches/view-state';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { preferenceLists, preferenceProfiles } from './preferences/data';

export type { SearchParams };

const inTab = (r: { channels: string[] | null }, scope: ListScope) =>
  inScope({ channels: r.channels ?? [] }, scope);

/**
 * One Matches tab of listings: the job board (`/`) or Indeed (`/indeed`). The server reads only
 * what the URL shows (its list's first page, the counts, the source options, the open job) into
 * the query cache; the view reads the rest in the browser as the user moves.
 */
export async function MatchesPage({
  scope,
  searchParams,
}: {
  scope: ListScope;
  searchParams: Promise<SearchParams>;
}) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) redirect('/sign-in');

  const now = new Date();
  const { items, labels: names } = await preferenceProfiles();
  const profiles = items.map((p) => ({
    id: p.id,
    label: names[p.id] ?? p.position,
    state: p.state,
  }));
  // Matches has an Indeed and a Social posts tab when some profile has that search on.
  const tabs = {
    indeed: items.some((p) => p.indeedSearch),
    posts: items.some((p) => p.postSearch),
  };
  // No listing source on for this tab in any published profile: the empty list says why.
  // On the job board that is neither the board nor Indeed (the tab's own source may be off
  // while the other is on; Indeed jobs are not listed here).
  const published = items.filter((p) => p.state === 'published');
  const listingSearchesOff =
    published.length > 0 &&
    published.every((p) =>
      scope === 'indeed' ? !p.indeedSearch : !p.boardSearch && !p.indeedSearch,
    );

  // A stale or foreign profile link shows the default profile, not an empty one.
  const state = readMatchesView(toParams(await searchParams), profiles);
  const isDraft =
    profiles.find((p) => p.id === state.profile)?.state === 'draft';
  // `/indeed` with Indeed off everywhere redirects below: its list is not read.
  const offered = scope !== 'indeed' || tabs.indeed;
  const qc = getServerQueryClient();
  const job = state.job;
  const [lists, detail] = await Promise.all([
    preferenceLists(),
    job
      ? qc.fetchQuery({
          queryKey: jobKey(scope, job),
          queryFn: () => fetchJobDetail(supabase, userId, scope, job),
        })
      : null,
    // No profile, or a draft one, shows an empty state, no list.
    profiles.length > 0 && !isDraft && offered
      ? prefetchList(qc, supabase, matchesListParams(scope, state), {
          sources: true,
        })
      : null,
  ]);

  // The job in the URL's rows for its list.
  const selected =
    job && detail ? selectedFor(detail, job, state.list, profiles) : null;
  // A decided job opened by link (a match webhook's) shows where it now lives.
  const decided = decidedJobHref(
    selected,
    await decidedJobId(supabase, selected),
  );
  if (decided) redirect(decided);
  // No profile has Indeed on: the tab is not offered, as /posts without post search.
  if (!offered) {
    const q = toParams(await searchParams).toString();
    redirect(q ? `/?${q}` : '/');
  }
  // A job only Indeed found, opened on the job board by link, lives on the Indeed tab.
  if (
    scope === 'board' &&
    selected?.length &&
    !selected.some((r) => inTab(r, 'board')) &&
    selected.some((r) => inTab(r, 'indeed'))
  ) {
    const q = toParams(await searchParams);
    redirect(`/indeed?${q.toString()}`);
  }

  return (
    <HydrationBoundary state={dehydrate(qc)}>
      <MatchesView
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
        listingSearchesOff={listingSearchesOff}
        basePath={scope === 'indeed' ? '/indeed' : '/'}
        notice={
          <>
            {(tabs.indeed || tabs.posts) && (
              <SourceSwitch
                current={scope === 'indeed' ? 'indeed' : 'job_board'}
                tabs={tabs}
              />
            )}
            {/* Streamed in: the engine's state read never holds up the list. */}
            <Suspense fallback={null}>
              <SearchesNotice scope={scope} />
            </Suspense>
          </>
        }
      />
    </HydrationBoundary>
  );
}
