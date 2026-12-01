'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import * as sending from '@/lib/preferences/sending';
import { FAILED, SAVED, type SaveResult } from '@/lib/setup/save-result';
import { engineClient } from '@/lib/engine/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';

const PAGE = '/preferences/sending';

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** Runs a save as the signed-in user, or fails without claims; a save revalidates the page. */
async function run(
  save: (supabase: Client, userId: string) => Promise<SaveResult>,
): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return FAILED;
  const result = await save(supabase, userId);
  if (result.status === 'saved') revalidatePath(PAGE);
  return result;
}

/** Sends the user to Google's consent screen, or back with a notice when the engine can't start. */
export async function connectGmail(): Promise<void> {
  let target = `${PAGE}?gmail=unavailable`;
  try {
    const r = await (await engineClient()).gmailStart();
    if (r.kind === 'ok') target = r.data.url;
    else if (r.kind === 'unauthorized') target = '/sign-in';
  } catch {
    // The unavailable notice.
  }
  // Outside the try: redirect throws to do its work.
  redirect(target);
}

/** Removes the user's Gmail connection through the engine. */
export async function disconnectGmail(): Promise<SaveResult> {
  try {
    const r = await (await engineClient()).gmailDisconnect();
    if (r.kind !== 'ok') return FAILED;
  } catch {
    return FAILED;
  }
  revalidatePath(PAGE);
  return SAVED;
}

/**
 * Saves the daily cap (a whole number from 1 to 100) or the pause switch: only the field
 * given is written, so a cap save never resumes a pause.
 */
export async function saveSendingSettings(input: {
  dailyCap?: number;
  paused?: boolean;
  otherLanguages?: 'translate' | 'as_is';
}): Promise<SaveResult> {
  return run((s, u) => sending.saveSendingSettings(s, u, input));
}

/** Saves the order profiles send in: only the user's published profiles, as given. */
export async function saveProfileOrder(ids: string[]): Promise<SaveResult> {
  return run((s, u) => sending.saveProfileOrder(s, u, ids));
}

/** Blocks one address; refused with "Enter an email address." when it isn't one. */
export async function blockAddress(input: string): Promise<SaveResult> {
  return run((s, u) => sending.blockAddress(s, u, input));
}

/** Unblocks one address by id. */
export async function unblockAddress(id: string): Promise<SaveResult> {
  return run((s) => sending.unblockAddress(s, id));
}
