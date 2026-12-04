import type { MatchedJob, MatchRow } from './group';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A job stays "New" this long after its exact posted time. */
const NEW_WINDOW_MS = 12 * HOUR;

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * When the job was posted: `postedAt` when known (exact), else the published date at
 * 00:00 UTC, else when we first saw it. The last two are estimates, never "New".
 */
export function effectivePostedAt(
  // The generated row type says non-null, but the columns are nullable in Postgres.
  row: Pick<MatchRow, 'firstSeenAt'> & {
    postedAt: string | null;
    publishedAt: string | null;
  },
): { at: Date; exact: boolean } {
  if (row.postedAt) return { at: new Date(row.postedAt), exact: true };
  // As SQL effective_posted_at: the same pattern, and an impossible day rolls over the month.
  const m = row.publishedAt?.match(
    /^([1-9]\d{3})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/,
  );
  if (m)
    return {
      at: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])),
      exact: false,
    };
  return { at: new Date(row.firstSeenAt), exact: false };
}

export function isNew(job: MatchedJob, now: Date): boolean {
  return (
    job.postedExact &&
    !job.viewed &&
    now.getTime() - job.postedAt.getTime() <= NEW_WINDOW_MS
  );
}

/** "12 min ago", "3 h ago", "2 days ago". */
export function timeAgo(at: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - at.getTime());
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MIN))} min ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h ago`;
  const days = Math.floor(ms / DAY);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** "Nov 9": the UTC month and day. */
export function shortDate(at: Date): string {
  return `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}`;
}

/** `timeAgo` of the posted time; a date-only post reads "Nov 9". */
export function postedAge(job: MatchedJob, now: Date): string {
  const at = job.postedAt;
  if (!job.postedExact) {
    return shortDate(at);
  }
  return timeAgo(at, now);
}

/** The detail's wording: "~3 hours ago", "~12 minutes ago", "~2 days ago"; a date-only post reads "Nov 9". */
export function postedPhrase(job: MatchedJob, now: Date): string {
  if (!job.postedExact) return postedAge(job, now);
  const ms = Math.max(0, now.getTime() - job.postedAt.getTime());
  const [n, unit] =
    ms < HOUR
      ? [Math.max(1, Math.floor(ms / MIN)), 'minute']
      : ms < DAY
        ? [Math.floor(ms / HOUR), 'hour']
        : [Math.floor(ms / DAY), 'day'];
  return `~${n} ${unit}${n === 1 ? '' : 's'} ago`;
}
