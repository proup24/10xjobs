'use client';

import { useQuery } from '@tanstack/react-query';
import type { ReactNode, RefObject } from 'react';
import { loadEmailEnvAction, reportMismatchAction } from '@/app/(app)/actions';
import { ListColumns } from '@/components/lists/list-columns';
import { ScrollSentinel } from '@/components/lists/scroll-sentinel';
import {
  BackLink,
  MatchDetail,
  type Decide,
  type DecideJob,
} from '@/components/matches/match-detail';
import { DecidedNotice, isDecided } from '@/components/matches/decided-notice';
import { MatchEmpty, type EmptyKind } from '@/components/matches/match-empty';
import { MatchFilters } from '@/components/matches/match-filters';
import { SourceSwitch } from '@/components/matches/source-switch';
import { emailEnvKey, listKey, type ListParams } from '@/lib/lists/keys';
import {
  countText,
  profileItems,
  profileLabels as labelsOf,
} from '@/lib/lists/profile-items';
import { tabText } from '@/lib/lists/tab-count';
import { useBlockedAddress, useJobDetail } from '@/lib/lists/use-job-detail';
import { useListView } from '@/lib/lists/use-list-view';
import { useNow } from '@/lib/lists/use-now';
import { usePagedList } from '@/lib/lists/use-paged-list';
import type { Labels } from '@/lib/matches/checks';
import type { MatchRow } from '@/lib/matches/group';
import { defaultProfile } from '@/lib/matches/view-state';
import {
  emailContextFor,
  emailRow,
  fitBlock,
  handRetry,
  NO_EMAIL_ENV,
  parseCovering,
  reviewedRule,
  type EmailEnv,
} from '@/lib/posts/email-reason';
import { handEmailText, type HandEmail } from '@/lib/posts/hand-send';
import type { PostDetails, RescueRow } from '@/lib/posts/load';
import { pickFailedReason, reviewDestination } from '@/lib/posts/lists';
import {
  postsListParams,
  postsViewStateHref,
  readPostsView,
  type PostList,
  type PostsViewState,
} from '@/lib/posts/view-state';
import { cn } from '@/lib/utils';
import { UnblockAuthorButton } from './block-author-button';
import { PostDetail } from './post-detail';
import { PostRow } from './post-row';
import { HandSendControls } from './hand-send-dialog';
import { PostSection } from './post-section';
import { HandEmailStatus, RescueControls } from './rescue-dialog';

type Profile = { id: string; label: string; state: 'draft' | 'published' };

const LISTS: { value: PostList; label: string }[] = [
  { value: 'matches', label: 'Matches' },
  { value: 'held', label: 'Held' },
  { value: 'review', label: 'Review' },
  { value: 'disqualified', label: 'Disqualified' },
  { value: 'junk', label: 'Junk' },
];

type DayKind = Extract<EmptyKind, { weekHref: string }>['kind'];
type WeekKind =
  | 'no-matches-7d'
  | 'no-held-7d'
  | 'no-review-7d'
  | 'no-disqualified-7d'
  | 'no-junk-7d';

const EMPTY: Record<PostList, { day: DayKind; week: WeekKind }> = {
  matches: { day: 'no-matches-24h', week: 'no-matches-7d' },
  held: { day: 'no-held-24h', week: 'no-held-7d' },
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
 * outcome is still review). A role on Disqualified for its blocked address gets none: a hand
 * send would be refused anyway.
 */
