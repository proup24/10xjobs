'use client';

import { useQuery } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { normalizeAddress } from '@xjobs/email';
import { DISMISS_REASON_LABELS } from '@xjobs/database/enums';
import { ListColumns } from '@/components/lists/list-columns';
import { ScrollSentinel } from '@/components/lists/scroll-sentinel';
import {
  BackLink,
  MatchDetail,
  PostLinks,
} from '@/components/matches/match-detail';
import { DismissDialog } from '@/components/matches/dismiss-dialog';
import { JobPostings, MergedBadge } from '@/components/matches/job-postings';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  APP_STATUSES,
  appViewHref,
  isAppStatus,
  readAppView,
  viewForJob,
  type AppStatus,
  type AppView,
} from '@/lib/applications/view-state';
import { fetchAppCounts, type DecisionRow } from '@/lib/lists/fetch';
import { appCountsKey, appsKey } from '@/lib/lists/keys';
import { countText } from '@/lib/lists/profile-items';
import {
  STATUS_LABELS,
  useAppDecisions,
  type AppSave,
} from '@/lib/lists/use-app-decisions';
import { useAppDecision, useAppJobDetail } from '@/lib/lists/use-job-detail';
import { useNow } from '@/lib/lists/use-now';
import { useAppsList } from '@/lib/lists/use-paged-list';
import { usePhoneScroll } from '@/lib/lists/use-phone-scroll';
import { useViewUrl } from '@/lib/lists/use-view-url';
import { useListColumn } from '@/lib/lists/wide-screen';
import type { Labels } from '@/lib/matches/checks';
import { timeAgo } from '@/lib/matches/freshness';
import type { JobPosting } from '@/lib/matches/postings';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { EmailRecordSection } from './email-record';
import { DecisionRowLink, decisionTitle, dismissReason } from './decision-row';

const EMPTY_TEXT: Record<AppStatus, string> = {
  applied: 'Jobs you mark applied show here',
  dismissed: 'Jobs you mark not for me show here',
  expired: 'Jobs you mark expired show here',
};

const BACK_LABEL = 'Back to applications';

const MOVE_BACK_TEXT =
  'Move back to Matches? It shows there again only if it still matches and was seen in the last 7 days.';

function Nothing({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  );
}

/** A decided job whose match is gone: what the decision row knows, with no match section. */
function JobHeader({
  row,
  userId,
  backHref,
  onBack,
  actions,
  postings,
  now,
}: {
  row: DecisionRow;
  userId: string;
  backHref: string;
  onBack: () => void;
  actions: React.ReactNode;
  /** The postings merged into the job; the section shows for two or more. */
  postings: JobPosting[];
  now: Date;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-6">
      <BackLink href={backHref} label={BACK_LABEL} onBack={onBack} />
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="min-w-0 text-title-3 break-words">
            {decisionTitle(row)}
          </h2>
          <MergedBadge postings={postings} />
        </div>
        {(row.companyName || row.location) && (
          <p>
            {row.companyName}
            {row.location && (
              <span className="text-muted-foreground"> · {row.location}</span>
            )}
          </p>
        )}
      </header>
      <JobPostings postings={postings} now={now} />
      <PostLinks
        postingUrl={row.postingUrl}
        applyUrl={row.applyUrl}
        userId={userId}
        jobId={row.jobId}
        scope="applications"
      />
      {actions}
    </article>
  );
}

type Save = AppSave;

