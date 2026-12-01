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

/** The preview's sample company and fit line: shown only in the editor, never saved. */
export const SAMPLE_COMPANY = 'Acme';
export const SAMPLE_FIT =
  "I've worked with TypeScript and Node.js, both of which your post lists.";
/** The language every user has a template in; the others are added on top. */
export const BASE_LANGUAGE = 'en';
const LANGUAGE = /^[a-z]{2}$/;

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
    .select('profileId, subject, body')
    .eq('language', BASE_LANGUAGE);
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

export type LanguageTemplate = {
  language: string;
  template: Template;
  /** Claude translated it from the English one and the user has not edited it since. */
  translated: boolean;
};

/**
 * Every language the user (`profileId` null) or the profile sends in: `en` first (the default
 * when there is no row), then the saved languages in alphabetical order. Per language a
 * profile's own row wins over the user's.
 */
export async function loadTemplates(
  supabase: Client,
  profileId: string | null,
): Promise<{ templates: LanguageTemplate[]; source: TemplateSource }> {
  const r = await supabase
    .from('email_templates')
    .select('profileId, language, translated, subject, body');
  if (r.error) throw loadError('email templates read', r.error);
  const rows = r.data ?? [];
  const byLanguage = new Map<string, LanguageTemplate>();
  const scopes: Array<string | null> =
    profileId === null ? [null] : [null, profileId];
  // The user's rows first, then the profile's over them.
  for (const scope of scopes) {
    for (const t of rows) {
      if (t.profileId !== scope) continue;
      const language = t.language ?? BASE_LANGUAGE;
      byLanguage.set(language, {
        language,
        template: pick(t),
        translated: t.translated ?? false,
      });
    }
  }
  if (!byLanguage.has(BASE_LANGUAGE))
    byLanguage.set(BASE_LANGUAGE, {
      language: BASE_LANGUAGE,
      template: DEFAULT_TEMPLATE,
      translated: false,
    });
  const templates = [...byLanguage.values()].sort((a, b) =>
    a.language === BASE_LANGUAGE
      ? -1
      : b.language === BASE_LANGUAGE
        ? 1
        : a.language.localeCompare(b.language),
  );
  const source: TemplateSource =
    profileId !== null && rows.some((t) => t.profileId === profileId)
      ? 'profile'
      : rows.some((t) => t.profileId === null)
        ? 'user'
        : 'default';
  return { templates, source };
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
  company: SAMPLE_COMPANY,
  fit: SAMPLE_FIT,
});

const asTemplate = (input: unknown): Template | null => {
  if (typeof input !== 'object' || input === null) return null;
  const { subject, body } = input as Record<string, unknown>;
  return typeof subject === 'string' && typeof body === 'string'
    ? { subject, body }
    : null;
};

const asLanguage = (language: unknown): string | null =>
  typeof language === 'string' && LANGUAGE.test(language) ? language : null;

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
 * or inserted, per language; an insert that loses a race updates the row that won.
 */
export async function saveTemplate(
  supabase: Client,
  userId: string,
  profileId: unknown,
  input: unknown,
  deps: Deps = {},
  language: unknown = BASE_LANGUAGE,
): Promise<SaveResult> {
  const log = logger(deps);
  const t = asTemplate(input);
  const lang = asLanguage(language);
  if (!t || !lang || (profileId !== null && !isUuid(profileId))) return FAILED;
  const check = validateTemplate(t);
  if (!check.ok)
    return { status: 'invalid', errors: { [check.field]: check.message } };
  // A save makes the template the user's own: it is no longer Claude's translation.
  const fields = { subject: t.subject, body: t.body, translated: false };

  if (profileId !== null) {
    if (!(await ownsProfile(supabase, profileId, log))) return FAILED;
    const r = await supabase
      .from('email_templates')
      .upsert(
        { userId, profileId, language: lang, ...fields },
        { onConflict: 'userId,profileId,language' },
      );
    return r.error ? failure(log, 'upsert', r.error, PREFIX) : SAVED;
  }

  const read = await supabase
    .from('email_templates')
    .select('id')
    .is('profileId', null)
    .eq('language', lang)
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
    .insert({ userId, profileId: null, language: lang, ...fields });
  if (!ins.error) return SAVED;
  if (ins.error.code !== '23505')
    return failure(log, 'insert', ins.error, PREFIX);
  // Another save made the row first: this one is the newer edit.
  const r = await supabase
    .from('email_templates')
    .update(fields)
    .eq('userId', userId)
    .is('profileId', null)
    .eq('language', lang);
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
  let templates: LanguageTemplate[];
  try {
    ({ templates } = await loadTemplates(supabase, null));
  } catch {
    log(`${PREFIX}: copy read failed`);
    return FAILED;
  }
  // One row per language, so the profile keeps each of the user's languages.
  const r = await supabase.from('email_templates').insert(
    templates.map((t) => ({
      userId,
      profileId,
      language: t.language,
      translated: t.translated,
      ...t.template,
    })),
  );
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
