'use client';

import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type ReactNode, type RefObject } from 'react';
import { reportMismatchAction } from '@/app/(app)/actions';
import { ListColumns } from '@/components/lists/list-columns';
import { ScrollSentinel } from '@/components/lists/scroll-sentinel';
import { fetchCounts, fetchSources } from '@/lib/lists/fetch';
import {
  countsKey,
  listKey,
  sourcesKey,
  type ListParams,
} from '@/lib/lists/keys';
import {
  countText,
  profileItems,
  profileLabels as labelsOf,
} from '@/lib/lists/profile-items';
import { tabCount, tabText } from '@/lib/lists/tab-count';
import { useJobDetail, useListedJob } from '@/lib/lists/use-job-detail';
import { useListView } from '@/lib/lists/use-list-view';
import { useNow } from '@/lib/lists/use-now';
import { usePagedList } from '@/lib/lists/use-paged-list';
import type { Labels } from '@/lib/matches/checks';
import { channelLabel } from '@/lib/matches/sources';
import {
  defaultProfile,
  matchesListParams,
  readMatchesView,
  viewStateHref,
  type ViewState,
} from '@/lib/matches/view-state';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import {
  BackLink,
  MatchDetail,
  type Decide,
  type DecideJob,
} from './match-detail';
import { DecidedNotice, isDecided } from './decided-notice';
import { MatchEmpty } from './match-empty';
import { MatchFilters } from './match-filters';
import { MatchList } from './match-list';

type Profile = { id: string; label: string; state: 'draft' | 'published' };

/** What an empty list's pane needs to say why it is empty, and to move on from it. */
type EmptyProps = {
  params: ListParams;
  state: ViewState;
  href: (next: ViewState) => string;
  go: (next: Partial<ViewState>) => void;
  listingSearchesOff: boolean;
};

/** An empty list with every source: no listing search on, or nothing in the window. */
function PlainEmpty({ state, href, go, listingSearchesOff }: EmptyProps) {
  const review = state.list === 'review';
  if (listingSearchesOff && !review)
    return <MatchEmpty kind="no-listing-search" />;
  if (state.tab === '24h')
    return (
      <MatchEmpty
        kind={review ? 'no-review-24h' : 'no-matches-24h'}
        weekHref={href({ ...state, tab: '7d' })}
        onWeek={() => go({ tab: '7d' })}
      />
    );
  return <MatchEmpty kind={review ? 'no-review-7d' : 'no-matches-7d'} />;
}

/**
 * An empty list under a source: "No matches for this filter" when every source together has jobs
 * in the window (the list's all-sources count, read once), else the plain empty state.
 */
function FilteredEmpty(props: EmptyProps) {
  const { params, state, href, go } = props;
  const all = { ...params, source: 'all' };
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useSuspenseQuery({
    queryKey: countsKey(all),
    queryFn: () => fetchCounts(supabase, all),
  });
  if (tabCount(data[params.list], params.window) > 0)
    return (
      <MatchEmpty
        kind="filtered"
        clearHref={href({ ...state, source: 'all' })}
        onClear={() => go({ source: 'all' })}
      />
    );
  return <PlainEmpty {...props} />;
}

/** One list, read a page at a time: its rows, then the sentinel that loads the next page. */
function JobListPane({
  empty,
  onOpen,
  now,
  profileLabels,
  techLabel,
  scrollRoot,
}: {
  empty: EmptyProps;
  onOpen: (job: string) => void;
  now: Date;
  profileLabels: Record<string, string>;
  techLabel: (code: string) => string;
  /** The column the list scrolls in from `md` up; the viewport below it. */
  scrollRoot?: RefObject<HTMLDivElement | null>;
}) {
  const { params, state, href } = empty;
  const { jobs, hasMore, loadMore, loadingMore, fetching } =
    usePagedList(params);
  if (jobs.length === 0)
    return params.source === 'all' ? (
      <PlainEmpty {...empty} />
    ) : (
      <FilteredEmpty {...empty} />
    );
  return (
    <>
      <MatchList
        jobs={jobs}
        hrefFor={(job) => href({ ...state, job })}
        onOpen={onOpen}
        selectedJob={state.job}
        now={now}
        showProfiles={state.profile === 'all'}
        profileLabels={profileLabels}
        techLabel={techLabel}
        label={state.list === 'review' ? 'Review' : 'Matches'}
      />
      <ScrollSentinel
        onVisible={loadMore}
        disabled={!hasMore}
        busy={fetching}
        loading={loadingMore}
        root={scrollRoot}
      />
    </>
  );
}

