'use server';

import { revalidatePath } from 'next/cache';
import { clearDecision, saveDecision } from '@/lib/applications/decide';
import { saveReport } from '@/lib/matches/report';
import { saveReview } from '@/lib/matches/review';
import {
  cancelHandSend,
  handSend,
  loadHandOptions,
  type CancelResult,
  type HandOffer,
  type HandSendResult,
} from '@/lib/posts/hand-send';
import { saveRescue, undoRescue } from '@/lib/posts/rescue';
import { loadSendingStatus } from '@/lib/sending/status';
import { FAILED, type SaveResult } from '@/lib/setup/save-result';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * Records the signed-in user's decision on a job in their review list. The user always
 * comes from the session; the match id is only a target, and RLS refuses another user's.
 */
export async function decideReviewAction(input: unknown): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return FAILED;
  return saveReview(supabase, userId, input);
}

/**
 * Logs a mismatch the signed-in user found in a job's facts. The user comes from the
 * session; the values the processor and LinkedIn gave are read server-side.
 */
export async function reportMismatchAction(
  input: unknown,
): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return FAILED;
  return saveReport(supabase, userId, input);
}

/**
 * Marks a job applied or dismissed for the signed-in user. The user comes from the
 * session; RLS refuses a job the user has no match for.
 */
export async function decideJobAction(input: unknown): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  if (!userId) return FAILED;
  return saveDecision(supabase, userId, input);
}

/** Removes the signed-in user's decision on a job. */
export async function clearJobDecisionAction(
  jobId: unknown,
): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return FAILED;
  return clearDecision(supabase, jobId);
}

/**
 * Moves a Junk or Disqualified post into the signed-in user's Matches. The database reads
 * the user from the session; no user id is sent.
 */
export async function rescuePostAction(input: unknown): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return FAILED;
  const result = await saveRescue(supabase, input);
  // Task 8 removes this when /posts reads the cache
  if (result.status === 'saved') revalidatePath('/posts');
  return result;
}

/** Takes the signed-in user's rescue back. */
export async function undoRescueAction(jobId: unknown): Promise<SaveResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return FAILED;
  const result = await undoRescue(supabase, jobId);
  // Task 8 removes this when /posts reads the cache
  if (result.status === 'saved') revalidatePath('/posts');
  return result;
}

/**
 * What "Also email" offers in the rescue confirmation: null (the option is not shown) unless the
 * user has a connected Gmail, the post may be rescued by them and the database has options. The
 * sending facts come with it, so the dialog never offers an email it knows will be refused.
 */
export async function loadHandOptionsAction(
  jobId: unknown,
): Promise<HandOffer | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return null;
  const status = await loadSendingStatus();
  if (status?.gmail.status !== 'connected') return null;
  const options = await loadHandOptions(supabase, jobId);
  if (!options || options.addresses.length === 0) return null;
  return {
    ...options,
    sendingOn: status.sendingOn,
    paused: status.paused,
    pausedReason: status.pausedReason,
    missing: status.missing,
    from: status.gmail.address,
  };
}

/**
 * Queues the signed-in user's hand email about a post they have rescued, due in 30 seconds. The
 * database reads the user from the session and refuses (with a code) what the rules stop.
 */
export async function handSendAction(input: unknown): Promise<HandSendResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return { ok: false, reason: 'failed' };
  const result = await handSend(supabase, input);
  // Task 8 removes this when /posts reads the cache
  if (result.ok) revalidatePath('/posts');
  return result;
}

/**
 * Cancels the signed-in user's pending hand email (Undo, or Cancel email on the detail):
 * `too_late` when it is no longer pending, `failed` when the call failed.
 */
export async function cancelHandSendAction(id: unknown): Promise<CancelResult> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) return 'failed';
  const result = await cancelHandSend(supabase, id);
  // Task 8 removes this when /posts reads the cache
  if (result === 'cancelled') revalidatePath('/posts');
  return result;
}
