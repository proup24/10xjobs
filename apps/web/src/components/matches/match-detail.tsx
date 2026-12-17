'use client';

import { Check, ChevronLeft, CircleHelp, CircleX } from 'lucide-react';
import Link from 'next/link';
import { QueryClientContext } from '@tanstack/react-query';
import { useContext, useState } from 'react';
import { toast } from 'sonner';
import type { DismissReason } from '@xjobs/database/enums';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TextLink } from '@/components/ui/text';
import {
  checkLines,
  fieldLabel,
  notCheckedText,
  ruleLabel,
  type Labels,
} from '@/lib/matches/checks';
import {
  conflictLines,
  factLines,
  factQuotes,
  scopeQuotes,
  stackLines,
  type ConflictField,
  type FactLine,
} from '@/lib/matches/facts';
import { sendFit } from '@xjobs/database/matches';
import { emailRow, reviewedRule, sendFitText } from '@/lib/posts/email-reason';
import { postedPhrase } from '@/lib/matches/freshness';
import { setViewed } from '@/lib/lists/cache-edits';
import type { DetailScope } from '@/lib/lists/keys';
import { groupByJob, type MatchRow } from '@/lib/matches/group';
import { markViewed } from '@/lib/matches/mark-viewed';
import type { JobPosting } from '@/lib/matches/postings';
import type { ReportField } from '@/lib/matches/report';
import {
  channelBadges,
  isLinkedinJobBoard,
  sourceText,
} from '@/lib/matches/sources';
import { isHttpUrl } from '@/lib/setup/answers';
import type { SaveResult } from '@/lib/setup/save-result';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { DismissDialog } from './dismiss-dialog';
import { inPlace } from '@/lib/lists/plain-click';
import { JobPostings, MergedBadge } from './job-postings';
import { ReportDialog, type Report } from './report-dialog';

const NOT_STATED = 'Not stated';

export type ReviewChoice = 'qualified' | 'rejected';
export type Decide = (d: {
  matchId: string;
  choice: ReviewChoice;
}) => Promise<SaveResult>;

const DECIDED: Record<ReviewChoice, string> = {
  qualified: 'Moved to matches',
  rejected: 'Rejected',
};

/** The conflicts that bear on each fact a review can rest on. */
const FIELD_CONFLICTS: Record<string, ConflictField[]> = {
  seniority: ['seniority'],
  yearsRequired: ['seniority'],
  openings: ['arrangement', 'places'],
  salary: ['salary'],
  contractType: ['contractType'],
};

/**
 * The report field for each fact a review can rest on. Tech stack, languages and work
 * authorization have no line in the facts list: the review is where they can be reported.
 */
const REVIEW_REPORT_FIELDS: Record<string, ReportField> = {
  position: 'role',
  isSoftwareEngineeringRole: 'role',
  seniority: 'seniority',
  yearsRequired: 'yearsRequired',
  openings: 'places',
  salary: 'salary',
  contractType: 'contractType',
  techStack: 'techStack',
  requiredLanguages: 'requiredLanguages',
  workAuthorization: 'workAuthorization',
};

/**
 * Why a job is in review: the rule that would have rejected it, the fact it was unsure
 * of with the description's words for it, and the listing's value when the listing disagreed,
 * with "Report a mismatch" on that fact. Then the two decisions; Reject asks first.
 */
