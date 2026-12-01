import { randomUUID } from 'node:crypto';
import { ADDRESS_CASES, DEFAULT_TEMPLATE, TEMPLATE_CASES } from '@xjobs/email';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  publishProfile,
  seedMatchOn,
  seedPost,
  seedPostRole,
  seedProfile,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// Detailed jobs reference the users' profiles, so they go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

// Postgres' unique_violation, check_violation and insufficient_privilege.
const UNIQUE = '23505';
const CHECK = '23514';
const PRIVILEGE = '42501';

const adminRows = async (
  table: string,
  column: string,
  value: string,
): Promise<Record<string, unknown>[]> => {
  const { data, error } = await admin()
    .from(table)
    .select('*')
    .eq(column, value);
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>[];
};

describe('normalize_email_address', () => {
  it.each(ADDRESS_CASES)(
    'matches normalizeAddress for $input',
    async ({ input, expected }) => {
      const got = await withCatalog(async (c) => {
        const { rows } = await c.query<{ address: string | null }>(
          'select public.normalize_email_address($1) as address',
          [input],
        );
        return rows[0].address;
      });
      expect(got).toBe(expected);
    },
  );
});

describe('email_template_valid', () => {
  it.each(TEMPLATE_CASES)('matches validateTemplate: $name', async (c) => {
    const got = await withCatalog(async (client) => {
      const { rows } = await client.query<{ ok: boolean }>(
        'select public.email_template_valid($1, $2) as ok',
        [c.template.subject, c.template.body],
      );
      return rows[0].ok;
    });
    expect(got).toBe(c.ok);
  });
});

describe('email_settings', () => {
  let a: TestUser;
  let b: TestUser;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    const { error } = await a.client
      .from('email_settings')
      .insert({ userId: a.id });
    expect(error).toBeNull();
  });

  const settingsOf = async (userId: string) =>
    (await adminRows('email_settings', 'userId', userId))[0];

  it('has its defaults', async () => {
    const row = await settingsOf(a.id);
    expect(row).toMatchObject({
      dailyCap: 50,
      paused: false,
      pausedReason: null,
      pausedAt: null,
      resumedAt: null,
      profileOrder: [],
      otherLanguages: 'translate',
    });
  });

  it('lets the owner set otherLanguages to translate or as_is, nothing else', async () => {
    for (const otherLanguages of ['as_is', 'translate']) {
      const { error } = await a.client
        .from('email_settings')
        .update({ otherLanguages })
        .eq('userId', a.id);
      expect(error).toBeNull();
      expect((await settingsOf(a.id))?.['otherLanguages']).toBe(otherLanguages);
    }
    const { error } = await a.client
      .from('email_settings')
      .update({ otherLanguages: 'skip' })
      .eq('userId', a.id);
    expect(error?.code).toBe(CHECK);
  });

  it('refuses a daily cap of 0 or 101', async () => {
    for (const dailyCap of [0, 101]) {
      const { error } = await a.client
        .from('email_settings')
        .update({ dailyCap })
        .eq('userId', a.id);
      expect(error?.code).toBe(CHECK);
    }
    const { error } = await a.client
      .from('email_settings')
      .update({ dailyCap: 100 })
      .eq('userId', a.id);
    expect(error).toBeNull();
  });

  it('pausing records the user as the reason and the time', async () => {
    const { error } = await a.client
      .from('email_settings')
      .update({ paused: true })
      .eq('userId', a.id);
    expect(error).toBeNull();
    const row = await settingsOf(a.id);
    expect(row?.['pausedReason']).toBe('user');
    expect(row?.['pausedAt']).not.toBeNull();
  });

  it('resuming clears the reason and records the time', async () => {
    const { error } = await a.client
      .from('email_settings')
      .update({ paused: false })
      .eq('userId', a.id);
    expect(error).toBeNull();
    const row = await settingsOf(a.id);
    expect(row?.['pausedReason']).toBeNull();
    expect(row?.['resumedAt']).not.toBeNull();
  });

  it('a burst pause by the engine keeps its reason', async () => {
    const { error } = await admin()
      .from('email_settings')
      .update({ paused: true, pausedReason: 'burst' })
      .eq('userId', a.id);
    expect(error).toBeNull();
    const row = await settingsOf(a.id);
    expect(row?.['pausedReason']).toBe('burst');
    expect(row?.['pausedAt']).not.toBeNull();
  });

  // A client can no longer write pausedReason (column grants), so the check is exercised as
  // the engine, which is who writes 'burst'.
  it('refuses an unknown pause reason', async () => {
    const { error } = await admin()
      .from('email_settings')
      .update({ pausedReason: 'bored' })
      .eq('userId', a.id);
    expect(error?.code).toBe(CHECK);
  });

  it("another user can't read, write or delete the owner's row", async () => {
    const before = await settingsOf(a.id);
    const read = await b.client
      .from('email_settings')
      .select('*')
      .eq('userId', a.id);
    expect(read.data ?? []).toEqual([]);

    const updated = await b.client
      .from('email_settings')
      .update({ dailyCap: 1 })
      .eq('userId', a.id)
      .select();
    expect(updated.data ?? []).toEqual([]);

    await b.client.from('email_settings').delete().eq('userId', a.id);
    expect(await settingsOf(a.id)).toEqual(before);

    const inserted = await b.client
      .from('email_settings')
      .insert({ userId: randomUUID() });
    expect(inserted.error?.code).toBe(PRIVILEGE);
  });

  it('a user cannot create settings for another user', async () => {
    const { error } = await a.client
      .from('email_settings')
      .insert({ userId: b.id });
    expect(error?.code).toBe(PRIVILEGE);
    expect(await adminRows('email_settings', 'userId', b.id)).toEqual([]);
  });
});

