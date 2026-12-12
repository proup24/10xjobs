'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  resumeSearchesAction,
  type SearchScope,
} from '@/app/(app)/searches-actions';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { shortDate } from '@/lib/matches/freshness';

const COPY: Record<
  SearchScope,
  { title: string; button: string; noun: string }
> = {
  board: {
    title: 'LinkedIn job board searches only you need are paused',
    button: 'Resume job board searches',
    noun: 'job',
  },
  indeed: {
    title: 'Indeed searches only you need are paused',
    button: 'Resume Indeed searches',
    noun: 'job',
  },
  posts: {
    title: 'Social post searches only you need are paused',
    button: 'Resume post searches',
    noun: 'post',
  },
};

const SENDING_PAGE = '/preferences/sending';

/**
 * Tells a user whose searches for one scope are paused, and resumes them: new matches
 * with no activity over the clean searches since.
 * Hides at once on a successful resume; a failure keeps the notice and says so. For posts,
 * `gmail` says when a stopped or paused Gmail is the thing to fix.
 */
export function PausedNotice({
  scope,
  newMatches,
  newMatchesSince,
  ticks,
  gmail,
}: {
  scope: SearchScope;
  newMatches: number;
  newMatchesSince: Date | null;
  ticks: number;
  gmail?: 'none' | 'sending' | 'expired' | 'paused';
}) {
  const { title, button, noun } = COPY[scope];
  const sendingNote =
    scope !== 'posts'
      ? null
      : gmail === 'expired'
        ? {
            text: `Gmail stopped sending. Reconnect it, or mark a ${noun}.`,
            link: 'Reconnect Gmail',
          }
        : gmail === 'paused'
          ? {
              text: `Sending is paused. Turn it back on, or mark a ${noun}.`,
              link: 'Sending settings',
            }
          : null;
  const [state, setState] = useState<'idle' | 'resuming' | 'failed' | 'done'>(
    'idle',
  );
  if (state === 'done') return null;

  const resume = async () => {
    setState('resuming');
    try {
      const { ok } = await resumeSearchesAction(scope);
      setState(ok ? 'done' : 'failed');
    } catch {
      setState('failed');
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {sendingNote
            ? sendingNote.text
            : `${
                newMatchesSince
                  ? `${newMatches} new ${newMatches === 1 ? 'match' : 'matches'} since ${shortDate(newMatchesSince)}, and no activity over the ${ticks} ${ticks === 1 ? 'search' : 'searches'} since.`
                  : 'No recent activity.'
              } Mark a ${noun}, or resume now.`}
        </CardDescription>
        {state === 'failed' && (
          <p role="alert" className="text-sm text-destructive">
            Couldn&apos;t resume your searches. Try again.
          </p>
        )}
        <CardAction className="flex items-center gap-2">
          {sendingNote && (
            <Link
              href={SENDING_PAGE}
              className={buttonVariants({ variant: 'outline' })}
            >
              {sendingNote.link}
            </Link>
          )}
          <Button onClick={resume} loading={state === 'resuming'}>
            {button}
          </Button>
        </CardAction>
      </CardHeader>
    </Card>
  );
}
