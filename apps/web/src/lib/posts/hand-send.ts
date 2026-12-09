import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '@xjobs/database/types';
import {
  DEFAULT_TEMPLATE,
  requiredPlaceholders,
  type Template,
} from '@xjobs/email';
import type { MailServerAnswer } from '@xjobs/email/mail-server';
import { shortDate } from '@/lib/matches/freshness';
import {
  emailReasonText,
  parseCovering,
  type Covering,
  type EmailReasonContext,
} from './email-reason';

type Client = SupabaseClient<Database>;

/** One of the user's published profiles in the "Also email" choice, with the template it sends with. */
export type HandProfile = {
  id: string;
  label: string;
  hasResume: boolean;
  /** The resume's file name as attached; null without a resume. */
  resumeFilename: string | null;
  template: Template;
};

/** What the rescue confirmation offers for "Also email", from `email_hand_options`. */
export type HandOptions = {
  /** The addresses in the post text, as written; empty when it has none. */
  addresses: string[];
  /** Extract's role title; null when the post has none (the user types one). */
  title: string | null;
  /** The role job's company, as the engine fills `{company}` with it; null when it has none. */
  company: string | null;
  profiles: HandProfile[];
  /** The values the preview fills `{name}` and `{linkedin}` with; null where the user has none. */
  values: { name: string | null; linkedin: string | null };
};

/** The sending facts that refuse every hand email whatever is picked (from the sending status). */
export type HandSending = {
  sendingOn: boolean;
  paused: boolean;
  pausedReason: 'user' | 'burst' | null;
};

/**
 * What the rescue confirmation gets: the options, the sending facts, the placeholders the engine
 * says have no value, and the connected Gmail address the email goes from.
 */
export type HandOffer = HandOptions &
  HandSending & {
    missing: Array<'name' | 'linkedin'>;
    from: string | null;
  };

/** The result of Undo: cancelled, too late (it is sending or settled), or the call failed. */
export type CancelResult = 'cancelled' | 'too_late' | 'failed';

/** The warnings a hand send may confirm; every other refusal is final. */
export const WARNING_CODES = [
  'covered',
  'same_role',
  'address_today',
  'address_week',
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];

export type HandWarning = {
  code: WarningCode;
  covering?: Covering;
  at?: string;
};

export type HandSendResult =
  | { ok: true; id: string; dueAt: string }
  | { ok: false; reason: string }
  | { ok: false; reason: string; warnings: HandWarning[] };

const isWarningCode = (c: unknown): c is WarningCode =>
  WARNING_CODES.some((w) => w === c);

/** Keeps the warnings this knows; an entry with an unknown code is dropped. */
function readWarnings(raw: unknown[]): HandWarning[] {
  const out: HandWarning[] = [];
  for (const w of raw) {
    if (typeof w !== 'object' || w === null) continue;
    const e = w as Record<string, unknown>;
    if (!isWarningCode(e.code)) continue;
    const covering = parseCovering(e.covering);
    out.push({
      code: e.code,
      ...(covering && { covering }),
      ...(typeof e.at === 'string' && { at: e.at }),
    });
  }
  return out;
}

const OptionsRow = z.object({
  addresses: z.array(z.string()),
  title: z.string().nullable(),
  company: z.string().nullable().default(null),
  profiles: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      hasResume: z.boolean(),
      resumeFilename: z.string().nullable().default(null),
    }),
  ),
});

const SendRow = z.union([
  z.object({ ok: z.literal(true), id: z.string(), dueAt: z.string() }),
  z.object({
    ok: z.literal(false),
    reason: z.string(),
    warnings: z.array(z.unknown()).optional(),
  }),
]);

const SendInput = z.object({
  jobId: z.uuid(),
  address: z.string().min(1).max(320),
  title: z.string().max(1000),
  profileId: z.uuid(),
  confirm: z.array(z.enum(WARNING_CODES)).default([]),
});

const FALLBACK = "Couldn't email this post";

