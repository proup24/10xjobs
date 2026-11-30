import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

afterAll(async () => {
  await cleanupTestUsers();
});

// Postgres' insufficient_privilege.
const PRIVILEGE = '42501';

describe('email_settings column grants', () => {
  let a: TestUser;

  beforeAll(async () => {
    a = await createTestUser();
    const { error } = await a.client
      .from('email_settings')
      .insert({ userId: a.id });
    expect(error).toBeNull();
  });

  const settingsOf = async (userId: string) => {
    const { data, error } = await admin()
      .from('email_settings')
      .select('*')
      .eq('userId', userId)
      .single();
    if (error) throw new Error(error.message);
    return data as Record<string, unknown>;
  };

  it.each([
    ['resumedAt', '2026-01-01T00:00:00Z'],
    ['pausedAt', '2026-01-01T00:00:00Z'],
    ['pausedReason', 'burst'],
  ])('refuses a client write to %s', async (column, value) => {
    const { error } = await a.client
      .from('email_settings')
      .update({ [column]: value })
      .eq('userId', a.id);
    expect(error?.code).toBe(PRIVILEGE);
  });

  it('refuses a client insert that sets a bookkeeping column', async () => {
    const other = await createTestUser();
    const { error } = await other.client
      .from('email_settings')
      .insert({ userId: other.id, pausedReason: 'burst' });
    expect(error?.code).toBe(PRIVILEGE);
  });

  it('still lets the client set the cap, paused and the profile order, through an upsert too', async () => {
    const first = await a.client
      .from('email_settings')
      .update({ dailyCap: 20, profileOrder: [] })
      .eq('userId', a.id);
    expect(first.error).toBeNull();
    const up = await a.client
      .from('email_settings')
      .upsert({ userId: a.id, dailyCap: 30 }, { onConflict: 'userId' });
    expect(up.error).toBeNull();
    expect((await settingsOf(a.id))['dailyCap']).toBe(30);
  });

  // The web app saves settings with upsert(..., { onConflict: 'userId' }). PostgREST puts the
  // conflict key in the DO UPDATE SET list, so this needs the "userId" UPDATE grant. RLS pins
  // userId to auth.uid() and it is the primary key, so the grant lets a client change nothing.
  it("an upsert on the userId conflict key (the web app's shape) succeeds", async () => {
    const up = await a.client
      .from('email_settings')
      .upsert({ userId: a.id, dailyCap: 40 }, { onConflict: 'userId' });
    expect(up.error).toBeNull();
    expect((await settingsOf(a.id))['dailyCap']).toBe(40);
  });

  it('the pause trigger still stamps pausedAt and pausedReason, then resumedAt and clears the reason', async () => {
    const pause = await a.client
      .from('email_settings')
      .update({ paused: true })
      .eq('userId', a.id);
    expect(pause.error).toBeNull();
    let row = await settingsOf(a.id);
    expect(row['pausedReason']).toBe('user');
    expect(row['pausedAt']).not.toBeNull();

    const resume = await a.client
      .from('email_settings')
      .update({ paused: false })
      .eq('userId', a.id);
    expect(resume.error).toBeNull();
    row = await settingsOf(a.id);
    expect(row['pausedReason']).toBeNull();
    expect(row['resumedAt']).not.toBeNull();
  });
});

describe('email_runtime', () => {
  let a: TestUser;

  beforeAll(async () => {
    a = await createTestUser();
  });

  it('holds the single row, sending off', async () => {
    const rows = await withCatalog(async (c) => {
      const { rows } = await c.query(
        'select id, "sendingOn", "gatePromptHash", "gateSchemaVersion", "gateModel", "firstOnAt" from public.email_runtime',
      );
      return rows;
    });
    expect(rows).toEqual([
      {
        id: 1,
        sendingOn: false,
        gatePromptHash: null,
        gateSchemaVersion: null,
        gateModel: null,
        firstOnAt: null,
      },
    ]);
  });

  it('refuses a second row', async () => {
    const err = await withCatalog(async (c) =>
      c
        .query('insert into public.email_runtime (id) values (2)')
        .then(() => null)
        .catch((e: { code: string }) => e.code),
    );
    expect(err).toBe('23514');
  });

  it('email_sending_on reads the flag', async () => {
    const on = await withCatalog(async (c) => {
      const { rows } = await c.query<{ on: boolean }>(
        'select public.email_sending_on() as on',
      );
      return rows[0].on;
    });
    expect(on).toBe(false);
  });

  it('is invisible to a signed-in user, who cannot write it either', async () => {
    const read = await a.client.from('email_runtime').select('*');
    expect(read.error?.code).toBe(PRIVILEGE);
    expect(read.data ?? []).toHaveLength(0);
    const write = await a.client
      .from('email_runtime')
      .update({ sendingOn: true })
      .eq('id', 1);
    expect(write.error?.code).toBe(PRIVILEGE);
    const fn = await a.client.rpc('email_sending_on');
    expect(fn.error).not.toBeNull();
  });
});