/** The decision and the ways to change or undo it. */
function DecisionActions({
  row,
  now,
  onSave,
  onClear,
}: {
  row: DecisionRow;
  now: Date;
  onSave: Save;
  /** Removes the decision; rejects when it was not removed. */
  onClear(): Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const { status } = row;
  const reason = dismissReason(row);
  const note = row.note as string | null;
  const ago = timeAgo(new Date(row.decidedAt), now);

  const heading = {
    applied: `Applied ${ago}`,
    dismissed: `Not for me · ${ago}`,
    expired: `Marked expired ${ago}`,
  }[status];

  const moveBack = (
    <ConfirmDialog
      trigger={
        <Button variant="outline" disabled={pending}>
          Move back to Matches
        </Button>
      }
      title="Move back to Matches"
      description={MOVE_BACK_TEXT}
      confirmLabel="Move back"
      onConfirm={onClear}
      onError={() => undefined}
    />
  );

  const markApplied = (
    <Button
      variant="secondary"
      loading={pending}
      onClick={async () => {
        setPending(true);
        try {
          await onSave({ status: 'applied' });
        } finally {
          setPending(false);
        }
      }}
    >
      Mark applied
    </Button>
  );

  const moveToNotForMe = (variant: 'secondary' | 'outline') => (
    <Button
      variant={variant}
      disabled={pending}
      onClick={() => setDismissing(true)}
    >
      Move to Not for me
    </Button>
  );

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-title-5">{heading}</h3>
        {row.closed && <Badge variant="secondary">Closed</Badge>}
      </div>
      {status === 'dismissed' && (
        <dl className="flex flex-col gap-2">
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Reason</dt>
            <dd>{reason ? DISMISS_REASON_LABELS[reason] : 'No reason'}</dd>
          </div>
          {note && (
            <div className="flex flex-col">
              <dt className="text-muted-foreground">Note</dt>
              <dd className="break-words whitespace-pre-line">{note}</dd>
            </div>
          )}
        </dl>
      )}
      <div className="flex flex-wrap gap-2">
        {status === 'applied' && moveToNotForMe('secondary')}
        {status === 'dismissed' && (
          <>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setDismissing(true)}
            >
              Edit reason
            </Button>
            {markApplied}
          </>
        )}
        {status === 'expired' && (
          <>
            {markApplied}
            {moveToNotForMe('outline')}
          </>
        )}
        {moveBack}
      </div>
      <DismissDialog
        open={dismissing}
        onOpenChange={setDismissing}
        initial={status === 'dismissed' ? { reason, note } : undefined}
        onConfirm={(extra) => onSave({ status: 'dismissed', ...extra })}
      />
    </section>
  );
}

