import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { normalizeAddress } from '@xjobs/email';
import { errorCode } from '@/lib/resume/errors';
import { loadError } from '@/lib/setup/load';
import {
  FAILED,
  SAVED,
  logger,
  type Deps,
  type SaveResult,
} from '@/lib/setup/save-result';
import { UUID } from '@/lib/setup/answers';

type Client = SupabaseClient<Database>;

export const DAILY_CAP_DEFAULT = 50;
export const DAILY_CAP_MIN = 1;
export const DAILY_CAP_MAX = 100;

export const INVALID_CAP = 'Enter a whole number from 1 to 100.';
export const INVALID_ADDRESS = 'Enter an email address.';

export const OTHER_LANGUAGES = ['translate', 'as_is'] as const;
export type OtherLanguages = (typeof OTHER_LANGUAGES)[number];

export type SendingSettings = {
  dailyCap: number;
  paused: boolean;
  pausedReason: 'user' | 'burst' | null;
  profileOrder: string[];
  /** What a post in another language gets: the template translated, or the template as is. */
  otherLanguages: OtherLanguages;
};

export type BlockedAddress = { id: string; address: string; createdAt: string };

/** The `?gmail=` values the callback and the connect action can land on. */
export const GMAIL_RESULTS = [
  'connected',
  'cancelled',
  'unavailable',
  'state_invalid',
  'send_not_granted',
  'no_refresh_token',
  'no_email',
  'google_refused',
] as const;
export type GmailResult = (typeof GMAIL_RESULTS)[number];

/** The engine's refusal messages for a finish; anything else maps to `google_refused`. */
const REFUSALS = new Set<string>([
  'state_invalid',
  'send_not_granted',
  'no_refresh_token',
  'no_email',
  'google_refused',
]);

/** The `?gmail=` value for an engine refusal message: one of the fixed refusals only. */
export const gmailRefusal = (message: string): GmailResult =>
  REFUSALS.has(message) ? (message as GmailResult) : 'google_refused';

const RETRY = "Gmail couldn't be connected. Try again.";

/** The one-line notice for a `?gmail=` value, with a tone; null for a value it doesn't know. */
export function gmailNotice(
  value: unknown,
): { text: string; tone: 'success' | 'error' } | null {
  switch (value) {
    case 'connected':
      return { text: 'Gmail connected.', tone: 'success' };
    case 'send_not_granted':
      return {
        text: "Gmail didn't grant send permission. Connect again and keep 'Send email on your behalf' ticked.",
        tone: 'error',
      };
    case 'no_refresh_token':
    case 'no_email':
    case 'google_refused':
    case 'state_invalid':
      return { text: RETRY, tone: 'error' };
    case 'cancelled':
      return { text: "Gmail wasn't connected.", tone: 'error' };
    case 'unavailable':
      return {
        text: 'The engine is unavailable. Try again shortly.',
        tone: 'error',
      };
    default:
      return null;
  }
}

/**
 * Profile ids in sending order: the stored order first (ids still in `ids`, each once),
 * then the rest in the order given, which is oldest first.
 */
export function orderProfiles(ids: string[], stored: string[]): string[] {
  const known = new Set(ids);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of stored) {
    if (known.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of ids) if (!seen.has(id)) out.push(id);
  return out;
}

/** The user's sending settings, or the defaults when they have no row yet. */
export async function loadSendingSettings(
  supabase: Client,
): Promise<SendingSettings> {
  const r = await supabase
    .from('email_settings')
    .select('dailyCap, paused, pausedReason, profileOrder, otherLanguages')
    .maybeSingle();
  if (r.error) throw loadError('email settings read', r.error);
  if (!r.data)
    return {
      dailyCap: DAILY_CAP_DEFAULT,
      paused: false,
      pausedReason: null,
      profileOrder: [],
      otherLanguages: 'translate',
    };
  const reason = r.data.pausedReason;
  return {
    dailyCap: r.data.dailyCap,
    paused: r.data.paused,
    pausedReason: reason === 'user' || reason === 'burst' ? reason : null,
    profileOrder: r.data.profileOrder ?? [],
    otherLanguages: r.data.otherLanguages === 'as_is' ? 'as_is' : 'translate',
  };
}