function rescueControl(f: {
  jobId: string;
  list: PostList;
  rows: MatchRow[];
  details: PostDetails | null;
  rescues: RescueRow[];
  /** Disqualified for its blocked contact address: a hand send would be refused anyway. */
  blockedAddress: boolean;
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
  if (f.blockedAddress || f.details?.emailReason === 'blocked_address')
    return null;
  if (f.rows.some((r) => r.reviewChoice != null)) return null;
  if (f.rows.some((r) => hasFailed(r.checks, 'blockedAuthor')))
    return <UnblockControls rows={f.rows} />;
  return <RescueControls jobId={jobId} mode="rescue" onClose={onClose} />;
}

/**
 * The open role's Email by hand button: a Matches or Held post role, not rescued and with no
 * decision, that another email covers, that the send fit holds back (or skipped for it at deploy,
 * `email_settled`, which `handRetry` also opens when its newest email was cancelled or skipped for
 * a reason that is not about the job), or that the user approved though the post is not surely
 * hiring (`not_sure`: the dialog then asks), with no hand email under way (none, cancelled, or
 * skipped and surely not sent). The hand rules (`email_hand_options`) still refuse what they refuse.
 */
function handSendControl(f: {
  jobId: string;
  list: PostList;
  rows: MatchRow[];
  details: PostDetails | null;
  handEmail: HandEmail | null;
  emailEnv?: EmailEnv;
  profileIds: string[];
  profileLabels: Record<string, string>;
  onSent: (jobId: string) => Promise<() => Promise<void>>;
}): React.ReactNode {
  const { details, handEmail } = f;
  if (
    (f.list !== 'matches' && f.list !== 'held') ||
    details?.kind !== 'post_role' ||
    details.rescue
  )
    return null;
  if (!f.rows.every((r) => r.decisionStatus == null)) return null;
  const ctx = emailContextFor(f.emailEnv ?? NO_EMAIL_ENV, {
    jobId: f.jobId,
    profileIds: f.profileIds,
    profileLabels: f.profileLabels,
  });
  // `not_sure` is any verdict short of hiring + sure: only Held holds approved unsure hiring
  // posts (on Matches it may be a not-hiring post, which the hand rules refuse).
  const unsure = details.emailReason === 'not_sure' && f.list === 'held';
  if (
    details.emailReason !== 'covered' &&
    !unsure &&
    !fitBlock(details.emailReason, ctx.settled) &&
    !(details.emailReason === 'email_settled' && handRetry(ctx.settled))
  )
    return null;
  if (
    handEmail &&
    handEmail.status !== 'cancelled' &&
    !(handEmail.status === 'skipped' && !handEmail.maybeSent)
  )
    return null;
  return (
    <HandSendControls
      jobId={f.jobId}
      onSent={f.onSent}
      covering={
        details.emailReason === 'covered'
          ? parseCovering(details.covering)
          : null
      }
      unsure={unsure}
    />
  );
}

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
  techLabel,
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
  techLabel: (code: string) => string;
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
              techLabel={techLabel}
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
  params,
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
  onHandSent,
}: {
  jobId: string;
  state: PostsViewState;
  /** The open list's read, for the open role's list facts (a blocked address). */
  params: ListParams;
  profiles: Profile[];
  labels: Labels;
  profileLabels: Record<string, string>;
  now: Date;
  userId: string;
  emailEnv?: EmailEnv;
  backHref: string;
  onClose: () => void;
  decide: Decide;
  onDecideJob: DecideJob;
  onHandSent: (jobId: string) => Promise<() => Promise<void>>;
}) {
  const listedBlocked = useBlockedAddress(params, jobId);
  const blockedAddress = state.list === 'disqualified' && listedBlocked;
  const { selected, allRows, details, handEmail, rescues } = useJobDetail(
    'posts',
    jobId,
    state.list,
    { userId, profiles },
    blockedAddress,
  );
  // In one profile, show that profile's reasons when it matched the job.
  const own = selected?.filter((r) => r.profileId === state.profile) ?? [];
  const detailRows = own.length ? own : (selected ?? []);
  // The open role's profiles, first-ranked first (its rows are best-first).
  const openProfileIds = [
    ...new Set((selected ?? []).map((r) => r.profileId).filter(Boolean)),
  ] as string[];
  const emailRowOpen = emailRow(allRows);
  const emailChecks = emailRowOpen
    ? {
        checks: emailRowOpen.checks,
        reviewedRule: reviewedRule(emailRowOpen),
      }
    : undefined;
  const techNames = new Map(labels.techs.map((t) => [t.value, t.label]));
  const techLabel = (code: string) => techNames.get(code) ?? code;
  const sendHeld =
    details?.kind === 'post_role' &&
    fitBlock(
      details.emailReason,
      emailContextFor(emailEnv ?? NO_EMAIL_ENV, {
        jobId,
        profileIds: openProfileIds,
        profileLabels,
      }).settled,
    ) != null;
  const rescue = rescueControl({
    jobId,
    list: state.list,
    rows: detailRows,
    details,
    rescues,
    blockedAddress,
    onClose,
  });
  const handSend = handSendControl({
    jobId,
    list: state.list,
    rows: detailRows,
    details,
    handEmail,
    emailEnv,
    profileIds: openProfileIds,
    profileLabels,
    onSent: onHandSent,
  });
  // The rescue and Email by hand buttons, and under them what became of the post's hand email.
  const handText = handEmail ? handEmailText(handEmail) : null;
  const rescueArea =
    rescue || handSend || handText ? (
      <>
        {rescue}
        {handSend}
        {handEmail && handText && <HandEmailStatus email={handEmail} />}
      </>
    ) : null;
  // A live rescue with no decision is decided like any match, match rows or none (a Junk
  // rescue has none).
  const openRescue = rescues.find((r) => r.jobId === jobId);
  // Held and Matches are decided alike, except while the role's hand email is live: the claim
  // skips an email whose job was decided, so a decision would cancel it. Cancel email comes first.
  const emailLive =
    handEmail?.status === 'pending' || handEmail?.status === 'sending';
  const decides =
    (state.list === 'matches' || state.list === 'held') && !emailLive;
  const decidableRescue =
    decides &&
    Boolean(details?.rescue) &&
    openRescue !== undefined &&
    openRescue.decisionStatus == null;
  // Decided since the list showed it (the browser's Back): no decisions or rescue, a way to
  // Applications instead.
  const decided = isDecided(selected);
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
        state={state}
        onDecideJob={decidableRescue ? onDecideJob : undefined}
      />
    ) : (
      <div className="flex flex-col gap-6">
        <BackLink href={backHref} onBack={onClose} />
        <MatchEmpty kind="not-found" />
      </div>
    );
  const destination = reviewDestination(details);
  const approve =
    state.list !== 'review'
      ? {}
      : destination === 'held_sure'
        ? {
            approveLabel: 'Approve, email it',
            approvedText: 'Approved, in Held',
          }
        : destination === 'held_unsure'
          ? { approveLabel: 'Move to Held', approvedText: 'Moved to Held' }
          : {};
  return (
    <MatchDetail
      {...approve}
      rows={detailRows}
      labels={labels}
      profileLabels={profileLabels}
      now={now}
      userId={userId}
      backHref={backHref}
      onBack={onClose}
      scope="posts"
      sendHeld={sendHeld}
      onDecide={state.list === 'review' && !decided ? decide : undefined}
      onDecideJob={
        !decided && (decides || state.list === 'review')
          ? onDecideJob
          : undefined
      }
      onReport={reportMismatchAction}
      postings={[]}
      actions={
        decided || details || rescueArea ? (
          <>
            {decided && selected ? (
              <DecidedNotice rows={selected} />
            ) : (
              rescueArea
            )}
            {details && (
              <PostSection
                details={details}
                now={now}
                emailEnv={emailEnv}
                profileIds={openProfileIds}
                profileLabels={profileLabels}
                state={state}
                emailChecks={emailChecks}
                techLabel={techLabel}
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
  const now = useNow(nowIso);
  const defaults = { tab: '24h', profile: defaultProfile(profiles) } as const;
  // The profile falls back to the default one (readPostsView) before the key is built.
  const view = useListView({
    read: (q) => readPostsView(q, profiles),
    href: (next: PostsViewState) => postsViewStateHref(next, defaults),
    toParams: postsListParams,
    profiles,
  });
  const { state, params, href, go, counts, isDraft } = view;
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
  const profileLabels = labelsOf(profiles);
  const techNames = new Map(labels.techs.map((t) => [t.value, t.label]));

  return (
    <div className="flex flex-col gap-4">
      <h1 className={cn('text-title-3', state.job && 'hidden md:block')}>
        Social posts
      </h1>
      <div className={cn(state.job && 'hidden md:block')}>
        <SourceSwitch current="posts" tabs={tabs} />
      </div>
      {notice}
      <ListColumns
        job={state.job}
        columnRef={view.listColumn.ref}
        listId={listKey(params).join('|')}
        draftProfile={isDraft ? params.profile : null}
        onRetry={view.retryCounts}
        filters={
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
            profileItems={profileItems(profiles)}
            profile={state.profile}
            onProfile={(profile) => go({ profile })}
            sourceItems={isDraft ? null : []}
            source="all"
            onSource={() => undefined}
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
          <PostListPane
            params={params}
            state={state}
            href={href}
            onOpen={(job) => go({ job })}
            onWeek={() => go({ tab: '7d', job: null })}
            now={now}
            emailEnv={emailEnv}
            profileLabels={profileLabels}
            techLabel={(c) => techNames.get(c) ?? c}
            scrollRoot={view.listColumn.root}
          />
        }
        detailTitle="Couldn't load this post."
        detail={
          state.job && (
            <OpenPost
              jobId={state.job}
              state={state}
              params={params}
              profiles={profiles}
              labels={labels}
              profileLabels={profileLabels}
              now={now}
              userId={userId}
              emailEnv={emailEnv}
              backHref={view.backHref}
              onClose={view.close}
              decide={view.decide}
              onDecideJob={view.decideJob}
              onHandSent={view.handSent}
            />
          )
        }
      />
    </div>
  );
}