/** One status, read a page at a time: its rows, then the sentinel that loads the next page. */
function StatusListPane({
  status,
  openJob,
  hrefFor,
  onOpen,
  now,
  scrollRoot,
}: {
  status: AppStatus;
  openJob: string | null;
  hrefFor: (job: string) => string;
  onOpen: (job: string) => void;
  now: Date;
  /** The column the list scrolls in from `md` up; the viewport below it. */
  scrollRoot?: RefObject<HTMLDivElement | null>;
}) {
  const { rows, emails, hasMore, loadMore, loadingMore, fetching } =
    useAppsList(status);
  if (rows.length === 0) return <Nothing title={EMPTY_TEXT[status]} />;
  return (
    <>
      <ul aria-label={STATUS_LABELS[status]} className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.jobId}>
            <DecisionRowLink
              row={row}
              href={hrefFor(row.jobId)}
              onOpen={() => onOpen(row.jobId)}
              selected={row.jobId === openJob}
              email={emails[row.jobId] ?? null}
              now={now}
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

/** The open job, read on its own (`useAppJobDetail`): never a list read. */
function OpenApplication({
  jobId,
  userId,
  gmailFrom,
  labels,
  profileLabels,
  now,
  backHref,
  onBack,
  blockedAddresses,
  onSave,
  onClear,
}: {
  jobId: string;
  userId: string;
  gmailFrom: Promise<string | null>;
  labels: Labels;
  profileLabels: Record<string, string>;
  now: Date;
  backHref: string;
  onBack: () => void;
  blockedAddresses: string[];
  onSave: (row: DecisionRow) => Save;
  onClear: (row: DecisionRow) => () => Promise<void>;
}) {
  const { selected, postings, decision, email } = useAppJobDetail(
    jobId,
    userId,
  );
  if (!decision)
    return (
      <div className="flex flex-col gap-6">
        <BackLink href={backHref} label={BACK_LABEL} onBack={onBack} />
        <Nothing
          title="This job isn't in your applications"
          description="It may have been moved back to Matches."
        />
      </div>
    );
  const actions = (
    <>
      {email && (
        <EmailRecordSection
          key={jobId}
          email={email}
          gmailFrom={gmailFrom}
          blocked={blockedAddresses.includes(
            normalizeAddress(email.toAddress) ?? '',
          )}
          now={now}
        />
      )}
      <DecisionActions
        key={`${jobId}:${decision.status}`}
        row={decision}
        now={now}
        onSave={onSave(decision)}
        onClear={onClear(decision)}
      />
    </>
  );
  return selected.length > 0 ? (
    <MatchDetail
      key={jobId}
      rows={selected}
      labels={labels}
      profileLabels={profileLabels}
      now={now}
      userId={userId}
      backHref={backHref}
      backLabel={BACK_LABEL}
      onBack={onBack}
      actions={actions}
      postings={postings}
      scope="applications"
    />
  ) : (
    <JobHeader
      row={decision}
      userId={userId}
      backHref={backHref}
      onBack={onBack}
      actions={actions}
      postings={postings}
      now={now}
    />
  );
}

/**
 * The Applications page: the user's applied, not-for-me or expired jobs beside the selected one
 * from `md` up, one or the other below it. The view lives in the URL and changes in place; the
 * shown status is read a page at a time, the counts and the open job on their own, all through
 * the query cache (the server prefetch fills the URL's).
 */
export function ApplicationsView({
  now: nowIso,
  userId,
  labels,
  profileLabels,
  gmailFrom,
  blockedAddresses = [],
}: {
  /** The server render's time. */
  now: string;
  userId: string;
  labels: Labels;
  profileLabels: Record<string, string>;
  /**
   * The connected Gmail address the emails link to (null when it can't be read), as the server's
   * promise: only the open job's email waits for it.
   */
  gmailFrom: Promise<string | null>;
  /** The user's blocked addresses, normalized. */
  blockedAddresses?: string[];
}) {
  const now = useNow(nowIso);
  const [url, setView] = useViewUrl(readAppView, appViewHref);
  /** The view as the URL has it now: a save's answer may come after the user moved on. */
  const current = () => readAppView(new URLSearchParams(window.location.search));
  // On a phone a job opens at the top and closing it puts the list back where it was.
  const leaving = usePhoneScroll(url.job);
  const show = (next: AppView) => {
    leaving(current().job, next.job);
    setView(next);
  };
  const listColumn = useListColumn();
  // A link naming a job under another status shows the tab the job is listed in.
  const openDecision = useAppDecision(url.job, userId);
  const state = viewForJob(url, openDecision ? [openDecision] : []);
  const href = (next: Partial<AppView>) => appViewHref({ ...state, ...next });
  const go = (next: Partial<AppView>) => show({ ...state, ...next });

  const [supabase] = useState(createSupabaseBrowserClient);
  const counts = useQuery({
    queryKey: appCountsKey(),
    queryFn: () => fetchAppCounts(supabase),
  });
  const { save, clear } = useAppDecisions(show, current);
  const backHref = href({ job: null });
  const close = () => go({ job: null });

  return (
    <div className="flex flex-col gap-4">
      <h1 className={cn('text-title-3', state.job && 'hidden md:block')}>
        Applications
      </h1>
      <ListColumns
        job={state.job}
        columnRef={listColumn.ref}
        listId={appsKey(state.status).join('|')}
        onRetry={() => {
          if (counts.isError) void counts.refetch();
        }}
        filters={
          <Tabs
            value={state.status}
            onValueChange={(v) => {
              if (isAppStatus(v)) go({ status: v, job: null });
            }}
          >
            <TabsList aria-label="Status" className="w-full">
              {APP_STATUSES.map((status) => (
                <TabsTrigger key={status} value={status}>
                  {STATUS_LABELS[status]} ({countText(counts.data?.[status])})
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
        list={
          <StatusListPane
            status={state.status}
            openJob={state.job}
            hrefFor={(job) => href({ job })}
            onOpen={(job) => go({ job })}
            now={now}
            scrollRoot={listColumn.root}
          />
        }
        pick={
          <Nothing
            title="Choose a job"
            description="Its details and your decision show here."
          />
        }
        detailTitle="Couldn't load this job."
        detail={
          state.job && (
            <OpenApplication
              jobId={state.job}
              userId={userId}
              gmailFrom={gmailFrom}
              labels={labels}
              profileLabels={profileLabels}
              now={now}
              backHref={backHref}
              onBack={close}
              blockedAddresses={blockedAddresses}
              onSave={save}
              onClear={clear}
            />
          )
        }
      />
    </div>
  );
}