const HAND_REASONS: Record<string, string> = {
  not_in_post: "That address isn't in the post",
  not_rescued: 'Rescue this post first',
  bad_profile: 'Pick a published profile',
  bad_title: 'Add a role title (up to 200 characters)',
  role_emailed: 'This role already has an email, sent, on its way or held',
  covered: 'Another email about this ad was sent or is on its way',
  // Hand rows skipped before held copies replaced these codes with covered.
  post_emailed: 'Another email about this ad was sent or is on its way',
  post_held: 'Another email about this ad was sent or is on its way',
  group_decided: 'You already decided on this job',
  no_mail_server: "The address's domain has no mail server",
  not_qualified: 'This role is no longer a match',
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

/**
 * The warnings a hand send answered with, or null when the answer is not a warning. An answer
 * whose warnings were all dropped (unknown codes) is a refusal, so it gives null too.
 */
export function sendWarnings(r: HandSendResult): HandWarning[] | null {
  if (r.ok || !('warnings' in r) || r.warnings.length === 0) return null;
  return r.warnings;
}

/**
 * The warnings to confirm on the next send: those already confirmed (`shown`), then the new
 * ones, once per code. The database answers only the warnings not yet confirmed, so dropping
 * the shown ones would make them warn again.
 */
export function mergeWarnings(
  shown: HandWarning[],
  answered: HandWarning[],
): HandWarning[] {
  const out = [...shown];
  for (const w of answered)
    if (!out.some((o) => o.code === w.code)) out.push(w);
  return out;
}

/** A warning as the dialog words it. */
export function warningText(w: HandWarning): string {
  switch (w.code) {
    case 'covered': {
      const c = w.covering;
      // No covering email to name (missing or unreadable): still a question, not the refusal.
      if (!c)
        return 'Another email about this ad was sent or is on its way. Send another email anyway?';
      const about = c.title ?? 'this role';
      if (c.status === 'sent')
        return `You emailed ${c.address} about ${about} on ${shortDate(new Date(c.at))}. Send another email anyway?`;
      if (c.status === 'queued')
        return `An email to ${c.address} about ${about} is on its way. Send another email anyway?`;
      return `An email to ${c.address} about ${about} is held for you to review. Send another email anyway?`;
    }
    case 'same_role':
      return w.at
        ? `You emailed this address about the same role on ${shortDate(new Date(w.at))}.`
        : 'You emailed this address about the same role recently.';
    case 'address_today':
      return 'You already emailed this address today.';
    case 'address_week':
      return 'You emailed this address 5 times this week.';
  }
}

/**
 * Why no hand email can go now whatever the user picks (the kill switch, a pause), in words; null when sending can go. The dialog then offers the rescue alone.
 */
export function handBlocked(s: HandSending): string | null {
  if (!s.sendingOn) return handReasonText('sending_off');
  if (s.paused) return handReasonText('paused');
  return null;
}

/**
 * The first placeholder the template uses that has no value (the database would refuse the
 * send), in words; null when nothing is missing. `missing` is the engine's list of placeholders
 * with no value.
 */
export function handMissing(
  template: Template,
  values: HandOptions['values'],
  missing: ReadonlyArray<'name' | 'linkedin'>,
  company: string | null,
): string | null {
  // Only placeholders outside [[ ]] hold the email, as in the engine.
  const used = requiredPlaceholders(template);
  if (used.includes('name') && (!values.name || missing.includes('name')))
    return handReasonText('missing_name');
  if (
    used.includes('linkedin') &&
    (!values.linkedin || missing.includes('linkedin'))
  )
    return handReasonText('missing_linkedin');
  // A bare {company} on a role with no company would fail the send: say how to make it optional.
  if (used.includes('company') && !company?.trim())
    return 'This post names no company. Wrap {company} in [[ ]] in your template';
  return null;
}

/** The newest hand email of a job, as the posts page reads it. */
export type HandEmail = {
  id: string;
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
      if (row.maybeSent) return 'May have been sent, check Gmail';
      // The claim skipped it because the user undid the rescue after sending.
      if (row.reason === 'not_rescued')
        return 'Not sent: the rescue was undone';
      if (row.reason === 'not_qualified')
        return 'Not sent: it is no longer a match';
      return `Not sent: ${handReasonText(row.reason ?? '')}`;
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
    .select('id, status, maybeSent, reason')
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
    // Only the English template: the one the engine sends with until it is language-aware.
    supabase
      .from('email_templates')
      .select('profileId, subject, body')
      .eq('language', 'en'),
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
    company: parsed.data.company,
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
 * nothing. `checkDomain` asks whether the address's domain has a mail server: `no` refuses before
 * the database; `unknown` (or a throw) lets the send go.
 */
export async function handSend(
  supabase: Client,
  input: unknown,
  checkDomain?: (address: string) => Promise<MailServerAnswer>,
): Promise<HandSendResult> {
  const parsed = SendInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid' };
  const { jobId, address, title, profileId, confirm } = parsed.data;
  const domain: MailServerAnswer = await (
    checkDomain?.(address) ?? Promise.resolve('unknown' as const)
  ).catch(() => 'unknown' as const);
  if (domain === 'no') return { ok: false, reason: 'no_mail_server' };
  const r = await supabase.rpc('email_hand_send', {
    p_job: jobId,
    p_address: address,
    p_title: title,
    p_profile: profileId,
    p_confirm: confirm,
  });
  if (r.error) {
    console.error('hand send failed', r.error.code);
    return { ok: false, reason: 'failed' };
  }
  const row = SendRow.safeParse(r.data);
  if (!row.success) return { ok: false, reason: 'failed' };
  const d = row.data;
  if (d.ok || d.warnings === undefined)
    return d.ok ? d : { ok: false, reason: d.reason };
  return { ok: false, reason: d.reason, warnings: readWarnings(d.warnings) };
}

/**
 * Cancels the user's own pending hand email: `too_late` when the database answers it is no longer
 * pending (or not theirs), `failed` when the call itself failed (it may still be pending).
 */
export async function cancelHandSend(
  supabase: Client,
  id: unknown,
): Promise<CancelResult> {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return 'failed';
  const r = await supabase.rpc('email_hand_cancel', { p_id: parsed.data });
  if (r.error) {
    console.error('hand cancel failed', r.error.code);
    return 'failed';
  }
  return r.data === true ? 'cancelled' : 'too_late';
}
