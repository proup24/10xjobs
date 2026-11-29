// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSupabase, type QueryCall, type Reply } from '@/test/fake-supabase';
import {
  blockAddress,
  connectGmail,
  disconnectGmail,
  saveProfileOrder,
  saveSendingSettings,
  unblockAddress,
} from './actions';

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);
vi.mock('next/navigation', () => ({ redirect }));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));

const engine = vi.hoisted(() => ({
  gmailStart: vi.fn(),
  gmailDisconnect: vi.fn(),
}));
vi.mock('@/lib/engine/server', () => ({ engineClient: async () => engine }));

let reply: (call: QueryCall) => Reply | undefined = () => undefined;
let claims: Record<string, unknown> | null = { sub: 'user-1' };
let db = fakeSupabase();
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => db.supabase,
}));

const P1 = '3f2b8c1e-6d4a-4b7e-9a1c-2e5f7d9b0a11';
const P2 = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const FOREIGN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SAVED = { status: 'saved' };

beforeEach(() => {
  vi.clearAllMocks();
  reply = () => undefined;
  claims = { sub: 'user-1' };
  db = fakeSupabase({ reply: (c) => reply(c), claims });
});

function signedOut() {
  db = fakeSupabase({ reply: (c) => reply(c), claims: null });
}

describe('saveSendingSettings', () => {
  it('a cap save writes the cap only, never the pause', async () => {
    expect(await saveSendingSettings({ dailyCap: 20 })).toEqual(SAVED);
    const [upsert] = db.queries('email_settings', 'upsert');
    expect(upsert.payload).toEqual({ userId: 'user-1', dailyCap: 20 });
    expect(upsert.payload).not.toHaveProperty('paused');
    expect(upsert.options).toEqual({ onConflict: 'userId' });
    expect(revalidatePath).toHaveBeenCalledWith('/preferences/sending');
  });

  it('a switch save writes the pause only, never the cap or the reason', async () => {
    expect(await saveSendingSettings({ paused: false })).toEqual(SAVED);
    const [upsert] = db.queries('email_settings', 'upsert');
    expect(upsert.payload).toEqual({ userId: 'user-1', paused: false });
  });

  it('nothing to save, or a non-boolean pause, fails without a write', async () => {
    expect(await saveSendingSettings({})).toEqual({ status: 'failed' });
    expect(
      await saveSendingSettings({ paused: 'yes' } as unknown as {
        paused: boolean;
      }),
    ).toEqual({ status: 'failed' });
    expect(db.calls).toHaveLength(0);
  });

  it.each([0, 101, 1.5, Number.NaN, '20'])(
    'refuses a cap of %s and writes nothing',
    async (dailyCap) => {
      // A client can send anything: the string case is a forged call.
      const input = { dailyCap } as { dailyCap: number };
      expect(await saveSendingSettings(input)).toEqual({
        status: 'invalid',
        errors: { dailyCap: 'Enter a whole number from 1 to 100.' },
      });
      expect(db.calls).toHaveLength(0);
    },
  );

  it('accepts the bounds 1 and 100', async () => {
    expect(await saveSendingSettings({ dailyCap: 1 })).toEqual(SAVED);
    expect(await saveSendingSettings({ dailyCap: 100 })).toEqual(SAVED);
  });

  it('fails without a session', async () => {
    signedOut();
    expect(await saveSendingSettings({ dailyCap: 20 })).toEqual({
      status: 'failed',
    });
    expect(db.queries('email_settings')).toHaveLength(0);
  });

  it('fails on a database error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reply = () => ({ data: null, error: { code: '42501' } });
    expect(await saveSendingSettings({ dailyCap: 20 })).toEqual({
      status: 'failed',
    });
  });
});

