'use client';

import type { ReactNode, RefObject } from 'react';
import { MatchEmpty } from '@/components/matches/match-empty';
import { cn } from '@/lib/utils';
import { DetailSkeleton } from './detail-skeleton';
import { ListBoundary } from './list-error';

/**
 * A list page's two columns: the filters and the list beside the open job from `md` up, one or
 * the other below it. The list column scrolls on its own from `md` up (`columnRef`). A draft
 * profile (`draftProfile`) shows "finish setup" instead of the list; the list reads in a boundary
 * keyed by its read (`listId`), so a failed read doesn't stick to the next list. With no job open
 * the detail column says to pick one (`pick`); an open job reads in a boundary of its own, keyed
 * by the job.
 */
export function ListColumns({
  job,
  columnRef,
  filters,
  listId,
  draftProfile = null,
  list,
  detail,
  detailTitle,
  onRetry,
  pick = <MatchEmpty kind="pick" />,
}: {
  job: string | null;
  columnRef: RefObject<HTMLDivElement | null>;
  filters: ReactNode;
  /** What the list reads, e.g. its query key joined: keys the list's boundary. */
  listId: string;
  /** The picked profile when it is a draft: "finish setup" shows instead of the list. */
  draftProfile?: string | null;
  list: ReactNode;
  detail: ReactNode;
  /** The open job's failed read, e.g. "Couldn't load this job." */
  detailTitle: string;
  /** Runs with the list's Retry: the counts read again when they failed too. */
  onRetry: () => void;
  /** The detail column with no job open. */
  pick?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6 md:flex-row">
      <div
        ref={columnRef}
        className={cn(
          'flex flex-col gap-3 md:sticky md:top-0 md:-mt-4 md:max-h-svh md:w-96 md:shrink-0 md:self-start md:overflow-y-auto md:pt-4',
          job && 'hidden md:flex',
        )}
      >
        {filters}
        {draftProfile ? (
          <MatchEmpty
            kind="draft"
            finishHref={`/preferences/new/${draftProfile}/resume`}
          />
        ) : (
          <ListBoundary key={listId} onRetry={onRetry}>
            {list}
          </ListBoundary>
        )}
      </div>
      <div className={cn('min-w-0 flex-1', !job && 'hidden md:block')}>
        {job === null ? (
          pick
        ) : (
          <ListBoundary
            key={job}
            fallback={<DetailSkeleton />}
            title={detailTitle}
          >
            {detail}
          </ListBoundary>
        )}
      </div>
    </div>
  );
}
