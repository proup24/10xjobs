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
import { groupPostings } from '@/lib/matches/posting-groups';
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
 * ones that fit first, each with its own apply link (else its posting link); collapsed until
 * asked for.
 */
export function JobPostings({
  postings,
  now,
}: {
  postings: JobPosting[];
  now: Date;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const groups = groupPostings(postings);
  if (groups.length < 2) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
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
        {`${groups.length} postings of this job`}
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
            return (
              <li key={p.rawItemId} className="flex min-w-0 flex-col gap-1">
                <span className="break-words">{p.title ?? 'Untitled'}</span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                  {details.length > 0 && <span>{details.join(' · ')}</span>}
                  {p.applyUrl ? (
                    <TextLink
                      href={p.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Apply
                    </TextLink>
                  ) : (
                    p.postingUrl && (
                      <TextLink
                        href={p.postingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {postingLinkText(p.channel)}
                      </TextLink>
                    )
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