describe('saveProfileOrder', () => {
  it("keeps only the user's published profiles, in the order given", async () => {
    reply = (c) =>
      c.table === 'profiles'
        ? { data: [{ id: P1 }, { id: P2 }], error: null }
        : undefined;
    expect(await saveProfileOrder([P2, FOREIGN, P1, P2, 'nope'])).toEqual(
      SAVED,
    );
    const [read] = db.queries('profiles', 'select');
    expect(read.filters).toContainEqual(['eq', 'state', 'published']);
    const [upsert] = db.queries('email_settings', 'upsert');
    expect(upsert.payload).toEqual({
      userId: 'user-1',
      profileOrder: [P2, P1],
    });
  });

  it('fails without a session', async () => {
    signedOut();
    expect(await saveProfileOrder([P1])).toEqual({ status: 'failed' });
    expect(db.calls).toHaveLength(0);
  });
});

describe('blockAddress', () => {
  it('stores the normalized address', async () => {
    expect(await blockAddress(' Jobs+LinkedIn@Acme.COM ')).toEqual(SAVED);
    const [insert] = db.queries('blocked_addresses', 'insert');
    expect(insert.payload).toEqual({
      userId: 'user-1',
      address: 'jobs@acme.com',
    });
  });

  it.each(['no-at-sign', 'two@@x.io', '', '   '])(
    'refuses %j with the copy and writes nothing',
    async (input) => {
      expect(await blockAddress(input)).toEqual({
        status: 'invalid',
        errors: { _form: 'Enter an email address.' },
      });
      expect(db.calls).toHaveLength(0);
    },
  );

  it('a duplicate counts as blocked', async () => {
    reply = () => ({ data: null, error: { code: '23505' } });
    expect(await blockAddress('a@x.io')).toEqual(SAVED);
  });

  it("the database's refusal shows the same copy", async () => {
    reply = () => ({ data: null, error: { code: '23514' } });
    expect(await blockAddress('a@x.io')).toEqual({
      status: 'invalid',
      errors: { _form: 'Enter an email address.' },
    });
  });
});

describe('unblockAddress', () => {
  it('deletes by id under RLS', async () => {
    expect(await unblockAddress(P1)).toEqual(SAVED);
    const [del] = db.queries('blocked_addresses', 'delete');
    expect(del.filters).toEqual([['eq', 'id', P1]]);
  });

  it('a malformed id fails without a delete', async () => {
    expect(await unblockAddress('nope')).toEqual({ status: 'failed' });
    expect(db.calls).toHaveLength(0);
  });
});

describe('connectGmail', () => {
  it("redirects to Google's consent link", async () => {
    engine.gmailStart.mockResolvedValue({
      kind: 'ok',
      data: { url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' },
    });
    await expect(connectGmail()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith(
      'https://accounts.google.com/o/oauth2/v2/auth?x=1',
    );
  });

  it('an unavailable engine lands on the unavailable notice', async () => {
    engine.gmailStart.mockResolvedValue({ kind: 'unavailable' });
    await expect(connectGmail()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith(
      '/preferences/sending?gmail=unavailable',
    );
    engine.gmailStart.mockRejectedValue(new Error('down'));
    await expect(connectGmail()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenLastCalledWith(
      '/preferences/sending?gmail=unavailable',
    );
  });

  it('a refused session goes to sign in', async () => {
    engine.gmailStart.mockResolvedValue({ kind: 'unauthorized' });
    await expect(connectGmail()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/sign-in');
  });
});

describe('disconnectGmail', () => {
  it('saves and refreshes the page on ok', async () => {
    engine.gmailDisconnect.mockResolvedValue({
      kind: 'ok',
      data: {
        status: 'none',
        address: null,
        connectedAt: null,
        expiresAt: null,
      },
    });
    expect(await disconnectGmail()).toEqual(SAVED);
    expect(revalidatePath).toHaveBeenCalledWith('/preferences/sending');
  });

  it('fails when the engine does', async () => {
    engine.gmailDisconnect.mockResolvedValue({ kind: 'unavailable' });
    expect(await disconnectGmail()).toEqual({ status: 'failed' });
    engine.gmailDisconnect.mockRejectedValue(new Error('down'));
    expect(await disconnectGmail()).toEqual({ status: 'failed' });
  });
});