describe('email_templates', () => {
  let a: TestUser;
  let b: TestUser;
  let profileA: string;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    profileA = await seedProfile(a.id);
  });

  const insert = (
    user: TestUser,
    row: {
      subject: string;
      body: string;
      profileId?: string | null;
      language?: string;
    },
    userId = user.id,
  ) =>
    user.client
      .from('email_templates')
      .insert({ id: randomUUID(), userId, profileId: null, ...row })
      .select('id')
      .maybeSingle();

  it.each(TEMPLATE_CASES)('stores only valid templates: $name', async (c) => {
    const { data, error } = await insert(a, c.template);
    if (c.ok) {
      expect(error).toBeNull();
      // One user-wide template per user: remove it for the next case.
      await a.client
        .from('email_templates')
        .delete()
        .eq('userId', a.id)
        .is('profileId', null);
      expect(data).not.toBeNull();
    } else {
      expect(error?.code).toBe(CHECK);
    }
  });

  it('a user-wide template and one per profile coexist; a second user-wide one fails', async () => {
    const userWide = await insert(a, DEFAULT_TEMPLATE);
    expect(userWide.error).toBeNull();
    const perProfile = await insert(a, {
      ...DEFAULT_TEMPLATE,
      profileId: profileA,
    });
    expect(perProfile.error).toBeNull();

    const secondUserWide = await insert(a, DEFAULT_TEMPLATE);
    expect(secondUserWide.error?.code).toBe(UNIQUE);
    const secondPerProfile = await insert(a, {
      ...DEFAULT_TEMPLATE,
      profileId: profileA,
    });
    expect(secondPerProfile.error?.code).toBe(UNIQUE);
  });

  it('one template per user, profile and language', async () => {
    const c = await createTestUser();
    const profileC = await seedProfile(c.id);
    const row = { ...DEFAULT_TEMPLATE, language: 'fr' };
    expect((await insert(c, row)).error).toBeNull();
    expect((await insert(c, row)).error?.code).toBe(UNIQUE);
    // Another language, and the same language on a profile, are separate rows.
    expect((await insert(c, { ...row, language: 'de' })).error).toBeNull();
    expect((await insert(c, { ...row, profileId: profileC })).error).toBeNull();
    expect((await insert(c, { ...row, profileId: profileC })).error?.code).toBe(
      UNIQUE,
    );
  });

  it('language is two lowercase letters; translated defaults to false', async () => {
    const c = await createTestUser();
    for (const language of ['EN', 'eng', 'e', '1a']) {
      const { error } = await insert(c, { ...DEFAULT_TEMPLATE, language });
      expect(error?.code).toBe(CHECK);
    }
    const { data } = await c.client
      .from('email_templates')
      .select('language, translated')
      .eq('userId', c.id);
    expect(data ?? []).toEqual([]);
    expect((await insert(c, DEFAULT_TEMPLATE)).error).toBeNull();
    const { data: row } = await c.client
      .from('email_templates')
      .select('language, translated')
      .eq('userId', c.id)
      .single();
    expect(row).toEqual({ language: 'en', translated: false });
  });

  it("a template cannot point at another user's profile", async () => {
    const { error } = await insert(b, {
      ...DEFAULT_TEMPLATE,
      profileId: profileA,
    });
    expect(error).not.toBeNull();
  });

  it("another user can't read, insert, update or delete the owner's templates", async () => {
    const before = await adminRows('email_templates', 'userId', a.id);
    expect(before.length).toBeGreaterThan(0);

    const read = await b.client
      .from('email_templates')
      .select('*')
      .eq('userId', a.id);
    expect(read.data ?? []).toEqual([]);

    const updated = await b.client
      .from('email_templates')
      .update({ subject: 'Changed' })
      .eq('userId', a.id)
      .select();
    expect(updated.data ?? []).toEqual([]);

    await b.client.from('email_templates').delete().eq('userId', a.id);

    const inserted = await insert(b, DEFAULT_TEMPLATE, a.id);
    expect(inserted.error?.code).toBe(PRIVILEGE);

    expect(await adminRows('email_templates', 'userId', a.id)).toEqual(before);
  });

  it('the owner updates and deletes their template', async () => {
    const { data } = await a.client
      .from('email_templates')
      .update({ subject: 'Hello {name}' })
      .eq('userId', a.id)
      .is('profileId', null)
      .select('subject');
    expect(data).toEqual([{ subject: 'Hello {name}' }]);

    const bad = await a.client
      .from('email_templates')
      .update({ subject: 'Hello {city}' })
      .eq('userId', a.id)
      .is('profileId', null);
    expect(bad.error?.code).toBe(CHECK);

    await a.client.from('email_templates').delete().eq('profileId', profileA);
    expect(await adminRows('email_templates', 'profileId', profileA)).toEqual(
      [],
    );
  });
});

