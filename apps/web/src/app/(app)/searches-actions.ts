'use server';

import { revalidatePath } from 'next/cache';
import { engineClient } from '@/lib/engine/server';

export type SearchScope = 'board' | 'indeed' | 'posts';

const TAB_PATH: Record<SearchScope, string> = {
  board: '/',
  indeed: '/indeed',
  posts: '/posts',
};

/**
 * Resumes the signed-in user's paused searches for one scope. The engine knows the user from
 * the session token; already running counts as success. A refusal or an unreachable engine is
 * `ok: false`.
 */
export async function resumeSearchesAction(
  scope: SearchScope,
): Promise<{ ok: boolean }> {
  try {
    const result = await (await engineClient()).resumeSearches(scope);
    if (result.kind !== 'ok') return { ok: false };
  } catch {
    return { ok: false };
  }
  revalidatePath(TAB_PATH[scope]);
  return { ok: true };
}
