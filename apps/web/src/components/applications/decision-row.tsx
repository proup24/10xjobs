import Link from 'next/link';
import {
  DISMISS_REASON_LABELS,
  DISMISS_REASONS,
  type DismissReason,
} from '@xjobs/database/enums';
import { Badge } from '@/components/ui/badge';
import type { EmailMark } from '@/lib/applications/emails';
import type { DecisionRow } from '@/lib/lists/fetch';
import { inPlace } from '@/lib/lists/plain-click';
import { timeAgo } from '@/lib/matches/freshness';
import { channelBadges } from '@/lib/matches/sources';
import { cn } from '@/lib/utils';

/** The row's reason as a known code; null for none (the column is nullable). */
export function dismissReason(row: DecisionRow): DismissReason | null {
  const reason = row.reason as string | null;
  return DISMISS_REASONS.find((r) => r === reason) ?? null;
}

/** "Applied 2 days ago", "Marked expired 2 days ago", or "Not for me · Wrong seniority · 3 days ago". */
export function decisionLine(row: DecisionRow, now: Date): string {
  const ago = timeAgo(new Date(row.decidedAt), now);
  if (row.status === 'applied') return `Applied ${ago}`;
  if (row.status === 'expired') return `Marked expired ${ago}`;
  const reason = dismissReason(row);
  return ['Not for me', reason && DISMISS_REASON_LABELS[reason], ago]
    .filter(Boolean)
    .join(' · ');
}

/** The row's title; a rescued Junk post (`kind = 'post'`) has none. */
export function decisionTitle(row: DecisionRow): string {
  return (
    (row.title as string | null) ??
    (row.kind === 'post' ? 'LinkedIn post' : 'Job')
  );
}

/** True for a post role or a rescued Junk post. */
export const isSocialPost = (row: DecisionRow) =>
  row.kind === 'post_role' || row.kind === 'post';

/** One decided job in the list: a link that opens it in the detail (in place with `onOpen`). */
export function DecisionRowLink({
  row,
  href,
  onOpen,
  selected,
  now,
  email = null,
}: {
  row: DecisionRow;
  href: string;
  /** Opens the job in place on a plain click, instead of navigating to `href`. */
  onOpen?: () => void;
  selected: boolean;
  now: Date;
  /** The job's sent (or maybe-sent) email; null when none. */
  email?: EmailMark | null;
}) {
  const meta = [row.companyName, row.location].filter(Boolean).join(' · ');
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
        <h3 className="min-w-0 font-medium">{decisionTitle(row)}</h3>
        {row.closed && <Badge variant="secondary">Closed</Badge>}
      </div>
      {meta && <p className="text-muted-foreground">{meta}</p>}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {email && (
          <Badge variant="outline">
            {email.maybeSent ? 'May have been sent' : 'Emailed'}
          </Badge>
        )}
        {isSocialPost(row) && <Badge variant="outline">Social post</Badge>}
        {channelBadges(row.channels ?? []).map((text) => (
          <Badge key={text} variant="outline">
            {text}
          </Badge>
        ))}
        <span className="ml-auto">{decisionLine(row, now)}</span>
      </div>
    </Link>
  );
}