function ReviewReason({
  row,
  onDecide,
  onReport,
  approveLabel = 'Move to matches',
  approvedText = DECIDED.qualified,
}: {
  row: MatchRow;
  onDecide?: Decide;
  onReport?: Report;
  approveLabel?: string;
  approvedText?: string;
}) {
  const [pending, setPending] = useState(false);
  const field = row.reviewField ?? '';
  const reportField = REVIEW_REPORT_FIELDS[field];
  const quotes = factQuotes(row.facts, field);
  const conflicts = conflictLines(row.conflicts);
  const listing = (FIELD_CONFLICTS[field] ?? [])
    .map((f) => conflicts[f])
    .filter((x): x is string => Boolean(x));

  /** Saves and reports the decision; false when it was not saved. */
  const decide = async (choice: ReviewChoice): Promise<boolean> => {
    if (!onDecide) return false;
    let result: SaveResult;
    try {
      result = await onDecide({ matchId: row.matchId, choice });
    } catch {
      result = { status: 'failed' };
    }
    if (result.status === 'saved') {
      toast.success(choice === 'qualified' ? approvedText : DECIDED[choice]);
      return true;
    }
    toast.error(
      result.status === 'invalid' && result.errors._form
        ? result.errors._form
        : "Couldn't save your decision. Try again.",
    );
    return false;
  };

  return (
    <Section title="Why it's in review">
      <dl className="flex flex-col gap-2">
        <div className="flex flex-col">
          <dt className="text-muted-foreground">Would be rejected by</dt>
          <dd>{ruleLabel(row.reviewRule) ?? row.reviewRule}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">Unsure about</dt>
          <dd>{fieldLabel(field)}</dd>
          {quotes.map((q) => (
            <dd
              key={q}
              className="border-l-2 border-border pl-3 break-words whitespace-pre-line"
            >
              {`“${q}”`}
            </dd>
          ))}
          {quotes.length === 0 && (
            <dd className="text-muted-foreground">
              The description has no words for it to quote.
            </dd>
          )}
          {listing.map((l) => (
            <dd key={l} className="text-muted-foreground">
              {l}
            </dd>
          ))}
          {onReport && reportField && (
            <dd>
              <ReportDialog
                jobId={row.jobId}
                field={reportField}
                label={fieldLabel(field)}
                onReport={onReport}
              />
            </dd>
          )}
        </div>
      </dl>
      {onDecide && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            loading={pending}
            onClick={async () => {
              setPending(true);
              try {
                await decide('qualified');
              } finally {
                setPending(false);
              }
            }}
          >
            {approveLabel}
          </Button>
          <ConfirmDialog
            trigger={
              <Button variant="destructive" disabled={pending}>
                Reject
              </Button>
            }
            title="Reject"
            description="Reject this job? It will leave your review list."
            confirmLabel="Reject"
            destructive
            onConfirm={async () => {
              // Keep the dialog open on a failure; the toast has said why.
              if (!(await decide('rejected'))) throw new Error('not saved');
            }}
            onError={() => undefined}
          />
        </div>
      )}
    </Section>
  );
}

/**
 * The links that leave for the job's own pages, in a new tab. Either one marks the job
 * viewed; the tab opens at once and, once the write is done, the job reads as viewed in the
 * query cache of the lists `scope` reaches (`setViewed`).
 */
export function PostLinks({
  postingUrl,
  applyUrl,
  userId,
  jobId,
  scope,
}: {
  postingUrl: string | null;
  applyUrl: string | null;
  userId: string;
  jobId: string;
  /** The page the job is open on: its cached lists mark the job viewed. */
  scope: DetailScope;
}) {
  // Read from the context: a test may render the detail without a client.
  const qc = useContext(QueryClientContext);
  const onClick = () => {
    void markViewed(createSupabaseBrowserClient(), userId, jobId).then(() => {
      if (qc) setViewed(qc, scope, jobId);
    });
  };
  return (
    <div className="flex flex-wrap gap-2">
      {postingUrl && (
        <a
          href={postingUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClick}
          className={buttonVariants()}
        >
          Open post
        </a>
      )}
      {applyUrl && isHttpUrl(applyUrl) && (
        <a
          href={applyUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClick}
          className={buttonVariants({ variant: 'outline' })}
        >
          Apply
        </a>
      )}
    </div>
  );
}

export type DecideJob = (
  status: 'applied' | 'dismissed' | 'expired',
  extra?: { reason?: DismissReason; note?: string },
) => Promise<boolean>;

/**
 * "Applied", "Not for me" and "Expired" on a match. Applied and Expired decide at once
 * and share one saving state; Not for me asks for an optional reason first.
 */
export function JobDecision({ onDecideJob }: { onDecideJob: DecideJob }) {
  const [saving, setSaving] = useState<'applied' | 'expired' | null>(null);
  const [asking, setAsking] = useState(false);
  const pending = saving !== null;
  const decide = async (status: 'applied' | 'expired') => {
    setSaving(status);
    try {
      await onDecideJob(status);
    } finally {
      setSaving(null);
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="secondary"
        loading={saving === 'applied'}
        disabled={pending}
        onClick={() => decide('applied')}
      >
        Applied
      </Button>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() => setAsking(true)}
      >
        Not for me
      </Button>
      <Button
        variant="outline"
        loading={saving === 'expired'}
        disabled={pending}
        onClick={() => decide('expired')}
      >
        Expired
      </Button>
      <DismissDialog
        open={asking}
        onOpenChange={setAsking}
        onConfirm={(extra) => onDecideJob('dismissed', extra)}
      />
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-title-5">{title}</h3>
      {children}
    </section>
  );
}

function TechList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-muted-foreground">{title}</p>
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

/** Below `md`, where the list is hidden while a job is open: the way back to it. */
export function BackLink({
  href,
  label = 'Back to matches',
  onBack,
}: {
  href: string;
  label?: string;
  /** Closes the job in place instead of navigating to `href`. */
  onBack?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={inPlace(onBack)}
      className="inline-flex w-fit items-center gap-1 rounded-sm text-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:hidden"
    >
      <ChevronLeft aria-hidden />
      {label}
    </Link>
  );
}

