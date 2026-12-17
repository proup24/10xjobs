import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { arrangementLine, unitLabel } from '@/lib/matches/facts';
import { isNew, postedAge } from '@/lib/matches/freshness';
import type { MatchedJob } from '@/lib/matches/group';
import { placeLine } from '@/lib/matches/places';
import { channelBadges } from '@/lib/matches/sources';
import { inPlace } from '@/lib/lists/plain-click';
import { cn } from '@/lib/utils';

/** The most missing technologies a card names; the rest show as "+n". */
const MISSING_SHOWN = 3;

/** "Missing: a, b, c +n" for a card; nothing when the job misses nothing. */
export function MissingLine({
  units,
  techLabel = (c) => c,
}: {
  units: string[];
  techLabel?: (code: string) => string;
}) {
  if (units.length === 0) return null;
  const names = units
    .slice(0, MISSING_SHOWN)
    .map((u) => unitLabel(u, techLabel));
  const more = units.length - MISSING_SHOWN;
  return (
    <span className="min-w-0 break-words">
      {`Missing: ${names.join(', ')}${more > 0 ? ` +${more}` : ''}`}
    </span>
  );
}

/** One job in the list: a link that opens it in the detail. */
export function MatchRowLink({
  job,
  href,
  onOpen,
  selected,
  now,
  showProfiles,
  profileLabels,
  techLabel,
}: {
  job: MatchedJob;
  href: string;
  /** Opens the job in place on a plain click; other clicks follow `href`. */
  onOpen?: () => void;
  selected: boolean;
  now: Date;
  showProfiles: boolean;
  profileLabels: Record<string, string>;
  /** Turns a tech code into its name for the Missing line; codes show as they are without it. */
  techLabel?: (code: string) => string;
}) {
  const first = job.rows[0];
  const meta = [first.companyName, placeLine(job), arrangementLine(first.facts)]
    .filter(Boolean)
    .join(' · ');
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
        <h3 className="min-w-0 font-medium">{first.title}</h3>
        {job.viewed ? (
          <Badge variant="secondary">Viewed</Badge>
        ) : isNew(job, now) ? (
          <Badge variant="success">New</Badge>
        ) : null}
      </div>
      {meta && <p className="text-muted-foreground">{meta}</p>}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {channelBadges(job.channels).map((text) => (
          <Badge key={text} variant="outline">
            {text}
          </Badge>
        ))}
        {job.tierLabel && (
          // The label can be long ("Likely United States or Canada", or "hires only in A, B or C; not where you live or can work"): let it wrap on a narrow screen instead of clipping.
          <Badge
            variant="warning"
            className="h-auto max-w-full whitespace-normal py-0.5"
          >
            {job.tierLabel}
          </Badge>
        )}
        {showProfiles &&
          job.rows.map((r) => (
            <Badge key={r.profileId} variant="outline">
              {profileLabels[r.profileId] ?? 'Profile'}
            </Badge>
          ))}
        <MissingLine units={job.missingUnits} techLabel={techLabel} />
        <span className="ml-auto">{postedAge(job, now)}</span>
      </div>
    </Link>
  );
}