/** The user's blocked addresses, newest first (RLS limits the read to their own). */
export async function loadBlockedAddresses(
  supabase: Client,
): Promise<BlockedAddress[]> {
  const r = await supabase
    .from('blocked_addresses')
    .select('id, address, createdAt')
    .order('createdAt', { ascending: false });
  if (r.error) throw loadError('blocked addresses read', r.error);
  return (r.data ?? []).map((row) => ({
    id: row.id,
    address: row.address,
    createdAt: row.createdAt,
  }));
}

const invalid = (key: string, message: string): SaveResult => ({
  status: 'invalid',
  errors: { [key]: message },
});

/**
 * Saves the daily cap, the pause switch, the other-languages choice, or any of them: only the fields given are written, so a
 * cap save never touches a pause (a burst pause set meanwhile stays). Only `paused` is
 * written for a pause: the table's trigger records when and why. A user with no row gets
 * the column defaults for the field not given.
 */
export async function saveSendingSettings(
  supabase: Client,
  userId: string,
  input: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  if (typeof input !== 'object' || input === null) return FAILED;
  const i = input as Record<string, unknown>;
  const row: {
    userId: string;
    dailyCap?: number;
    paused?: boolean;
    otherLanguages?: OtherLanguages;
  } = { userId };
  if (i.dailyCap !== undefined) {
    const cap = i.dailyCap;
    if (
      typeof cap !== 'number' ||
      !Number.isInteger(cap) ||
      cap < DAILY_CAP_MIN ||
      cap > DAILY_CAP_MAX
    )
      return invalid('dailyCap', INVALID_CAP);
    row.dailyCap = cap;
  }
  if (i.paused !== undefined) {
    if (typeof i.paused !== 'boolean') return FAILED;
    row.paused = i.paused;
  }
  if (i.otherLanguages !== undefined) {
    if (!OTHER_LANGUAGES.includes(i.otherLanguages as OtherLanguages))
      return FAILED;
    row.otherLanguages = i.otherLanguages as OtherLanguages;
  }
  if (
    row.dailyCap === undefined &&
    row.paused === undefined &&
    row.otherLanguages === undefined
  )
    return FAILED;
  const r = await supabase
    .from('email_settings')
    .upsert(row, { onConflict: 'userId' });
  if (r.error) {
    log(`email settings: upsert code=${errorCode(r.error)}`);
    return FAILED;
  }
  return SAVED;
}

/** Saves the profile order: only the user's published profiles, in the order given, each once. */
export async function saveProfileOrder(
  supabase: Client,
  userId: string,
  ids: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  if (!Array.isArray(ids)) return FAILED;
  const published = await supabase
    .from('profiles')
    .select('id')
    .eq('state', 'published');
  if (published.error) {
    log(`email settings: profiles read code=${errorCode(published.error)}`);
    return FAILED;
  }
  const own = new Set((published.data ?? []).map((p) => p.id));
  const order = [
    ...new Set(
      ids.filter((id): id is string => typeof id === 'string' && own.has(id)),
    ),
  ];
  const r = await supabase
    .from('email_settings')
    .upsert({ userId, profileOrder: order }, { onConflict: 'userId' });
  if (r.error) {
    log(`email settings: order upsert code=${errorCode(r.error)}`);
    return FAILED;
  }
  return SAVED;
}

/** Blocks one address, normalized. A duplicate counts as saved. */
export async function blockAddress(
  supabase: Client,
  userId: string,
  input: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  const address =
    typeof input === 'string' ? normalizeAddress(input.slice(0, 320)) : null;
  if (!address) return invalid('_form', INVALID_ADDRESS);
  const r = await supabase
    .from('blocked_addresses')
    .insert({ userId, address });
  if (!r.error || r.error.code === '23505') return SAVED;
  if (r.error.code === '23514') return invalid('_form', INVALID_ADDRESS);
  log(`blocked addresses: insert code=${errorCode(r.error)}`);
  return FAILED;
}

/** Unblocks one address by id, under RLS (another user's row matches nothing). */
export async function unblockAddress(
  supabase: Client,
  id: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  if (typeof id !== 'string' || !UUID.test(id)) return FAILED;
  const r = await supabase.from('blocked_addresses').delete().eq('id', id);
  if (r.error) {
    log(`blocked addresses: delete code=${errorCode(r.error)}`);
    return FAILED;
  }
  return SAVED;
}
