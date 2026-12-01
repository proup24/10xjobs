import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import { fakeSupabase, type QueryCall, type Reply } from '@/test/fake-supabase';
import {
  FALLBACK_ROLE,
  MISSING_LINKEDIN,
  MISSING_NAME,
  SAMPLE_COMPANY,
  SAMPLE_FIT,
  clearProfileTemplate,
  copyTemplateToProfile,
  loadPreviewValues,
  loadTemplate,
  loadTemplates,
  previewFill,
  saveTemplate,
} from './email-template';

const P1 = '3f2b8c1e-6d4a-4b7e-9a1c-2e5f7d9b0a11';
const P2 = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const USER_ROW = {
  id: 'row-user',
  profileId: null,
  subject: 'User {role}',
  body: 'User body {name}',
};
const PROFILE_ROW = {
  id: 'row-p1',
  profileId: P1,
  subject: 'P1 {role}',
  body: 'P1 body',
};
const SAVED = { status: 'saved' };
const silent = { log: vi.fn() };

function db(opts: {
  templates?: unknown[];
  profiles?: string[];
  reply?: (c: QueryCall) => Reply | undefined;
}) {
  return fakeSupabase({
    reply: (c) => {
      const custom = opts.reply?.(c);
      if (custom) return custom;
      if (c.table === 'email_templates' && c.action === 'select') {
        const rows = opts.templates ?? [];
        if (!c.single) return { data: rows, error: null };
        const nullOnly = c.filters.some(
          (f) => f[0] === 'is' && f[1] === 'profileId',
        );
        const row = nullOnly
          ? rows.find((r) => (r as { profileId: unknown }).profileId === null)
          : rows[0];
        return { data: row ?? null, error: null };
      }
      if (c.table === 'profiles') {
        const id = c.filters.find((f) => f[0] === 'eq' && f[1] === 'id')?.[2];
        const own = (opts.profiles ?? [P1, P2]).includes(id as string);
        return { data: own ? { id } : null, error: null };
      }
      return undefined;
    },
  });
}

describe('loadTemplate', () => {
  it('a profile with its own row uses it', async () => {
    const f = db({ templates: [USER_ROW, PROFILE_ROW] });
    expect(await loadTemplate(f.supabase, P1)).toEqual({
      template: { subject: 'P1 {role}', body: 'P1 body' },
      source: 'profile',
    });
  });

  it('a profile without a row falls back to the user row', async () => {
    const f = db({ templates: [USER_ROW, PROFILE_ROW] });
    expect(await loadTemplate(f.supabase, P2)).toEqual({
      template: { subject: 'User {role}', body: 'User body {name}' },
      source: 'user',
    });
  });

  it('a profile with neither falls back to the default', async () => {
    const f = db({ templates: [] });
    expect(await loadTemplate(f.supabase, P2)).toEqual({
      template: DEFAULT_TEMPLATE,
      source: 'default',
    });
  });

  it('the user page reads the user row, never a profile row', async () => {
    const f = db({ templates: [PROFILE_ROW] });
    expect(await loadTemplate(f.supabase, null)).toEqual({
      template: DEFAULT_TEMPLATE,
      source: 'default',
    });
    const g = db({ templates: [PROFILE_ROW, USER_ROW] });
    expect((await loadTemplate(g.supabase, null)).source).toBe('user');
  });

  it('throws on a read error', async () => {
    const f = db({
      reply: (c) =>
        c.table === 'email_templates'
          ? { data: null, error: { code: '42501' } }
          : undefined,
    });
    await expect(loadTemplate(f.supabase, null)).rejects.toThrow();
  });
});

