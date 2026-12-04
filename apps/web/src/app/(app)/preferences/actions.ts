'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { isSearchableTech } from '@xjobs/database/enums';
import { SEARCH_SWITCH_KEYS, type SearchSwitchKey } from '@xjobs/engine-client';
import {
  deleteProfile,
  hrefAfterDelete,
} from '@/lib/preferences/delete-profile';
import { blockAuthor, unblockAuthor } from '@/lib/preferences/blocked-authors';
import { loadProfileList } from '@/lib/preferences/profiles';
import {
  saveContacts,
  saveEligibility,
  saveProfileJob,
  saveProfileTerms,
  type SaveResult,
} from '@/lib/setup/save';
import { engineClient } from '@/lib/engine/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { isProfileId } from './guard';

const FAILED: SaveResult = { status: 'failed' };

/**
 * Runs a save as the signed-in user, or fails when there are no claims. The user always
 * comes from the session; a profile id from the client is only a target, and RLS plus the
 * save's own zero-row check turn another user's or a deleted profile into `failed`.
 */
async function run(
  save: (
    supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
    userId: string,
  ) => Promise<SaveResult>,
): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return FAILED;
  return save(supabase, userId);
}

export async function saveContactsAction(input: unknown): Promise<SaveResult> {
  return run((s, u) => saveContacts(s, u, input));
}

export async function saveEligibilityPrefsAction(
  input: unknown,
): Promise<SaveResult> {
  return run((s, u) => saveEligibility(s, u, input));
}

export async function saveProfileJobAction(
  profileId: string,
  input: unknown,
): Promise<SaveResult> {
  if (!isProfileId(profileId)) return FAILED;
  return run((s) => saveProfileJob(s, profileId, input, isSearchableTech));
}

export async function saveProfileTermsAction(
  profileId: string,
  input: unknown,
): Promise<SaveResult> {
  if (!isProfileId(profileId)) return FAILED;
  return run((s) => saveProfileTerms(s, profileId, input));
}

/**
 * Deletes one of the signed-in user's profiles, directly for a draft, through the engine for a published one. The
 * list is read first so a delete can land on the profile that followed the deleted one.
 */
export async function deleteProfileAction(
  profileId: string,
): Promise<'last' | 'only-resume' | 'failed'> {
  if (!isProfileId(profileId)) return 'failed';
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return 'failed';
  let list: Awaited<ReturnType<typeof loadProfileList>>;
  try {
    list = await loadProfileList(supabase);
  } catch {
    return 'failed';
  }
  let result: Awaited<ReturnType<typeof deleteProfile>>;
  try {
    result = await deleteProfile(supabase, userId, profileId, {
      engine: await engineClient(),
    });
  } catch {
    return 'failed';
  }
  if (result !== 'deleted') return result;
  // The nav lists profiles: re-read it before landing on the next one.
  revalidatePath('/preferences', 'layout');
  redirect(hrefAfterDelete(list, profileId));
}

export type SearchSwitchResult =
  | { status: 'saved'; pausedUntil: string | null }
  | { status: 'failed' };

/**
 * Turns one search switch on or off for one of the user's profiles. Only the engine
 * writes the switch columns; the web app has no grant on them. A save returns the
 * engine's `pausedUntil` for the new state, so the switch can show or hide its pause line.
 */
export async function setSearchSwitchAction(
  profileId: string,
  key: SearchSwitchKey,
  enabled: boolean,
): Promise<SearchSwitchResult> {
  if (
    !isProfileId(profileId) ||
    !SEARCH_SWITCH_KEYS.includes(key) ||
    typeof enabled !== 'boolean'
  )
    return { status: 'failed' };
  try {
    const result = await (
      await engineClient()
    ).setSearchSwitch(profileId, key, enabled);
    return result.kind === 'ok'
      ? { status: 'saved', pausedUntil: result.data.pausedUntil }
      : { status: 'failed' };
  } catch {
    return { status: 'failed' };
  }
}

export type SearchSwitchStateResult =
  | { status: 'loaded'; enabled: boolean; pausedUntil: string | null }
  | { status: 'failed' };

/**
 * The engine's saved state of one switch, read after a save failed: a save the web gave
 * up on may still have landed on the engine. Fails when the engine does not list it.
 */
export async function searchSwitchStateAction(
  profileId: string,
  key: SearchSwitchKey,
): Promise<SearchSwitchStateResult> {
  if (!isProfileId(profileId) || !SEARCH_SWITCH_KEYS.includes(key))
    return { status: 'failed' };
  try {
    const result = await (await engineClient()).searchSwitches(profileId);
    if (result.kind !== 'ok') return { status: 'failed' };
    const view = result.data.find((item) => item.key === key);
    return view
      ? {
          status: 'loaded',
          enabled: view.enabled,
          pausedUntil: view.pausedUntil,
        }
      : { status: 'failed' };
  } catch {
    return { status: 'failed' };
  }
}

/** Blocks a LinkedIn author for the signed-in user, from a pasted link or a post's own key. */
export async function blockAuthorAction(input: unknown): Promise<SaveResult> {
  const result = await run((s, u) => blockAuthor(s, u, input));
  if (result.status === 'saved') revalidateBlocked();
  return result;
}

/** Unblocks one author by key. */
export async function unblockAuthorAction(
  authorKey: unknown,
): Promise<SaveResult> {
  const result = await run((s) => unblockAuthor(s, authorKey));
  if (result.status === 'saved') revalidateBlocked();
  return result;
}

function revalidateBlocked() {
  revalidatePath('/preferences/blocked-authors');
  // The trigger writes Not for me decisions, which the Applications page and Home count.
  revalidatePath('/applications');
  revalidatePath('/');
}
