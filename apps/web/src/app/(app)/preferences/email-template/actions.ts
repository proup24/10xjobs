'use server';

import { revalidatePath } from 'next/cache';
import type { Template } from '@xjobs/email';
import * as templates from '@/lib/preferences/email-template';
import { FAILED, type SaveResult } from '@/lib/setup/save-result';
import { createSupabaseServerClient } from '@/lib/supabase/server';

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** The page a template shows on: the user's, or the profile's Email tab. */
const pageOf = (profileId: string | null) =>
  profileId === null
    ? '/preferences/email-template'
    : `/preferences/profiles/${profileId}/email`;

/**
 * Runs a save as the signed-in user, or fails without claims. The profile id from the
 * client is only a target: the lib checks it is the user's, and RLS backs that up.
 */
async function run(
  profileId: string | null,
  save: (supabase: Client, userId: string) => Promise<SaveResult>,
): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return FAILED;
  const result = await save(supabase, userId);
  if (result.status === 'saved') revalidatePath(pageOf(profileId));
  return result;
}

/**
 * Saves the user's template (`profileId` null) or a profile's own in one language (two
 * lowercase letters, `en` by default), once it validates.
 */
export async function saveTemplate(
  profileId: string | null,
  t: Template,
  language: string = templates.BASE_LANGUAGE,
): Promise<SaveResult> {
  return run(profileId, (s, u) =>
    templates.saveTemplate(s, u, profileId, t, {}, language),
  );
}

/** Gives a profile its own template, starting as a copy of the user's. */
export async function copyTemplateToProfile(
  profileId: string,
): Promise<SaveResult> {
  return run(profileId, (s, u) =>
    templates.copyTemplateToProfile(s, u, profileId),
  );
}

/** Puts a profile back on the user's template (deletes its own). */
export async function clearProfileTemplate(
  profileId: string,
): Promise<SaveResult> {
  return run(profileId, (s, u) =>
    templates.clearProfileTemplate(s, u, profileId),
  );
}