describe('loadPreviewValues', () => {
  function preview(opts: {
    role?: Reply;
    name?: string | null;
    contacts?: { value: string; isPrimary: boolean }[];
  }) {
    return fakeSupabase({
      rpc: () => opts.role ?? { data: null, error: null },
      reply: (c) => {
        if (c.table === 'users')
          return {
            data: opts.name === undefined ? null : { name: opts.name },
            error: null,
          };
        if (c.table === 'contacts')
          return { data: opts.contacts ?? [], error: null };
        return undefined;
      },
    });
  }

  it('takes the newest post role, the name and the primary LinkedIn', async () => {
    const f = preview({
      role: { data: 'Staff Engineer', error: null },
      name: 'Ada Lovelace',
      contacts: [
        { value: 'https://linkedin.com/in/old', isPrimary: false },
        { value: 'https://linkedin.com/in/ada', isPrimary: true },
      ],
    });
    expect(await loadPreviewValues(f.supabase)).toEqual({
      role: 'Staff Engineer',
      name: 'Ada Lovelace',
      linkedin: 'https://linkedin.com/in/ada',
    });
    expect(f.rpcs('email_preview_role')).toHaveLength(1);
    const [contacts] = f.queries('contacts');
    expect(contacts.filters).toContainEqual(['eq', 'kind', 'linkedin']);
    expect(contacts.filters).toContainEqual([
      'order',
      'createdAt',
      { ascending: true },
    ]);
  });

  it('without a primary takes the oldest LinkedIn', async () => {
    const f = preview({
      contacts: [
        { value: 'https://linkedin.com/in/first', isPrimary: false },
        { value: 'https://linkedin.com/in/second', isPrimary: false },
      ],
    });
    expect((await loadPreviewValues(f.supabase)).linkedin).toBe(
      'https://linkedin.com/in/first',
    );
  });

  it('no post role, a blank name and no LinkedIn: the fallback role and nulls', async () => {
    const f = preview({ name: '   ' });
    expect(await loadPreviewValues(f.supabase)).toEqual({
      role: FALLBACK_ROLE,
      name: null,
      linkedin: null,
    });
    expect(FALLBACK_ROLE).toBe('Senior Full Stack Engineer');
  });

  it('a role read error falls back to the sample role', async () => {
    const f = preview({ role: { data: null, error: { code: '500' } } });
    expect((await loadPreviewValues(f.supabase)).role).toBe(FALLBACK_ROLE);
  });
});

describe('loadTemplates', () => {
  const FR_USER = {
    ...USER_ROW,
    id: 'row-fr',
    language: 'fr',
    translated: true,
    subject: 'FR {role}',
    body: 'FR {name}',
  };
  const FR_PROFILE = {
    ...PROFILE_ROW,
    id: 'row-p1-fr',
    language: 'fr',
    translated: false,
  };

  it('lists en first, then the saved languages; en is the default when it has no row', async () => {
    const f = db({ templates: [FR_USER] });
    const { templates, source } = await loadTemplates(f.supabase, null);
    expect(templates.map((t) => [t.language, t.translated])).toEqual([
      ['en', false],
      ['fr', true],
    ]);
    expect(templates[0].template).toEqual(DEFAULT_TEMPLATE);
    expect(source).toBe('user');
  });

  it("a profile's row wins over the user's per language", async () => {
    const f = db({ templates: [USER_ROW, FR_USER, PROFILE_ROW, FR_PROFILE] });
    const { templates, source } = await loadTemplates(f.supabase, P1);
    expect(templates.map((t) => t.template.subject)).toEqual([
      'P1 {role}',
      'P1 {role}',
    ]);
    expect(templates[1]).toMatchObject({ language: 'fr', translated: false });
    expect(source).toBe('profile');
    const g = await loadTemplates(f.supabase, P2);
    expect(g.templates.map((t) => t.template.subject)).toEqual([
      'User {role}',
      'FR {role}',
    ]);
    expect(g.source).toBe('user');
  });

  it('the user page never shows a profile row', async () => {
    const f = db({ templates: [PROFILE_ROW] });
    const { templates, source } = await loadTemplates(f.supabase, null);
    expect(templates).toHaveLength(1);
    expect(templates[0].template).toEqual(DEFAULT_TEMPLATE);
    expect(source).toBe('default');
  });
});

