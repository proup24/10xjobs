'use client';

import {
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { loadEmailEnvAction, reportMismatchAction } from '@/app/(app)/actions';
import { DetailSkeleton } from '@/components/lists/detail-skeleton';
import { ListBoundary } from '@/components/lists/list-error';
import { ScrollSentinel } from '@/components/lists/scroll-sentinel';
import { BackLink, MatchDetail } from '@/components/matches/match-detail';
import { MatchEmpty, type EmptyKind } from '@/components/matches/match-empty';
import { MatchFilters } from '@/components/matches/match-filters';
import { SourceSwitch } from '@/components/matches/source-switch';
import { fetchCounts, type ListPage } from '@/lib/lists/fetch';
import {
  countsKey,
  emailEnvKey,
  listKey,
  type ListParams,
} from '@/lib/lists/keys';
import { useJobDetail } from '@/lib/lists/use-job-detail';
import { useListDecisions } from '@/lib/lists/use-list-decisions';
import { usePagedList } from '@/lib/lists/use-paged-list';
import { useViewUrl } from '@/lib/lists/use-view-url';
import { isWideScreen, useWideScreen } from '@/lib/lists/wide-screen';
import type { Labels } from '@/lib/matches/checks';
import type { MatchRow } from '@/lib/matches/group';
import { defaultProfile } from '@/lib/matches/view-state';
import type { EmailEnv } from '@/lib/posts/email-reason';
import { handEmailText } from '@/lib/posts/hand-send';
import type { PostDetails, RescueRow } from '@/lib/posts/load';
import { pickFailedReason } from '@/lib/posts/lists';
import {
  postsViewStateHref,
  readPostsView,
  type PostList,
  type PostsViewState,
} from '@/lib/posts/view-state';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { UnblockAuthorButton } from './block-author-button';
import { PostDetail } from './post-detail';
import { PostRow } from './post-row';
import { PostSection } from './post-section';
import { HandEmailStatus, RescueControls } from './rescue-dialog';

type Profile = { id: string; label: string; state: 'draft' | 'published' };

const LISTS: { value: PostList; label: string }[] = [
  { value: 'matches', label: 'Matches' },
  { value: 'review', label: 'Review' },
  { value: 'disqualified', label: 'Disqualified' },
  { value: 'junk', label: 'Junk' },
];

type DayKind = Extract<EmptyKind, { weekHref: string }>['kind'];
type WeekKind =
  | 'no-matches-7d'
  | 'no-review-7d'
  | 'no-disqualified-7d'
  | 'no-junk-7d';

const EMPTY: Record<PostList, { day: DayKind; week: WeekKind }> = {
  matches: { day: 'no-matches-24h', week: 'no-matches-7d' },
  review: { day: 'no-review-24h', week: 'no-review-7d' },
  disqualified: { day: 'no-disqualified-24h', week: 'no-disqualified-7d' },
  junk: { day: 'no-junk-24h', week: 'no-junk-7d' },
};

const hasFailed = (checks: unknown, rule: string) =>
  Array.isArray(checks) &&
  checks.some(
    (c) =>
      c && typeof c === 'object' && c.rule === rule && c.outcome === 'fail',
  );

const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/**
 * An Unblock button per blocked author behind the post's rejection. The blockedAuthor check
 * holds the matched keys in `jobValue` and `you blocked <names, comma separated>` as its
 * reason; the names pair with the keys when their counts agree, else the key stands in.
 */
function UnblockControls({ rows }: { rows: MatchRow[] }) {
  const authors = new Map<string, string>();
  for (const row of rows) {
    if (!Array.isArray(row.checks)) continue;
    for (const c of row.checks) {
      if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
      if (c.rule !== 'blockedAuthor' || c.outcome !== 'fail') continue;
      const keys = asStrings(c.jobValue);
      const reason = typeof c.reason === 'string' ? c.reason : '';
      const names = reason.replace(/^you blocked /, '').split(', ');
      keys.forEach((key, i) => {
        if (!authors.has(key))
          authors.set(
            key,
            (keys.length === names.length ? names[i] : null) || key,
          );
      });
    }
  }
  return (
    <>
      {[...authors].map(([key, name]) => (
        <UnblockAuthorButton key={key} authorKey={key} name={name} />
      ))}
    </>
  );
}

/**
 * The open post's rescue button: Undo rescue on a rescued post with no decision; Rescue on a
 * Junk post or a Disqualified role (not one a Junk rescue of its post covers). On a role rejected for a blocked author, Unblock comes
 * instead (it names the author from the check, so the list rows carry no checks), nor on one the user moved out of Review (`post_rescue` refuses it: its raw
 * outcome is still review).
 */
function rescueControl(f: {
  jobId: string;
  list: PostList;
  rows: MatchRow[];
  details: PostDetails | null;
  rescues: RescueRow[];
  onClose: () => void;
}): React.ReactNode {
  const { jobId, onClose } = f;
  const rescued = f.rescues.find((r) => r.jobId === jobId);
  if (rescued || f.details?.rescue)
    return rescued?.decisionStatus == null &&
      f.rows.every((r) => r.decisionStatus == null) ? (
      <RescueControls jobId={jobId} mode="undo" onClose={onClose} />
    ) : null;
  // A role a live Junk rescue of its post covers is already rescued (`post_rescue` refuses it).
  if (f.rescues.some((r) => r.coveredJobIds?.includes(jobId))) return null;
  if (f.list === 'junk' && f.details && f.rows.length === 0)
    return <RescueControls jobId={jobId} mode="rescue" onClose={onClose} />;
  if (f.list !== 'disqualified' || f.rows.length === 0) return null;
  if (f.rows.some((r) => r.reviewChoice != null)) return null;
  if (f.rows.some((r) => hasFailed(r.checks, 'blockedAuthor')))
    return <UnblockControls rows={f.rows} />;
  return <RescueControls jobId={jobId} mode="rescue" onClose={onClose} />;
}

const countText = (n: number | undefined) => n ?? '–';

/** One list, read a page at a time: its rows, then the sentinel that loads the next page. */
function PostListPane({
  params,
  state,
  href,
  onOpen,
  onWeek,
  now,
  emailEnv,
  profileLabels,
  scrollRoot,
}: {
  params: ListParams;
  state: PostsViewState;
  href: (next: PostsViewState) => string;
  onOpen: (job: string) => void;
  onWeek: () => void;
  now: Date;
  emailEnv?: EmailEnv;
  profileLabels: Record<string, string>;
  /** The column the list scrolls in from `md` up; the viewport below it. */
  scrollRoot?: RefObject<HTMLDivElement | null>;
}) {
  const {
    items,
    extras,
    failedReasons,
    hasMore,
    loadMore,
    loadingMore,
    fetching,
  } = usePagedList(params);
  if (items.length === 0) {
    const empty: EmptyKind =
      state.tab === '24h'
        ? {
            kind: EMPTY[state.list].day,
            weekHref: href({ ...state, tab: '7d', job: null }),
          }
        : { kind: EMPTY[state.list].week };
    return <MatchEmpty {...empty} onWeek={onWeek} />;
  }
  return (
    <>
      <ul
        aria-label={LISTS.find((l) => l.value === state.list)?.label}
        className="flex flex-col gap-1"
      >
        {items.map((item) => (
          <li key={item.jobId}>
            <PostRow
              item={item}
              list={state.list}
              extras={extras[item.jobId]}
              href={href({ ...state, job: item.jobId })}
              onOpen={() => onOpen(item.jobId)}
              selected={item.jobId === state.job}
              now={now}
              failedReason={pickFailedReason(
                failedReasons[item.jobId],
                state.profile,
              )}
              showProfiles={state.profile === 'all'}
              profileLabels={profileLabels}
              emailEnv={emailEnv}
            />
          </li>
        ))}
      </ul>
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

/** The open post, read on its own (`useJobDetail`): never a list read. */
function OpenPost({
  jobId,
  state,
  profiles,
  labels,
  profileLabels,
  now,
  userId,
  emailEnv,
  backHref,
  onClose,
  decide,
  onDecideJob,
}: {
  jobId: string;
  state: PostsViewState;
  profiles: Profile[];
  labels: Labels;
  profileLabels: Record<string, string>;
  now: Date;
  userId: string;
  emailEnv?: EmailEnv;
  backHref: string;
  onClose: () => void;
  decide: ReturnType<typeof useListDecisions>['decide'];
  onDecideJob: ReturnType<ReturnType<typeof useListDecisions>['decideJob']>;
}) {
  const { selected, details, handEmail, rescues } = useJobDetail(
    'posts',
    jobId,
    state.list,
    { userId, profiles },
  );
  // In one profile, show that profile's reasons when it matched the job.
  const own = selected?.filter((r) => r.profileId === state.profile) ?? [];
  const detailRows = own.length ? own : (selected ?? []);
  // The open role's profiles, first-ranked first (its rows are best-first).
  const openProfileIds = [
    ...new Set((selected ?? []).map((r) => r.profileId).filter(Boolean)),
  ] as string[];
  const rescue = rescueControl({
    jobId,
    list: state.list,
    rows: detailRows,
    details,
    rescues,
    onClose,
  });
  // The rescue buttons, and under them what became of the post's hand email.
  const handText = handEmail ? handEmailText(handEmail) : null;
  const rescueArea =
    rescue || handText ? (
      <>
        {rescue}
        {handEmail && handText && <HandEmailStatus email={handEmail} />}
      </>
    ) : null;
  // A live rescue with no decision is decided like any match, match rows or none (a Junk
  // rescue has none).
  const openRescue = rescues.find((r) => r.jobId === jobId);
  const decidableRescue =
    state.list === 'matches' &&
    Boolean(details?.rescue) &&
    openRescue !== undefined &&
    openRescue.decisionStatus == null;
  if (detailRows.length === 0)
    // A Junk post or a junk rescue has no match row: the post alone, with its verdict (and,
    // on a rescue, the decision buttons).
    return details ? (
      <PostDetail
        details={details}
        now={now}
        userId={userId}
        backHref={backHref}
        onBack={onClose}
        actions={rescueArea}
        emailEnv={emailEnv}
        profileIds={openProfileIds}
        profileLabels={profileLabels}
        scope="posts"
        onDecideJob={decidableRescue ? onDecideJob : undefined}
      />
    ) : (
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
      scope="posts"
      onDecide={state.list === 'review' ? decide : undefined}
      onDecideJob={
        state.list === 'matches' || state.list === 'review'
          ? onDecideJob
          : undefined
      }
      onReport={reportMismatchAction}
      postings={[]}
      actions={
        details || rescueArea ? (
          <>
            {rescueArea}
            {details && (
              <PostSection
                details={details}
                now={now}
                emailEnv={emailEnv}
                profileIds={openProfileIds}
                profileLabels={profileLabels}
              />
            )}
          </>
        ) : undefined
      }
    />
  );
}

/**
 * The social posts page: four tabs (Matches, Review, Disqualified, Junk) beside the selected
 * post from `md` up, one or the other below it. Every choice lives in the URL, changed in place
 * (`pushState`): a list, window or profile reads that list's first page through the query
 * cache, and opening a post reads only the post.
 */
export function PostsView({
  profiles,
  labels,
  now: nowIso,
  userId,
  notice,
  tabs,
}: {
  /** The profiles with post search on. */
  profiles: Profile[];
  labels: Labels;
  now: string;
  userId: string;
  /** Shown under the heading, above the list: the paused searches notice, streamed in. */
  notice?: ReactNode;
  /** Which sibling Matches tabs exist, for the switch. */
  tabs: { indeed: boolean; posts: boolean };
}) {
  const now = useMemo(() => new Date(nowIso), [nowIso]);
  const defaults = { tab: '24h', profile: defaultProfile(profiles) } as const;
  const href = (next: PostsViewState) => postsViewStateHref(next, defaults);
  const [state, setView] = useViewUrl((q) => readPostsView(q, profiles), href);
  /** The view as the URL has it now: a decision's answer may come after the user moved on. */
  const current = () =>
    readPostsView(new URLSearchParams(window.location.search), profiles);
  /**
   * Below `md` an open job hides the list, and a job opened in place keeps the window's offset:
   * the window's offset over the list is kept, the detail opens at the top, and closing the job
   * (Back, the browser's back) puts the list back where it was. From `md` up nothing moves.
   */
  const listScroll = useRef<number | null>(null);
  const shownJob = useRef(state.job);
  const show = (next: PostsViewState) => {
    if (current().job === null && next.job !== null && !isWideScreen())
      listScroll.current = window.scrollY;
    setView(next);
  };
  // The browser's forward button opens a job without `show`: the offset is followed as it scrolls.
  useEffect(() => {
    if (state.job !== null) return;
    const follow = () => {
      if (shownJob.current === null) listScroll.current = window.scrollY;
    };
    window.addEventListener('scroll', follow, { passive: true });
    return () => window.removeEventListener('scroll', follow);
  }, [state.job]);
  useLayoutEffect(() => {
    const was = shownJob.current;
    shownJob.current = state.job;
    if (was === state.job || isWideScreen()) return;
    if (state.job !== null) window.scrollTo(0, 0);
    else {
      window.scrollTo(0, listScroll.current ?? 0);
      listScroll.current = null;
    }
  }, [state.job]);
  const go = (next: Partial<PostsViewState>) => show({ ...state, ...next });
  const openJob = (job: string | null) => show({ ...current(), job });
  const wide = useWideScreen();
  const listColumn = useRef<HTMLDivElement>(null);

  // The profile already fell back to the default one (readPostsView) before the key is built.
  const params: ListParams = {
    scope: 'posts',
    list: state.list,
    window: state.tab,
    profile: state.profile,
    source: 'all',
  };
  const isDraft =
    profiles.find((p) => p.id === state.profile)?.state === 'draft';
  const [supabase] = useState(createSupabaseBrowserClient);
  const counts = useQuery({
    queryKey: countsKey(params),
    queryFn: () => fetchCounts(supabase, params),
    enabled: !isDraft,
  });
  // The sending facts (Gmail, the switch, recent sends): prefetched with the page, and read again
  // only when a hand send or a cancel invalidates them. The read is a server action (one at a
  // time per client), so it never runs on focus, reconnect or mount, where it would queue ahead
  // of the user's decisions.
  const emailEnv = useQuery({
    queryKey: emailEnvKey(),
    queryFn: () => loadEmailEnvAction(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  }).data;
  const qc = useQueryClient();
  const { decide, decideJob } = useListDecisions(state.job, params, openJob);
  // The list as it is cached when the decision is made, for the next job to open.
  const visibleIds = () =>
    (
      qc.getQueryData<InfiniteData<ListPage>>(listKey(params))?.pages ?? []
    ).flatMap((pg) => pg.items.map((i) => i.jobId));

  const profileLabels = Object.fromEntries(
    profiles.map((p) => [p.id, p.label]),
  );
  const published = profiles.filter((p) => p.state === 'published');
  const profileItems =
    profiles.length > 1
      ? [
          ...(published.length >= 2
            ? [{ value: 'all', label: 'All profiles' }]
            : []),
          ...profiles.map((p) => ({
            value: p.id,
            label: p.state === 'draft' ? `${p.label} (Draft)` : p.label,
          })),
        ]
      : null;

  const backHref = href({ ...state, job: null });
  const close = () => openJob(null);

  return (
    <div className="flex flex-col gap-4">
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2',
          state.job && 'hidden md:flex',
        )}
      >
        <h1 className="text-title-3">Social posts</h1>
        <SourceSwitch current="posts" tabs={tabs} />
      </div>
      {notice}
      <div className="flex flex-col gap-6 md:flex-row">
        <div
          ref={listColumn}
          className={cn(
            'flex flex-col gap-3 md:sticky md:top-0 md:-mt-4 md:max-h-svh md:w-96 md:shrink-0 md:self-start md:overflow-y-auto md:pt-4',
            state.job && 'hidden md:flex',
          )}
        >
          <MatchFilters
            lists={LISTS.map((l) => ({
              ...l,
              count: countText(counts.data?.[l.value]['7d']),
            }))}
            list={state.list}
            onList={(v) => {
              const next = LISTS.find((l) => l.value === v)?.value;
              if (next) go({ list: next, job: null });
            }}
            profileItems={profileItems}
            profile={state.profile}
            onProfile={(profile) => go({ profile })}
            sourceItems={isDraft ? null : []}
            source="all"
            onSource={() => undefined}
            tab={state.tab}
            counts={{
              '24h': countText(counts.data?.[state.list]['24h']),
              '7d': countText(counts.data?.[state.list]['7d']),
            }}
            onTab={(tab) => go({ tab })}
          />
          {isDraft ? (
            <MatchEmpty
              kind="draft"
              finishHref={`/preferences/new/${state.profile}/resume`}
            />
          ) : (
            // Keyed by the list read, so a failed read doesn't stick to the next list.
            <ListBoundary key={listKey(params).join('|')}>
              <PostListPane
                params={params}
                state={state}
                href={href}
                onOpen={(job) => go({ job })}
                onWeek={() => go({ tab: '7d', job: null })}
                now={now}
                emailEnv={emailEnv}
                profileLabels={profileLabels}
                scrollRoot={wide ? listColumn : undefined}
              />
            </ListBoundary>
          )}
        </div>
        <div className={cn('min-w-0 flex-1', !state.job && 'hidden md:block')}>
          {state.job === null ? (
            <MatchEmpty kind="pick" />
          ) : (
            <ListBoundary
              key={state.job}
              fallback={<DetailSkeleton />}
              title="Couldn't load this post."
            >
              <OpenPost
                jobId={state.job}
                state={state}
                profiles={profiles}
                labels={labels}
                profileLabels={profileLabels}
                now={now}
                userId={userId}
                emailEnv={emailEnv}
                backHref={backHref}
                onClose={close}
                decide={decide}
                onDecideJob={(status, extra) =>
                  decideJob(visibleIds())(status, extra)
                }
              />
            </ListBoundary>
          )}
        </div>
      </div>
    </div>
  );
}
