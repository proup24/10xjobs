import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { MatchesView } from '@/components/matches/matches-view';
import { SearchesNotice } from '@/components/matches/searches-notice';
import { SourceSwitch } from '@/components/matches/source-switch';
import { loadMatches } from '@/lib/matches/load';
import { loadPostings } from '@/lib/matches/postings';
import { inScope, type ListScope } from '@/lib/matches/scope';
import {
  decidedJobHref,
  decidedJobId,
  selectedRows,
} from '@/lib/matches/selected';
import { groupByJob, publishedRows, undecidedRows } from '@/lib/matches/group';
import {
  defaultProfile,
  knownProfile,
  readViewState,
} from '@/lib/matches/view-state';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { preferenceLists, preferenceProfiles } from './preferences/data';

const WEEK_MS = 7 * 24 * 3600_000;

const inTab = (r: { channels: string[] | null }, scope: ListScope) =>
  inScope({ channels: r.channels ?? [] }, scope);

export type SearchParams = Record<string, string | string[] | undefined>;

function toParams(sp: SearchParams): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const first = Array.isArray(v) ? v[0] : v;
    if (first !== undefined) q.set(k, first);
  }
  return q;
}

/** One Matches tab of listings: the job board (`/`) or Indeed (`/indeed`). */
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
  const params = toParams(await searchParams);
  const profilesRead = preferenceProfiles().then(({ items, labels }) =>
    items.map((p) => ({
      id: p.id,
      label: labels[p.id] ?? p.position,
      state: p.state,
    })),
  );
  // Matches has an Indeed and a Social posts tab when some profile has that search on.
  const tabsRead = preferenceProfiles().then(({ items }) => ({
    indeed: items.some((p) => p.indeedSearch),
    posts: items.some((p) => p.postSearch),
  }));
  // No listing source on for this tab in any published profile: the empty list says why.
  // On the job board that is neither the board nor Indeed (the tab's own source may be off
  // while the other is on; Indeed jobs are not listed here).
  const listingOffRead = preferenceProfiles().then(({ items }) => {
    const published = items.filter((p) => p.state === 'published');
    return (
      published.length > 0 &&
      published.every((p) =>
        scope === 'indeed'
          ? !p.indeedSearch
          : !p.boardSearch && !p.indeedSearch,
      )
    );
  });
  // The window has list rows only; the job in the URL is read in full, alongside it, from
  // the list it was opened in. Both lists are read, for the counts on their tabs.
  const since = new Date(now.getTime() - WEEK_MS);
  const asked = readViewState(params);
  const outcome = asked.list === 'review' ? 'review' : 'qualified';
  const [
    rows,
    reviewRows,
    profiles,
    lists,
    selected,
    postings,
    tabs,
    listingSearchesOff,
  ] = await Promise.all([
    loadMatches(supabase, { since, outcome: 'qualified' }),
    loadMatches(supabase, { since, outcome: 'review' }),
    profilesRead,
    preferenceLists(),
    selectedRows(supabase, asked.job, profilesRead, outcome),
    loadPostings(supabase, asked.job),
    tabsRead,
    listingOffRead,
  ]);
  // A decided job opened by link (a match webhook's) shows where it now lives.
  const decided = decidedJobHref(
    selected,
    await decidedJobId(supabase, selected),
  );
  if (decided) redirect(decided);
  // No profile has Indeed on: the tab is not offered, as /posts without post search.
  if (scope === 'indeed' && !tabs.indeed) {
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
  const read = readViewState(params, {
    tab: '24h',
    profile: defaultProfile(profiles),
  });
  // A stale or foreign profile link shows the default profile, not an empty one.
  const state = { ...read, profile: knownProfile(read.profile, profiles) };
  const live = publishedRows(
    undecidedRows(rows.filter((r) => inTab(r, scope))),
    profiles,
  );
  const liveReview = publishedRows(
    undecidedRows(reviewRows.filter((r) => inTab(r, scope))),
    profiles,
  );

  return (
    <MatchesView
      jobs={groupByJob(live)}
      reviewJobs={groupByJob(liveReview)}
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
      initial={state}
      now={now.toISOString()}
      userId={userId}
      selected={selected}
      postings={postings}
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
  );
}