describe('blocked_addresses', () => {
  let a: TestUser;
  let b: TestUser;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
  });

  const block = (user: TestUser, address: string, userId = user.id) =>
    user.client
      .from('blocked_addresses')
      .insert({ id: randomUUID(), userId, address })
      .select('id, address')
      .maybeSingle();

  it('stores the normalized address', async () => {
    const { data, error } = await block(a, '  Jobs+x@Acme.com');
    expect(error).toBeNull();
    expect(data?.address).toBe('jobs@acme.com');
  });

  it('refuses an address that is not one', async () => {
    const { error } = await block(a, 'no-at-sign');
    expect(error?.code).toBe(CHECK);
  });

  it('refuses the same address twice, however it is spelled', async () => {
    const { error } = await block(a, 'JOBS@acme.com');
    expect(error?.code).toBe(UNIQUE);
  });

  it('another user may block the same address', async () => {
    const { error } = await block(b, 'jobs@acme.com');
    expect(error).toBeNull();
  });

  it("another user can't read, insert, update or delete the owner's blocks", async () => {
    const before = await adminRows('blocked_addresses', 'userId', a.id);
    expect(before).toHaveLength(1);

    const read = await b.client
      .from('blocked_addresses')
      .select('*')
      .eq('userId', a.id);
    expect(read.data ?? []).toEqual([]);

    const updated = await b.client
      .from('blocked_addresses')
      .update({ address: 'other@acme.com' })
      .eq('userId', a.id)
      .select();
    expect(updated.data ?? []).toEqual([]);

    await b.client.from('blocked_addresses').delete().eq('userId', a.id);

    const inserted = await block(b, 'other@acme.com', a.id);
    expect(inserted.error?.code).toBe(PRIVILEGE);

    expect(await adminRows('blocked_addresses', 'userId', a.id)).toEqual(
      before,
    );
  });

  it('the owner cannot update a block, only delete it', async () => {
    const updated = await a.client
      .from('blocked_addresses')
      .update({ address: 'other@acme.com' })
      .eq('userId', a.id)
      .select();
    expect(updated.data ?? []).toEqual([]);
    expect(
      (await adminRows('blocked_addresses', 'userId', a.id))[0]?.['address'],
    ).toBe('jobs@acme.com');

    await a.client.from('blocked_addresses').delete().eq('userId', a.id);
    expect(await adminRows('blocked_addresses', 'userId', a.id)).toEqual([]);
  });
});

