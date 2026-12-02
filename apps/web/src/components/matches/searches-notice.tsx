import type { SearchScope } from '@/app/(app)/searches-actions';
import { engineClient } from '@/lib/engine/server';
import { PausedNotice } from './paused-notice';

/**
 * Reads whether the user's searches for one scope are paused and renders the notice when
 * they are. The notice is advisory: any other result, or an engine that is down, renders
 * nothing. Wrap it in `Suspense`: a slow engine must not hold up the page.
 */
export async function SearchesNotice({ scope }: { scope: SearchScope }) {
  try {
    const result = await (await engineClient()).searchesState();
    if (result.kind !== 'ok') return null;
    const state = result.data[scope];
    if (!state.paused) return null;
    return (
      <PausedNotice
        scope={scope}
        lastActiveAt={state.lastActiveAt ? new Date(state.lastActiveAt) : null}
        gmail={scope === 'posts' ? result.data.posts.gmail : undefined}
      />
    );
  } catch {
    return null;
  }
}