describe('previewFill', () => {
  it('puts a visible marker where a value is missing', () => {
    expect(previewFill({ role: 'R', name: null, linkedin: null })).toEqual({
      role: 'R',
      name: MISSING_NAME,
      linkedin: MISSING_LINKEDIN,
      company: SAMPLE_COMPANY,
      fit: SAMPLE_FIT,
    });
    expect(MISSING_NAME).toBe('[missing: your name]');
    expect(MISSING_LINKEDIN).toBe('[missing: your LinkedIn link]');
  });

  it('keeps the values it has', () => {
    expect(previewFill({ role: 'R', name: 'Ada', linkedin: 'L' })).toEqual({
      role: 'R',
      name: 'Ada',
      linkedin: 'L',
      company: 'Acme',
      fit: "I've worked with TypeScript and Node.js, both of which your post lists.",
    });
  });
});

describe('saveTemplate', () => {
  const T = { subject: 'Hi {role}', body: 'Body {name}' };

  it('refuses {city} under its field and writes nothing', async () => {
    const f = db({});
    expect(
      await saveTemplate(
        f.supabase,
        'u1',
        null,
        { subject: 'Hi', body: 'At {city}' },
        silent,
      ),
    ).toEqual({
      status: 'invalid',
      errors: {
        body: 'The body has a brace that is not {role}, {name}, {linkedin}, {company} or {fit}.',
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it('refuses a malformed input without a query', async () => {
    const f = db({});
    expect(
      await saveTemplate(f.supabase, 'u1', null, { subject: 1 }, silent),
    ).toEqual({ status: 'failed' });
    expect(
      await saveTemplate(f.supabase, 'u1', 'not-a-uuid', T, silent),
    ).toEqual({ status: 'failed' });
    expect(f.calls).toHaveLength(0);
  });

  it('the user template: inserts when there is no row', async () => {
    const f = db({ templates: [] });
    expect(await saveTemplate(f.supabase, 'u1', null, T, silent)).toEqual(
      SAVED,
    );
    const [insert] = f.queries('email_templates', 'insert');
    expect(insert.payload).toEqual({
      userId: 'u1',
      profileId: null,
      language: 'en',
      subject: 'Hi {role}',
      body: 'Body {name}',
      translated: false,
    });
    expect(f.queries('email_templates', 'update')).toHaveLength(0);
  });

  it('the user template: updates the existing row by id', async () => {
    const f = db({ templates: [USER_ROW] });
    expect(await saveTemplate(f.supabase, 'u1', null, T, silent)).toEqual(
      SAVED,
    );
    const [update] = f.queries('email_templates', 'update');
    expect(update.payload).toEqual({
      subject: 'Hi {role}',
      body: 'Body {name}',
      translated: false,
    });
    expect(update.filters).toContainEqual(['eq', 'id', 'row-user']);
    expect(f.queries('email_templates', 'insert')).toHaveLength(0);
  });

  it('the user template: an insert that loses a race updates the row instead', async () => {
    const f = db({
      templates: [],
      reply: (c) =>
        c.table === 'email_templates' && c.action === 'insert'
          ? { data: null, error: { code: '23505' } }
          : undefined,
    });
    expect(await saveTemplate(f.supabase, 'u1', null, T, silent)).toEqual(
      SAVED,
    );
    const [update] = f.queries('email_templates', 'update');
    expect(update.filters).toContainEqual(['is', 'profileId', null]);
    expect(update.filters).toContainEqual(['eq', 'userId', 'u1']);
  });

  it('a profile template upserts on (userId, profileId) after the ownership read', async () => {
    const f = db({});
    expect(await saveTemplate(f.supabase, 'u1', P1, T, silent)).toEqual(SAVED);
    expect(f.trail()).toEqual(['profiles.select', 'email_templates.upsert']);
    const [upsert] = f.queries('email_templates', 'upsert');
    expect(upsert.payload).toEqual({
      userId: 'u1',
      profileId: P1,
      language: 'en',
      subject: 'Hi {role}',
      body: 'Body {name}',
      translated: false,
    });
    expect(upsert.options).toEqual({ onConflict: 'userId,profileId,language' });
  });

  it('saves in the language given and refuses a code that is not two lowercase letters', async () => {
    const f = db({});
    expect(await saveTemplate(f.supabase, 'u1', P1, T, silent, 'fr')).toEqual(
      SAVED,
    );
    expect(f.queries('email_templates', 'upsert')[0].payload).toMatchObject({
      language: 'fr',
      translated: false,
    });
    for (const bad of ['FR', 'fra', 'f', '', 1]) {
      const g = db({});
      expect(await saveTemplate(g.supabase, 'u1', P1, T, silent, bad)).toEqual({
        status: 'failed',
      });
      expect(g.queries('email_templates')).toHaveLength(0);
    }
  });

  it("another user's profile fails without a write", async () => {
    const f = db({ profiles: [] });
    expect(await saveTemplate(f.supabase, 'u1', P1, T, silent)).toEqual({
      status: 'failed',
    });
    expect(f.queries('email_templates')).toHaveLength(0);
  });

  it('a database refusal is a form error', async () => {
    const f = db({
      reply: (c) =>
        c.table === 'email_templates' && c.action === 'upsert'
          ? { data: null, error: { code: '23514', message: 'refused' } }
          : undefined,
    });
    expect(await saveTemplate(f.supabase, 'u1', P1, T, silent)).toEqual({
      status: 'invalid',
      errors: { _form: 'refused' },
    });
  });
});

describe('switching a profile between templates', () => {
  it('copyTemplateToProfile copies the user template into a profile row', async () => {
    const f = db({ templates: [USER_ROW] });
    expect(await copyTemplateToProfile(f.supabase, 'u1', P1, silent)).toEqual(
      SAVED,
    );
    const [insert] = f.queries('email_templates', 'insert');
    expect(insert.payload).toEqual([
      {
        userId: 'u1',
        profileId: P1,
        language: 'en',
        translated: false,
        subject: 'User {role}',
        body: 'User body {name}',
      },
    ]);
  });

  it('copyTemplateToProfile copies the default when the user has none', async () => {
    const f = db({ templates: [] });
    await copyTemplateToProfile(f.supabase, 'u1', P1, silent);
    const [insert] = f.queries('email_templates', 'insert');
    expect(insert.payload).toEqual([
      {
        userId: 'u1',
        profileId: P1,
        language: 'en',
        translated: false,
        ...DEFAULT_TEMPLATE,
      },
    ]);
  });

  it('copyTemplateToProfile keeps a row the profile already has', async () => {
    const f = db({
      templates: [USER_ROW],
      reply: (c) =>
        c.table === 'email_templates' && c.action === 'insert'
          ? { data: null, error: { code: '23505' } }
          : undefined,
    });
    expect(await copyTemplateToProfile(f.supabase, 'u1', P1, silent)).toEqual(
      SAVED,
    );
    expect(f.queries('email_templates', 'update')).toHaveLength(0);
  });

  it("copyTemplateToProfile refuses another user's profile", async () => {
    const f = db({ profiles: [] });
    expect(await copyTemplateToProfile(f.supabase, 'u1', P1, silent)).toEqual({
      status: 'failed',
    });
    expect(f.queries('email_templates')).toHaveLength(0);
  });

  it("clearProfileTemplate deletes the profile's row only", async () => {
    const f = db({});
    expect(await clearProfileTemplate(f.supabase, 'u1', P1, silent)).toEqual(
      SAVED,
    );
    const [del] = f.queries('email_templates', 'delete');
    expect(del.filters).toContainEqual(['eq', 'profileId', P1]);
    expect(del.filters).toContainEqual(['eq', 'userId', 'u1']);
  });

  it('clearProfileTemplate refuses a malformed id', async () => {
    const f = db({});
    expect(
      await clearProfileTemplate(f.supabase, 'u1', 'nope', silent),
    ).toEqual({ status: 'failed' });
    expect(f.calls).toHaveLength(0);
  });
});
