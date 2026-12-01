'use client';

import { useState } from 'react';
import type { SearchSwitchKey, SearchSwitchView } from '@xjobs/engine-client';
import { SearchSwitch } from './search-switch';

/**
 * Renders a profile's search switches and the "no searches" note from one shared state, so
 * the note follows each switch as it flips (a save does not refresh the page).
 */
export function SearchSwitchList({
  profileId,
  views,
}: {
  profileId: string;
  views: SearchSwitchView[];
}) {
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(views.map((view) => [view.key, view.enabled])),
  );
  const noSearches = views.every((view) => !enabled[view.key]);
  return (
    <>
      {views.map((view) => (
        <SearchSwitch
          key={view.key}
          profileId={profileId}
          view={view}
          onEnabledChange={(key: SearchSwitchKey, next: boolean) =>
            setEnabled((current) => ({ ...current, [key]: next }))
          }
        />
      ))}
      {noSearches && (
        <p role="status" className="text-sm text-muted-foreground">
          This profile has no searches. Turn on a source above to find jobs for
          it.
        </p>
      )}
    </>
  );
}