describe('gmail_connections', () => {
  let a: TestUser;

  beforeAll(async () => {
    a = await createTestUser();
    const { error } = await admin()
      .from('gmail_connections')
      .insert({
        userId: a.id,
        address: 'me@gmail.com',
        refreshTokenCiphertext: 'Y2lwaGVydGV4dA==',
        scopes: ['https://www.googleapis.com/auth/gmail.send'],
        connectedAt: new Date().toISOString(),
        status: 'connected',
      });
    expect(error).toBeNull();
  });

  it('returns nothing to its own signed-in user', async () => {
    const { data } = await a.client.from('gmail_connections').select('*');
    expect(data ?? []).toEqual([]);
  });

  it('cannot be written by a signed-in user', async () => {
    const before = await adminRows('gmail_connections', 'userId', a.id);
    expect(before).toHaveLength(1);

    const inserted = await a.client.from('gmail_connections').insert({
      userId: a.id,
      address: 'other@gmail.com',
      refreshTokenCiphertext: 'x',
      scopes: [],
      connectedAt: new Date().toISOString(),
      status: 'connected',
    });
    expect(inserted.error?.code).toBe(PRIVILEGE);

    await a.client
      .from('gmail_connections')
      .update({ status: 'revoked' })
      .eq('userId', a.id);
    await a.client.from('gmail_connections').delete().eq('userId', a.id);

    expect(await adminRows('gmail_connections', 'userId', a.id)).toEqual(
      before,
    );
  });

  it('refuses an unknown status', async () => {
    const { error } = await admin()
      .from('gmail_connections')
      .update({ status: 'paused' })
      .eq('userId', a.id);
    expect(error?.code).toBe(CHECK);
  });
});

describe('email_preview_role', () => {
  let a: TestUser;
  let b: TestUser;
  let profileA: string;

  const roleTitled = async (title: string) => {
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'role', email: 'jobs@acme.test', title }],
    });
    return seedPostRole(post, 'role');
  };

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    profileA = await seedProfile(a.id);
    await publishProfile(profileA);
  });

  const previewRole = async (user: TestUser) => {
    const { data, error } = await user.client.rpc(
      'email_preview_role' as never,
    );
    expect(error).toBeNull();
    return data as string | null;
  };

  it('is null for a user with no qualified post role match', async () => {
    expect(await previewRole(b)).toBeNull();
  });

  it('is the title of the newest qualified post role match', async () => {
    const older = await roleTitled('Staff Platform Engineer');
    await seedMatchOn(a.id, profileA, older, { outcome: 'qualified' });
    const newer = await roleTitled('Senior Full Stack Engineer');
    await seedMatchOn(a.id, profileA, newer, { outcome: 'qualified' });
    const rejected = await roleTitled('Junior Designer');
    await seedMatchOn(a.id, profileA, rejected, { outcome: 'rejected' });

    expect(await previewRole(a)).toBe('Senior Full Stack Engineer');
    expect(await previewRole(b)).toBeNull();
  });
});
