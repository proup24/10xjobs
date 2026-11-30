import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '@xjobs/database/types';
import { DEFAULT_TEMPLATE, type Template } from '@xjobs/email';
import { emailReasonText, type EmailReasonContext } from './email-reason';

type Client = SupabaseClient<Database>;

/** One of the user's published profiles in the "Also email" choice, with the template it sends with. */
export type HandProfile = {
  id: string;
  label: string;
  hasResume: boolean;
  template: Template;
};

/** What the rescue confirmation offers for "Also email", from `email_hand_options`. */
export type HandOptions = {
  /** The addresses in the post text, as written; empty when it has none. */
  addresses: string[];
  /** Extract's role title; null when the post has none (the user types one). */
  title: string | null;
  profiles: HandProfile[];
  /** The values the preview fills `{name}` and `{linkedin}` with; null where the user has none. */
  values: { name: string | null; linkedin: string | null };
};

export type HandSendResult =
  | { ok: true; id: string; dueAt: string }
  | { ok: false; reason: string };

const OptionsRow = z.object({
  addresses: z.array(z.string()),
  title: z.string().nullable(),
  profiles: z.array(
    z.object({ id: z.string(), label: z.string(), hasResume: z.boolean() }),
  ),
});

const SendRow = z.union([
  z.object({ ok: z.literal(true), id: z.string(), dueAt: z.string() }),
  z.object({ ok: z.literal(false), reason: z.string() }),
]);

const SendInput = z.object({
  jobId: z.uuid(),
  address: z.string().min(1).max(320),
  title: z.string().max(1000),
  profileId: z.uuid(),
});

const FALLBACK = "Couldn't email this post";

const HAND_REASONS: Record<string, string> = {
  not_in_post: "That address isn't in the post",
  not_rescued: 'Rescue this post first',
  bad_profile: 'Pick a published profile',
  bad_title: 'Add a role title (up to 200 characters)',
  post_emailed: 'An email for this post was already sent or is on its way',
};

/**
 * Why a hand email was refused (or not sent), as plain words: the sending rules' words, never
 * the "Waiting: ..." phrasing, and a generic line for a code this does not know. A raw code
 * is never shown.
 */
export function handReasonText(
  code: string,
  ctx: EmailReasonContext = {},
): string {
  if (Object.hasOwn(HAND_REASONS, code)) return HAND_REASONS[code];
  return emailReasonText(code, ctx) ?? FALLBACK;
}

/** The newest hand email of a job, as the posts page reads it. */
export type HandEmail = {
  status: string;
  maybeSent: boolean;
  reason: string | null;
};

/** The words for a rescued post's hand email; null when there is nothing to say (cancelled). */
export function handEmailText(row: HandEmail): string | null {
  switch (row.status) {
    case 'pending':
    case 'sending':
      return 'Emailing soon';
    case 'sent':
      return 'Emailed by hand';
    case 'failed':
    case 'skipped':
      return row.maybeSent
        ? 'May have been sent, check Gmail'
        : `Not sent: ${handReasonText(row.reason ?? '')}`;
    default:
      return null;
  }
}

/** The user's newest hand email about the job (RLS keeps it to their own); null when none. */
export async function loadHandEmail(
  supabase: Client,
  userId: string,
  jobId: string,
): Promise<HandEmail | null> {
  const r = await supabase
    .from('email_sends')
    .select('status, maybeSent, reason')
    .eq('userId', userId)
    .eq('jobId', jobId)
    .eq('source', 'hand')
    .order('createdAt', { ascending: false })
    .limit(1);
  if (r.error) {
    console.error('hand email read failed', r.error.code);
    return null;
  }
  return r.data?.[0] ?? null;
}

const pick = (t: Template): Template => ({ subject: t.subject, body: t.body });

/**
 * What "Also email" offers for a post the user may rescue (or has rescued), or null when the
 * database refuses (not rescuable) or the read fails: the option is then simply not shown.
 * Each profile carries the template it sends with (its own, else the user's, else the default),
 * so the dialog previews the email without another read.
 */
export async function loadHandOptions(
  supabase: Client,
  jobId: unknown,
): Promise<HandOptions | null> {
  const id = z.uuid().safeParse(jobId);
  if (!id.success) return null;
  const r = await supabase.rpc('email_hand_options', { p_job: id.data });
  if (r.error) return null;
  const parsed = OptionsRow.safeParse(r.data);
  if (!parsed.success) return null;
  const [templates, user, contacts] = await Promise.all([
    supabase.from('email_templates').select('profileId, subject, body'),
    supabase.from('users').select('name').maybeSingle(),
    supabase
      .from('contacts')
      .select('value, isPrimary')
      .eq('kind', 'linkedin')
      .order('createdAt', { ascending: true }),
  ]);
  const rows = templates.error ? [] : (templates.data ?? []);
  const userTemplate = rows.find((t) => t.profileId === null);
  const name = user.error ? null : (user.data?.name?.trim() ?? '');
  const links = contacts.error ? [] : (contacts.data ?? []);
  const linkedin = (links.find((c) => c.isPrimary) ?? links[0])?.value?.trim();
  return {
    addresses: parsed.data.addresses,
    title: parsed.data.title,
    profiles: parsed.data.profiles.map((p) => {
      const own = rows.find((t) => t.profileId === p.id);
      return {
        ...p,
        template: pick(own ?? userTemplate ?? DEFAULT_TEMPLATE),
      };
    }),
    values: { name: name || null, linkedin: linkedin || null },
  };
}

/**
 * Queues the user's hand email about their rescued post, due in 30 seconds. The database reads
 * the user from the session and checks every rule; a refusal comes back as its code and queues
 * nothing.
 */
export async function handSend(
  supabase: Client,
  input: unknown,
): Promise<HandSendResult> {
  const parsed = SendInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const { jobId, address, title, profileId } = parsed.data;
  const r = await supabase.rpc('email_hand_send', {
    p_job: jobId,
    p_address: address,
    p_title: title,
    p_profile: profileId,
  });
  if (r.error) {
    console.error('hand send failed', r.error.code);
    return { ok: false, reason: 'failed' };
  }
  const row = SendRow.safeParse(r.data);
  return row.success ? row.data : { ok: false, reason: 'failed' };
}

/** Cancels the user's own pending hand email; false when it is too late (or not theirs). */
export async function cancelHandSend(
  supabase: Client,
  id: unknown,
): Promise<boolean> {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return false;
  const r = await supabase.rpc('email_hand_cancel', { p_id: parsed.data });
  if (r.error) {
    console.error('hand cancel failed', r.error.code);
    return false;
  }
  return r.data === true;
}
