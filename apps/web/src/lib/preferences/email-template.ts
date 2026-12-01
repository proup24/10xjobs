import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import {
  DEFAULT_TEMPLATE,
  validateTemplate,
  type Placeholder,
  type Template,
} from '@xjobs/email';
import { errorCode } from '@/lib/resume/errors';
import { loadError } from '@/lib/setup/load';
import {
  FAILED,
  SAVED,
  failure,
  logger,
  type Deps,
  type SaveResult,
} from '@/lib/setup/save-result';
import { UUID } from '@/lib/setup/answers';

type Client = SupabaseClient<Database>;

export type TemplateSource = 'default' | 'user' | 'profile';

/** The preview's values; null where the user has none yet. */
export type PreviewValues = {
  role: string;
  name: string | null;
  linkedin: string | null;
};

/** The preview's role when the user has no qualified post role yet. */
export const FALLBACK_ROLE = 'Senior Full Stack Engineer';
/** Shown in the preview only, in place of a value the user hasn't given; never saved. */
export const MISSING_NAME = '[missing: your name]';
export const MISSING_LINKEDIN = '[missing: your LinkedIn link]';

const PREFIX = 'email template';

const isUuid = (id: unknown): id is string =>
  typeof id === 'string' && UUID.test(id);

/**
 * The template a profile sends with (its own row, else the user's, else the default), or
 * with `profileId` null the user's own (their row, else the default). RLS limits the read
 * to the user's rows: one per profile at most, plus one user-wide.
 */
export async function loadTemplate(
  supabase: Client,
  profileId: string | null,
): Promise<{ template: Template; source: TemplateSource }> {
  const r = await supabase
    .from('email_templates')
    .select('profileId, subject, body');
  if (r.error) throw loadError('email templates read', r.error);
  const rows = r.data ?? [];
  const own =
    profileId === null
      ? undefined
      : rows.find((t) => t.profileId === profileId);
  if (own) return { template: pick(own), source: 'profile' };
  const user = rows.find((t) => t.profileId === null);
  if (user) return { template: pick(user), source: 'user' };
  return { template: DEFAULT_TEMPLATE, source: 'default' };
}

const pick = (t: Template): Template => ({ subject: t.subject, body: t.body });

/**
 * The preview's values: the newest qualified post role's title (or a sample role), the
 * user's name (null when blank) and their LinkedIn link (the primary one, else the oldest).
 */
export async function loadPreviewValues(
  supabase: Client,
): Promise<PreviewValues> {
  const [role, user, contacts] = await Promise.all([
    supabase.rpc('email_preview_role'),
    supabase.from('users').select('name').maybeSingle(),
    supabase
      .from('contacts')
      .select('value, isPrimary')
      .eq('kind', 'linkedin')
      .order('createdAt', { ascending: true }),
  ]);
  if (user.error) throw loadError('users read', user.error);
  if (contacts.error) throw loadError('contacts read', contacts.error);
  // The generated type says string, but the function returns null with no role. A failed
  // read only costs the preview its real role.
  const title = role.error ? null : (role.data as string | null);
  const name = user.data?.name?.trim() ? user.data.name.trim() : null;
  const rows = contacts.data ?? [];
  const linkedin = (rows.find((c) => c.isPrimary) ?? rows[0])?.value ?? null;
  return {
    role: title?.trim() ? title.trim() : FALLBACK_ROLE,
    name,
    linkedin,
  };
}

/** The values the preview renders with: a visible marker where one is missing. */
export const previewFill = (v: PreviewValues): Record<Placeholder, string> => ({
  role: v.role,
  name: v.name ?? MISSING_NAME,
  linkedin: v.linkedin ?? MISSING_LINKEDIN,
  company: '',
  fit: '',
});

const asTemplate = (input: unknown): Template | null => {
  if (typeof input !== 'object' || input === null) return null;
  const { subject, body } = input as Record<string, unknown>;
  return typeof subject === 'string' && typeof body === 'string'
    ? { subject, body }
    : null;
};

/** The profile is one RLS returns to this user. */
async function ownsProfile(
  supabase: Client,
  profileId: string,
  log: (line: string) => void,
): Promise<boolean> {
  const r = await supabase
    .from('profiles')
    .select('id')
    .eq('id', profileId)
    .maybeSingle();
  if (r.error) {
    log(`${PREFIX}: profile read code=${errorCode(r.error)}`);
    return false;
  }
  return r.data !== null;
}

/**
 * Saves the user's template (`profileId` null) or a profile's, after `validateTemplate`:
 * a refusal is `invalid` under its field, with nothing written. The user-wide row has no
 * conflict target PostgREST can name (a partial unique index), so it is read, then updated
 * or inserted; an insert that loses a race updates the row that won.
 */
export async function saveTemplate(
  supabase: Client,
  userId: string,
  profileId: unknown,
  input: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  const t = asTemplate(input);
  if (!t || (profileId !== null && !isUuid(profileId))) return FAILED;
  const check = validateTemplate(t);
  if (!check.ok)
    return { status: 'invalid', errors: { [check.field]: check.message } };
  const fields = { subject: t.subject, body: t.body };

  if (profileId !== null) {
    if (!(await ownsProfile(supabase, profileId, log))) return FAILED;
    const r = await supabase
      .from('email_templates')
      .upsert(
        { userId, profileId, ...fields },
        { onConflict: 'userId,profileId' },
      );
    return r.error ? failure(log, 'upsert', r.error, PREFIX) : SAVED;
  }

  const read = await supabase
    .from('email_templates')
    .select('id')
    .is('profileId', null)
    .maybeSingle();
  if (read.error) return failure(log, 'read', read.error, PREFIX);
  if (read.data) {
    const r = await supabase
      .from('email_templates')
      .update(fields)
      .eq('id', read.data.id);
    return r.error ? failure(log, 'update', r.error, PREFIX) : SAVED;
  }
  const ins = await supabase
    .from('email_templates')
    .insert({ userId, profileId: null, ...fields });
  if (!ins.error) return SAVED;
  if (ins.error.code !== '23505')
    return failure(log, 'insert', ins.error, PREFIX);
  // Another save made the row first: this one is the newer edit.
  const r = await supabase
    .from('email_templates')
    .update(fields)
    .eq('userId', userId)
    .is('profileId', null);
  return r.error ? failure(log, 'update', r.error, PREFIX) : SAVED;
}

/**
 * Gives a profile its own template, starting as a copy of the user's (or the default). A
 * profile that already has one keeps it.
 */
export async function copyTemplateToProfile(
  supabase: Client,
  userId: string,
  profileId: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  if (!isUuid(profileId)) return FAILED;
  if (!(await ownsProfile(supabase, profileId, log))) return FAILED;
  let template: Template;
  try {
    ({ template } = await loadTemplate(supabase, null));
  } catch {
    log(`${PREFIX}: copy read failed`);
    return FAILED;
  }
  const r = await supabase
    .from('email_templates')
    .insert({ userId, profileId, ...template });
  if (!r.error || r.error.code === '23505') return SAVED;
  return failure(log, 'copy insert', r.error, PREFIX);
}

/** Puts a profile back on the user's template: deletes the profile's own row. */
export async function clearProfileTemplate(
  supabase: Client,
  userId: string,
  profileId: unknown,
  deps: Deps = {},
): Promise<SaveResult> {
  const log = logger(deps);
  if (!isUuid(profileId)) return FAILED;
  const r = await supabase
    .from('email_templates')
    .delete()
    .eq('userId', userId)
    .eq('profileId', profileId);
  return r.error ? failure(log, 'delete', r.error, PREFIX) : SAVED;
}