/** The selected job: facts first, then why it matched, then the description. */
export function MatchDetail({
  rows,
  labels,
  profileLabels,
  now,
  userId,
  backHref,
  backLabel,
  actions,
  onDecide,
  onDecideJob,
  onReport,
  postings = [],
  listed,
  scope,
  onBack,
  sendHeld = false,
  approveLabel,
  approvedText,
}: {
  /** The job's rows, one per matching profile; non-empty. */
  rows: MatchRow[];
  labels: Labels;
  profileLabels: Record<string, string>;
  now: Date;
  userId: string;
  backHref: string;
  /** The back link's text; "Back to matches" by default. */
  backLabel?: string;
  /** The page's own actions on the job, under the post links (Applications). */
  actions?: React.ReactNode;
  /** Records a decision on a review row; the buttons show only with it. */
  onDecide?: Decide;
  /** Marks the job applied, not for me or expired; the buttons show only with it, on matches. */
  onDecideJob?: DecideJob;
  /** Logs a mismatch on a fact; the report buttons show only with it. */
  onReport?: Report;
  /** The postings merged into the job; the section shows for two or more. */
  postings?: JobPosting[];
  /**
   * The job's time as its list row has it (a job posted in several places is timed by the place
   * that fits); the job's own time without it.
   */
  listed?: { postedAt: Date; postedExact: boolean };
  /** The page the job is open on, whose query cache marks the job viewed (PostLinks). */
  scope: DetailScope;
  /** The back link closes the job in place instead of navigating. */
  onBack?: () => void;
  /** The role's email is held by the send fit: the line of the check that held it says so (posts). */
  sendHeld?: boolean;
  /** The review approve button's text and its toast; "Move to matches" by default. */
  approveLabel?: string;
  approvedText?: string;
}) {
  const [profileId, setProfileId] = useState(rows[0]?.profileId);
  // The caller chose which rows to show; a closed job it passes still shows.
  const [grouped] = groupByJob(rows, { keepClosed: true });
  if (!grouped) return null;
  const job = listed
    ? {
        ...grouped,
        postedAt: listed.postedAt,
        postedExact: listed.postedExact,
      }
    : grouped;
  const first = job.rows[0];
  const shown = job.rows.find((r) => r.profileId === profileId) ?? first;
  const facts = factLines(first);
  const conflicts = conflictLines(first.conflicts);
  const techLabels = new Map(labels.techs.map((t) => [t.value, t.label]));
  const stack = stackLines(shown.checks, (c) => techLabels.get(c) ?? c);
  const lines = checkLines(shown.checks, labels);
  const scopeWords = scopeQuotes(shown.facts);
  // Each profile has its own blocker; the one shown marks its own line.
  // Only a row that could be emailed can hold the email (a review or rejected row never does).
  const held =
    sendHeld && emailRow([shown])
      ? sendFit(shown.checks, reviewedRule(shown))
      : null;
  const heldRule =
    held?.code === 'location_unconfirmed'
      ? 'location'
      : held?.code === 'lead_stack_uncovered'
        ? 'stack'
        : null;
  // `outcome` is the engine's; the user's decision is `reviewChoice`. Only an undecided
  // review row is in review: one the user moved to Matches reads as a match.
  const inReview =
    shown.outcome === 'review' &&
    shown.reviewChoice == null &&
    Boolean(shown.reviewRule);
  const accepted =
    shown.outcome === 'review' && shown.reviewChoice === 'qualified';
  const sources = sourceText(job.channels);
  // Which LinkedIn actors saw the job; the source line names the rest.
  const actorBadges = channelBadges(job.channels.filter(isLinkedinJobBoard));
  const profileLabel = (id: string) => profileLabels[id] ?? 'Profile';

  const factRows: [string, FactLine | null, ConflictField | null][] = [
    ['Role', facts.role, null],
    ['Seniority', facts.seniority, 'seniority'],
    ['Arrangement', facts.arrangement, 'arrangement'],
    ['Places', facts.places, 'places'],
    ['Contract type', facts.contractType, 'contractType'],
    ['Engagement', facts.engagement, null],
    ['Salary', facts.salary, 'salary'],
  ];
  const noStack =
    stack.builtOn.length + stack.missing.length + stack.nice.length === 0;

  return (
    <article className="flex min-w-0 flex-col gap-6">
      <BackLink href={backHref} label={backLabel} onBack={onBack} />

      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="min-w-0 text-title-3 break-words">{first.title}</h2>
          <MergedBadge postings={postings} />
        </div>
        <p>
          {first.companyUrl ? (
            <TextLink
              href={first.companyUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {first.companyName}
            </TextLink>
          ) : (
            first.companyName
          )}
          {first.location && (
            <span className="text-muted-foreground"> · {first.location}</span>
          )}
        </p>
        <p className="text-muted-foreground">
          {`posted ${postedPhrase(job, now)}${sources ? ` on ${sources}` : ''}`}
        </p>
        {actorBadges.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {actorBadges.map((text) => (
              <Badge key={text} variant="outline">
                {text}
              </Badge>
            ))}
          </div>
        )}
      </header>

      <JobPostings postings={postings} places={first.places} now={now} />

      <PostLinks
        postingUrl={first.postingUrl}
        applyUrl={first.applyUrl}
        userId={userId}
        jobId={first.jobId}
        scope={scope}
      />

      {onDecideJob && !inReview && <JobDecision onDecideJob={onDecideJob} />}

      {actions}

      {inReview && (
        <ReviewReason
          key={shown.matchId}
          row={shown}
          onDecide={onDecide}
          onReport={onReport}
          approveLabel={approveLabel}
          approvedText={approvedText}
        />
      )}

      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        {factRows.map(([term, value, field]) => (
          <div key={term} className="flex flex-col items-start">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className={value ? undefined : 'text-muted-foreground'}>
              {value?.text ?? NOT_STATED}
            </dd>
            {value?.source === 'linkedin' && (
              <Badge variant="secondary">From the listing</Badge>
            )}
            {field && conflicts[field] && (
              <p className="text-muted-foreground">{conflicts[field]}</p>
            )}
          </div>
        ))}
      </dl>
      {onReport && (
        <div className="-mt-4">
          <ReportDialog jobId={first.jobId} onReport={onReport} />
        </div>
      )}

      <Separator />

      {job.rows.length > 1 && (
        <Tabs
          value={shown.profileId}
          onValueChange={(v) => setProfileId(String(v))}
        >
          <TabsList aria-label="Matched profiles">
            {job.rows.map((r) => (
              <TabsTrigger key={r.profileId} value={r.profileId}>
                {profileLabel(r.profileId)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}

      {stack.known && (
        <Section title="Tech stack">
          {noStack ? (
            <p className="text-muted-foreground">
              Nothing in the job to compare with your stack.
            </p>
          ) : (
            <>
              <TechList title="Built on" items={stack.builtOn} />
              <TechList title="Missing" items={stack.missing} />
              <TechList title="Nice to have" items={stack.nice} />
            </>
          )}
        </Section>
      )}

      <Section
        title={`${inReview ? 'Checks' : 'Why it matched'} · ${profileLabel(shown.profileId)}`}
      >
        {accepted && (
          <p className="text-muted-foreground">You moved this from review.</p>
        )}
        <ul className="flex flex-col gap-1.5">
          {lines.map((l) => (
            <li key={l.rule} className="flex items-start gap-2">
              {held && l.rule === heldRule ? (
                <CircleHelp
                  aria-label="Held the email"
                  className="mt-0.5 shrink-0 text-warning"
                >
                  <title>Held the email</title>
                </CircleHelp>
              ) : l.mark === 'pass' ? (
                <Check
                  aria-label="Pass"
                  className="mt-0.5 shrink-0 text-success"
                />
              ) : l.mark === 'fail' && accepted ? (
                // The check that sent it to review, which the user overruled.
                <CircleX
                  aria-label="Sent to review"
                  className="mt-0.5 shrink-0 text-muted-foreground"
                />
              ) : l.mark === 'fail' ? (
                <CircleX
                  aria-label="Fail"
                  className="mt-0.5 shrink-0 text-destructive"
                />
              ) : (
                <CircleHelp
                  aria-label="Unknown"
                  className="mt-0.5 shrink-0 text-warning"
                />
              )}
              <span>
                <span className="font-medium">{l.label}</span>
                {l.unsure && (
                  <span className="text-muted-foreground"> (unsure)</span>
                )}
                <span className="text-muted-foreground"> · </span>
                <span>
                  {held && l.rule === heldRule
                    ? sendFitText(held, (c) => techLabels.get(c) ?? c)
                    : l.text}
                </span>
                {l.rule === 'location' &&
                  scopeWords.map((q) => (
                    <span
                      key={q}
                      className="mt-1 block border-l-2 border-border pl-3 break-words whitespace-pre-line text-muted-foreground"
                    >
                      {`“${q}”`}
                    </span>
                  ))}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">{notCheckedText()}</p>
      </Section>

      <Separator />

      <Section title="Description">
        <p className="whitespace-pre-line">
          {first.descriptionText || NOT_STATED}
        </p>
      </Section>
    </article>
  );
}