/** The open job, read on its own (`useJobDetail`): never a list read. */
function OpenJob({
  params,
  jobId,
  profile,
  profiles,
  labels,
  profileLabels,
  now,
  userId,
  backHref,
  onClose,
  decide,
  onDecideJob,
}: {
  params: ListParams;
  jobId: string;
  profile: string;
  profiles: Profile[];
  labels: Labels;
  profileLabels: Record<string, string>;
  now: Date;
  userId: string;
  backHref: string;
  onClose: () => void;
  decide: Decide;
  onDecideJob: DecideJob;
}) {
  const { selected, postings } = useJobDetail(
    params.scope,
    jobId,
    params.list,
    { userId, profiles },
  );
  // The card's time for the job, so the detail's age matches it.
  const listed = useListedJob(params, jobId);
  // In one profile, show that profile's reasons when it matched the job.
  const own = selected?.filter((r) => r.profileId === profile) ?? [];
  const detailRows = own.length ? own : (selected ?? []);
  // Decided since the list showed it (the browser's Back): no decisions, a way to Applications.
  const decided = isDecided(selected);
  if (detailRows.length === 0)
    return (
      <div className="flex flex-col gap-6">
        <BackLink href={backHref} onBack={onClose} />
        <MatchEmpty kind="not-found" />
      </div>
    );
  return (
    <MatchDetail
      rows={detailRows}
      labels={labels}
      profileLabels={profileLabels}
      now={now}
      userId={userId}
      backHref={backHref}
      onBack={onClose}
      scope={params.scope}
      onDecide={params.list === 'review' && !decided ? decide : undefined}
      onDecideJob={decided ? undefined : onDecideJob}
      onReport={reportMismatchAction}
      postings={postings}
      listed={listed}
      actions={
        decided && selected ? <DecidedNotice rows={selected} /> : undefined
      }
    />
  );
}

/**
 * The matches page of a listings tab (the job board, Indeed): the list (matches or review)
 * beside the selected job from `md` up, one or the other below it. Every choice lives in the
 * URL, changed in place (`pushState`): a list, window, profile or source reads that list's first
 * page through the query cache, and opening a job reads only the job.
 */
export function MatchesView({
  profiles,
  labels,
  now: nowIso,
  userId,
  notice,
  listingSearchesOff = false,
  basePath = '/',
}: {
  profiles: Profile[];
  labels: Labels;
  now: string;
  /** The signed-in user, for recording which jobs they open. */
  userId: string;
  /** Shown under the heading, above the list: the paused searches notice, streamed in. */
  notice?: ReactNode;
  /** Every published profile has the LinkedIn job board and Indeed switched off. */
  listingSearchesOff?: boolean;
  /** The tab's path, kept by every link and push: `/` (the default) or `/indeed`. */
  basePath?: '/' | '/indeed';
}) {
  const now = useNow(nowIso);
  const scope = basePath === '/indeed' ? 'indeed' : 'board';
  const defaults = { tab: '24h', profile: defaultProfile(profiles) } as const;
  // The profile falls back to the default one (readMatchesView) before the key is built.
  const view = useListView({
    read: (q) => readMatchesView(q, profiles),
    href: (next: ViewState) => viewStateHref(next, defaults, basePath),
    toParams: (s) => matchesListParams(scope, s),
    profiles,
  });
  const { state, params, href, go, counts, isDraft } = view;
  // The list's sources whatever the source filter, for the select.
  const sources = useQuery({
    queryKey: sourcesKey(params),
    queryFn: () => fetchSources(view.supabase, params),
    enabled: view.live,
  });

  if (profiles.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-title-3">Matches</h1>
        <MatchEmpty kind="no-profile" />
      </div>
    );
  }

  const profileLabels = labelsOf(profiles);
  const techNames = new Map(labels.techs.map((t) => [t.value, t.label]));
  // The URL's source stays offered when the list has none of it.
  const sourceItems = [
    { value: 'all', label: 'All sources' },
    ...(sources.data ?? []),
  ];
  if (
    params.source !== 'all' &&
    !sourceItems.some((s) => s.value === params.source)
  )
    sourceItems.push({
      value: params.source,
      label: channelLabel(params.source),
    });

  return (
    <div className="flex flex-col gap-4">
      <h1 className={cn('text-title-3', state.job && 'hidden md:block')}>
        Matches
      </h1>
      {notice}
      <ListColumns
        job={state.job}
        columnRef={view.listColumn.ref}
        listId={listKey(params).join('|')}
        draftProfile={isDraft ? params.profile : null}
        onRetry={view.retryCounts}
        filters={
          <MatchFilters
            lists={[
              {
                value: 'matches',
                label: 'Matches',
                count: countText(counts.data?.matches['7d']),
              },
              {
                value: 'review',
                label: 'Review',
                count: countText(counts.data?.review['7d']),
              },
            ]}
            list={state.list}
            onList={(list) =>
              go({ list: list === 'review' ? 'review' : 'matches', job: null })
            }
            profileItems={profileItems(profiles)}
            profile={state.profile}
            onProfile={(profile) => go({ profile })}
            sourceItems={isDraft ? null : sourceItems}
            source={params.source}
            onSource={(source) => go({ source })}
            tab={state.tab}
            counts={{
              '24h': tabText(counts.data?.[state.list], '24h'),
              '7d': tabText(counts.data?.[state.list], '7d'),
            }}
            onTab={(tab) => go({ tab })}
            sort={state.list === 'matches' ? state.sort : null}
            onSort={(sort) => go({ sort })}
          />
        }
        list={
          <JobListPane
            empty={{ params, state, href, go, listingSearchesOff }}
            onOpen={(job) => go({ job })}
            now={now}
            profileLabels={profileLabels}
            techLabel={(c) => techNames.get(c) ?? c}
            scrollRoot={view.listColumn.root}
          />
        }
        detailTitle="Couldn't load this job."
        detail={
          state.job && (
            <OpenJob
              params={params}
              jobId={state.job}
              profile={state.profile}
              profiles={profiles}
              labels={labels}
              profileLabels={profileLabels}
              now={now}
              userId={userId}
              backHref={view.backHref}
              onClose={view.close}
              decide={view.decide}
              onDecideJob={view.decideJob}
            />
          )
        }
      />
    </div>
  );
}
