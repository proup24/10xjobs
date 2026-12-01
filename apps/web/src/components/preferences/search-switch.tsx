'use client';

import { useEffect, useId, useState, useTransition } from 'react';
import type { SearchSwitchKey, SearchSwitchView } from '@xjobs/engine-client';
import {
  searchSwitchStateAction,
  setSearchSwitchAction,
  type SearchSwitchResult,
  type SearchSwitchStateResult,
} from '@/app/(app)/preferences/actions';
import { notifySaveFailed } from '@/components/setup/step-frame';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';

const COPY: Record<SearchSwitchKey, { label: string; description: string }> = {
  board: {
    label: 'Search the LinkedIn job board',
    description:
      "Searches LinkedIn's job board for this profile's technologies, places and seniority.",
  },
  posts: {
    label: 'Search LinkedIn posts',
    description:
      'Looks every hour for hiring posts that match this profile. English posts are searched for remote work only.',
  },
  indeed: {
    label: 'Search Indeed',
    description:
      "Searches Indeed for this profile's technologies in the countries it names, and for remote jobs in the US, Brazil, Poland, the UK and Canada.",
  },
};

type Props = {
  profileId: string;
  view: SearchSwitchView;
  /** Called with the shown state each time it changes, including a revert. */
  onEnabledChange?: (key: SearchSwitchKey, enabled: boolean) => void;
};

/**
 * Turns one search switch on or off for a profile. Optimistic: the switch flips at once.
 * When the save fails, it shows the state the engine re-reads, since a save the web gave
 * up on may still have landed, and toasts only when that is not what the user asked for.
 * When the re-read fails too, it reverts with a toast.
 */
export function SearchSwitch({ profileId, view, onEnabledChange }: Props) {
  const id = useId();
  const [enabled, setEnabled] = useState(view.enabled);
  const [, startTransition] = useTransition();
  // The engine's pause for the saved state: from the page, then from each save, since a
  // save does not refresh the page.
  const [pausedUntil, setPausedUntil] = useState(view.pausedUntil);
  const copy = COPY[view.key];
  // Formatted after mount: the server's time zone differs from the viewer's, so formatting
  // during render would break hydration.
  const [pausedAt, setPausedAt] = useState('tomorrow');
  useEffect(() => {
    if (!pausedUntil) return;
    const date = new Date(pausedUntil);
    if (Number.isNaN(date.getTime())) return;
    setPausedAt(
      new Intl.DateTimeFormat(undefined, {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
      }).format(date),
    );
  }, [pausedUntil]);

  function change(next: boolean) {
    setEnabled(next);
    onEnabledChange?.(view.key, next);
    startTransition(async () => {
      let result: SearchSwitchResult = { status: 'failed' };
      try {
        result = await setSearchSwitchAction(profileId, view.key, next);
      } catch {
        // Treated as a failure below.
      }
      if (result.status === 'saved') {
        setPausedUntil(result.pausedUntil);
        return;
      }
      // The engine writes the flag before it attaches or releases the builders. A save the
      // web gave up on while the engine still runs reads back as the new state; should the
      // engine then fail, it puts the flag back and this shows the wrong state until a
      // reload. With set-based builder writes that window is now a fraction of a second.
      let saved: SearchSwitchStateResult = { status: 'failed' };
      try {
        saved = await searchSwitchStateAction(profileId, view.key);
      } catch {
        // Treated as unknown below.
      }
      const shown = saved.status === 'loaded' ? saved.enabled : !next;
      if (saved.status === 'loaded') setPausedUntil(saved.pausedUntil);
      setEnabled(shown);
      onEnabledChange?.(view.key, shown);
      if (shown !== next) notifySaveFailed();
    });
  }

  const noSearches = view.key === 'posts' && view.searches === 0;
  // Only while the switch is on: a user who turns posts off is not paused.
  const paused =
    view.key === 'posts' && enabled && !noSearches && pausedUntil !== null;

  return (
    <Field orientation="horizontal">
      <Switch id={id} checked={enabled} onCheckedChange={change} />
      <FieldContent>
        <FieldLabel htmlFor={id}>{copy.label}</FieldLabel>
        <FieldDescription>
          <span>{copy.description}</span>
          {noSearches && (
            <span className="mt-1 block">
              No post searches for this profile: English posts are searched for
              remote work only, and it has no remote places.
            </span>
          )}
          {paused && (
            <span className="mt-1 block">
              Post searches are paused until {pausedAt} because today&apos;s
              search budget is used up. They catch up on what they missed when
              they restart.
            </span>
          )}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}
