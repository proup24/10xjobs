import Link from 'next/link';
import {
  POST_VERDICT_REASON_LABELS,
  POST_VERDICT_REASONS,
} from '@xjobs/database/enums';
import { Badge } from '@/components/ui/badge';
import { MissingLine } from '@/components/matches/match-row';
import { arrangementLine } from '@/lib/matches/facts';
import { isNew, postedAge, timeAgo } from '@/lib/matches/freshness';
import {
  NO_EMAIL_ENV,
  emailContextFor,
  emailReasonText,
  coveredText,
  parseCovering,
  isEmailHold,
  waitingText,
  type EmailEnv,
} from '@/lib/posts/email-reason';
import type { PostExtras, PostListItem } from '@/lib/posts/load';
import type { PostList } from '@/lib/posts/view-state';
import { inPlace } from '@/lib/lists/plain-click';
import { cn } from '@/lib/utils';

/** The how-to-apply word for the row: the first stated way the row's wording covers. */
const APPLY_WORDS: Record<string, string> = {
  email: 'Email',
  external_link: 'Apply link',
  linkedin_job: 'Job board',
  connect_dm_comment: 'DM the author',
};

export function applyWord(kinds: string[] | null | undefined): string | null {
  for (const k of kinds ?? []) if (APPLY_WORDS[k]) return APPLY_WORDS[k];
  return null;
}

/** The verdict words for a dropped post. */
export const VERDICTS: Record<string, string> = {
  not_hiring: 'Not hiring',
  junk: 'Junk',
};

/** A reason code as short words; any other text as it is. */
export function reasonText(reason: string): string {
  const code = POST_VERDICT_REASONS.find((r) => r === reason);
  return code ? POST_VERDICT_REASON_LABELS[code] : reason;
}

/** The badge for a verdict the engine was not sure of; null for a sure one. */
export function NotSure({ confidence }: { confidence: unknown }) {
  return confidence === 'unsure' ? (
    <Badge variant="outline">Not sure</Badge>
  ) : null;
}

/** One post in a social posts tab: `MatchRowLink`'s layout plus the post's badges and reason. */
export function PostRow({
  item,
  list,
  extras,
  href,
  selected,
  now,
  failedReason,
  showProfiles,
  profileLabels,
  techLabel,
  emailEnv = NO_EMAIL_ENV,
  onOpen,
}: {
  item: PostListItem;
  list: PostList;
  extras: PostExtras | undefined;
  href: string;
  selected: boolean;
  now: Date;
  /** Disqualified only: the first failed check's reason. */
  failedReason: string | null;
  showProfiles: boolean;
  profileLabels: Record<string, string>;
  techLabel?: (code: string) => string;
  /** The page's sending facts, for the words under Email pending. */
  emailEnv?: EmailEnv;
  /** Opens the post in place on a plain click; `href` still serves a new tab. */
  onOpen?: () => void;
}) {
  const job = item.job;
  const first = job?.rows[0];
  const author = item.authorName ?? extras?.authorName ?? null;
  const title = item.title ?? (author ? `Post by ${author}` : 'LinkedIn post');
  const meta = [
    item.companyName,
    first?.location,
    first ? arrangementLine(first.facts) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const how = applyWord(extras?.applyKinds);
  // A blocked-address role is on Disqualified for its address alone: no failed check to show.
  const blocked = list === 'disqualified' && Boolean(item.blockedAddress);
  const reason = blocked
    ? emailReasonText('blocked_address')
    : list === 'disqualified'
      ? failedReason
      : null;
  const code = extras?.emailReason ?? null;
  const emailCtx = emailContextFor(emailEnv, {
    jobId: item.jobId,
    profileIds: item.profileIds,
    profileLabels,
  });
  // A live hand email is Being emailed: no automatic email's words beside it.
  const handLive = Boolean(extras?.handLive);
  const pending = !handLive && Boolean(extras?.emailPending);
  // A hold shows under the Email pending badge; a reason it will not go, on Matches and Held.
  const reasonList = !handLive && (list === 'matches' || list === 'held');
  const waiting = pending ? waitingText(code, emailCtx) : null;
  const covering =
    reasonList && code === 'covered' ? parseCovering(extras?.covering) : null;
  // `not_sure` is any verdict short of hiring + sure: only on Held is it an approved unsure
  // hiring post (a Matches role may be a rescued not-hiring post).
  const notEmailed = covering
    ? coveredText(covering)
    : reasonList &&
        code &&
        !isEmailHold(code) &&
        (code !== 'not_sure' || list === 'held')
      ? emailReasonText(code, emailCtx)
      : null;
  const age = job
    ? postedAge(job, now)
    : timeAgo(list === 'junk' ? item.firstSeenAt : item.postedAt, now);
  return (
    <Link
      href={href}
      // Opens in place; the href only serves a new tab, so nothing to prefetch.
      prefetch={false}
      onClick={inPlace(onOpen)}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border border-transparent p-3 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        selected && 'border-border bg-accent text-accent-foreground',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 font-medium">{title}</h3>
        {job?.viewed ? (
          <Badge variant="secondary">Viewed</Badge>
        ) : job && isNew(job, now) ? (
          <Badge variant="success">New</Badge>
        ) : null}
      </div>
      {meta && <p className="text-muted-foreground">{meta}</p>}
      {item.junk && (
        <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
          <Badge variant="outline">
            {VERDICTS[item.junk.verdict] ?? item.junk.verdict}
          </Badge>
          <NotSure confidence={item.junk.confidence} />
          {item.junk.reason && <span>{reasonText(item.junk.reason)}</span>}
        </p>
      )}
      {reason && <p className="text-muted-foreground">{reason}</p>}
      {waiting && <p className="text-muted-foreground">{waiting}</p>}
      {notEmailed && <p className="text-muted-foreground">{notEmailed}</p>}
      {notEmailed && emailCtx.questions && emailCtx.questions.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-muted-foreground">
          {emailCtx.questions.map((q, i) => (
            <li
              key={i}
              className="truncate"
              title={emailCtx.questionTitles?.[i] ?? q}
            >
              {q}
            </li>
          ))}
          {(emailCtx.questionsMore ?? 0) > 0 && (
            <li>+{emailCtx.questionsMore} more</li>
          )}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {handLive && <Badge variant="secondary">Being emailed</Badge>}
        {pending && <Badge variant="secondary">Email pending</Badge>}
        {/* Inside Held the list already says it. */}
        {covering && list === 'matches' && (
          <Badge variant="warning">Held</Badge>
        )}
        {item.rescueOrigin && <Badge variant="success">Rescued</Badge>}
        {job?.unverified && <Badge variant="warning">Unverified</Badge>}
        {job?.tierLabel && (
          // As on the job card: a long label wraps on a narrow screen instead of clipping.
          <Badge
            variant="warning"
            className="h-auto max-w-full whitespace-normal py-0.5"
          >
            {job.tierLabel}
          </Badge>
        )}
        {showProfiles &&
          item.profileIds.map((p) => (
            <Badge key={p} variant="outline">
              {profileLabels[p] ?? 'Profile'}
            </Badge>
          ))}
        {how && <span>{how}</span>}
        {job && <MissingLine units={job.missingUnits} techLabel={techLabel} />}
        <span className="ml-auto">{age}</span>
      </div>
    </Link>
  );
}
