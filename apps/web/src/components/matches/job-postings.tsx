'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text';
import {
  channelBadges,
  channelLabel,
  CHANNEL_LABELS,
} from '@/lib/matches/sources';
import { timeAgo } from '@/lib/matches/freshness';
import { isHttpUrl } from '@/lib/setup/answers';
import { groupPostings } from '@/lib/matches/posting-groups';
import { severalPlaces } from '@/lib/matches/places';
import type { JobPosting } from '@/lib/matches/postings';

/**
 * "Merged · 2 postings" beside the title; nothing for a single posting. Both
 * LinkedIn actors' copies of one LinkedIn job count as one posting.
 */
export function MergedBadge({ postings }: { postings: JobPosting[] }) {
  const count = groupPostings(postings).length;
  if (count < 2) return null;
  return <Badge variant="secondary">{`Merged · ${count} postings`}</Badge>;
}

/** "View on Indeed", per source; "View posting" for a channel with no label. */
function postingLinkText(channel: string): string {
  return channel in CHANNEL_LABELS
    ? `View on ${channelLabel(channel)}`
    : 'View posting';
}

/** What differs from the posting shown above, as marks. */
function marks(p: JobPosting): string[] {
  return [
    p.shown ? 'shown above' : null,
    p.titleDiffers ? 'title differs' : null,
    p.placeDiffers ? 'place differs' : null,
    p.descriptionDiffers ? 'description differs' : null,
  ].filter((m): m is string => m !== null);
}

/**
 * Every posting of the job (each place it is posted in, and the postings merged into it), the
 * ones that fit first, each with its own apply link and its posting link (the posting link
 * alone when it has no apply link); collapsed until asked for.
 */
export function JobPostings({
  postings,
  places,
  now,
}: {
  postings: JobPosting[];
  /**
   * The job's places list (`normalized_jobs.places`, as match_details returns it): one place or
   * several is judged as the card judges it. Without it, by the postings' place marks.
   */
  places?: unknown;
  now: Date;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const groups = groupPostings(postings);
  if (groups.length < 2) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  // One place (postings merged by their shared apply link) reads as before; a role posted in
  // several places lists each place with its own apply link.
  const placesDiffer =
    severalPlaces(places) ?? groups.some((g) => g.placeDiffers);
  return (
    <section className="flex flex-col gap-2">
      <Button
        variant="ghost"
        className="w-fit max-w-full justify-start"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
      >
        <Chevron aria-hidden />
        {placesDiffer
          ? `${groups.length} postings of this job`
          : `${groups.length} postings share this apply link`}
      </Button>
      <ul id={listId} hidden={!open} className="flex flex-col gap-3">
        {open &&
          groups.map((p) => {
            const details = [
              p.location,
              p.postedAt
                ? `posted ${timeAgo(new Date(p.postedAt), now)}`
                : null,
            ].filter(Boolean);
            // Only an http(s) apply link is followed; the posting link stands in for any other.
            const apply =
              p.applyUrl && isHttpUrl(p.applyUrl) ? p.applyUrl : null;
            return (
              <li key={p.rawItemId} className="flex min-w-0 flex-col gap-1">
                <span className="break-words">{p.title ?? 'Untitled'}</span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                  {details.length > 0 && <span>{details.join(' · ')}</span>}
                  {apply && (
                    <TextLink
                      href={apply}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={
                        p.location ? `Apply (${p.location})` : undefined
                      }
                    >
                      Apply
                    </TextLink>
                  )}
                  {p.postingUrl && p.postingUrl !== apply && (
                    <TextLink
                      href={p.postingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {postingLinkText(p.channel)}
                    </TextLink>
                  )}
                  {p.closed && <Badge variant="secondary">Closed</Badge>}
                  {channelBadges(p.channels).map((b) => (
                    <Badge key={b} variant="outline">
                      {b}
                    </Badge>
                  ))}
                  {marks(p).map((m) => (
                    <Badge key={m} variant="secondary">
                      {m}
                    </Badge>
                  ))}
                </span>
              </li>
            );
          })}
      </ul>
    </section>
  );
}
