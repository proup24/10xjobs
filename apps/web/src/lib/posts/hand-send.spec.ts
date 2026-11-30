import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import {
  cancelHandSend,
  handEmailText,
  handReasonText,
  handSend,
  loadHandEmail,
  loadHandOptions,
} from './hand-send';

const JOB = '22222222-2222-4222-8222-222222222222';
const P1 = '33333333-3333-4333-8333-333333333333';
const P2 = '44444444-4444-4444-8444-444444444444';
const SEND = '55555555-5555-4555-8555-555555555555';

/** A query builder whose every step returns itself and which resolves to `result`. */
function builder(result: unknown) {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'limit', 'in'])
    b[m] = vi.fn(() => b);
  b.maybeSingle = vi.fn(async () => result);
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
    Promise.resolve(result).then(ok, bad);
  return b;
}

function client(
  tables: Record<string, unknown>,
  rpc: Record<string, unknown> = {},
) {
  const from = vi.fn((t: string) =>
    builder(tables[t] ?? { data: [], error: null }),
  );
  const rpcFn = vi.fn(
    async (name: string) => rpc[name] ?? { data: null, error: null },
  );
  return { supabase: { from, rpc: rpcFn } as never, from, rpc: rpcFn };
}

describe('handReasonText', () => {
  it('words a refusal plainly, never the Waiting phrasing', () => {
    expect(handReasonText('address_today')).toBe(
      'Address already emailed today',
    );
    expect(handReasonText('burst')).toBe('Sending paused itself');
  });

  it('words the hand-send codes', () => {
    expect(handReasonText('not_in_post')).toBe(
      "That address isn't in the post",
    );
    expect(handReasonText('not_rescued')).toBe('Rescue this post first');
    expect(handReasonText('bad_profile')).toBe('Pick a published profile');
    expect(handReasonText('bad_title')).toBe(
      'Add a role title (up to 200 characters)',
    );
    expect(handReasonText('post_emailed')).toBe(
      'An email for this post was already sent or is on its way',
    );
  });

  it('words a missing resume with the profile when known', () => {
    expect(handReasonText('no_resume', { profileLabel: 'Backend' })).toBe(
      'Backend has no resume',
    );
  });

  it('never shows a raw or unknown code', () => {
    expect(handReasonText('zzz_new_code')).toBe("Couldn't email this post");
    expect(handReasonText('rescued')).toBe("Couldn't email this post");
    expect(handReasonText('')).toBe("Couldn't email this post");
  });
});

describe('handEmailText', () => {
  const row = (
    status: string,
    maybeSent = false,
    reason: string | null = null,
  ) => ({ status, maybeSent, reason }) as never;
  it('words each status', () => {
    expect(handEmailText(row('pending'))).toBe('Emailing soon');
    expect(handEmailText(row('sending'))).toBe('Emailing soon');
    expect(handEmailText(row('sent'))).toBe('Emailed by hand');
    expect(handEmailText(row('skipped', false, 'address_today'))).toBe(
      'Not sent: Address already emailed today',
    );
    expect(handEmailText(row('failed', false, 'no_gmail'))).toBe(
      'Not sent: Gmail disconnected',
    );
    expect(handEmailText(row('failed', true))).toBe(
      'May have been sent, check Gmail',
    );
    expect(handEmailText(row('cancelled'))).toBeNull();
  });

  it('a skipped row with no reason words a generic refusal', () => {
    expect(handEmailText(row('skipped'))).toBe(
      "Not sent: Couldn't email this post",
    );
  });
});

describe('loadHandOptions', () => {
  const options = {
    addresses: ['jobs@acme.test'],
    title: 'Backend Engineer',
    profiles: [
      { id: P1, label: 'Backend', hasResume: true },
      { id: P2, label: 'Platform', hasResume: false },
    ],
  };

  it('adds each profile its template (override, user, default) and the user values', async () => {
    const { supabase, rpc } = client(
      {
        email_templates: {
          data: [
            { profileId: null, subject: 'User {role}', body: 'U {name}' },
            { profileId: P2, subject: 'Own {role}', body: 'O {linkedin}' },
          ],
          error: null,
        },
        users: { data: { name: ' Ada ' }, error: null },
        contacts: {
          data: [
            { value: 'https://li/second', isPrimary: false },
            { value: 'https://li/main', isPrimary: true },
          ],
          error: null,
        },
      },
      { email_hand_options: { data: options, error: null } },
    );
    const got = await loadHandOptions(supabase, JOB);
    expect(rpc).toHaveBeenCalledWith('email_hand_options', { p_job: JOB });
    expect(got?.addresses).toEqual(['jobs@acme.test']);
    expect(got?.title).toBe('Backend Engineer');
    expect(got?.values).toEqual({ name: 'Ada', linkedin: 'https://li/main' });
    expect(got?.profiles[0]).toMatchObject({
      id: P1,
      hasResume: true,
      template: { subject: 'User {role}', body: 'U {name}' },
    });
    expect(got?.profiles[1].template).toEqual({
      subject: 'Own {role}',
      body: 'O {linkedin}',
    });
  });

  it('falls back to the default template', async () => {
    const { supabase } = client(
      {},
      { email_hand_options: { data: options, error: null } },
    );
    const got = await loadHandOptions(supabase, JOB);
    expect(got?.profiles[0].template).toEqual(DEFAULT_TEMPLATE);
    expect(got?.values).toEqual({ name: null, linkedin: null });
  });

  it('is null when the database raises or answers something else', async () => {
    const raised = client(
      {},
      { email_hand_options: { data: null, error: { message: 'not rescued' } } },
    );
    expect(await loadHandOptions(raised.supabase, JOB)).toBeNull();
    const odd = client({}, { email_hand_options: { data: 5, error: null } });
    expect(await loadHandOptions(odd.supabase, JOB)).toBeNull();
    const bad = client({}, {});
    expect(await loadHandOptions(bad.supabase, 'nope')).toBeNull();
  });
});

describe('handSend', () => {
  const input = {
    jobId: JOB,
    address: 'jobs@acme.test',
    title: ' Dev ',
    profileId: P1,
  };

  it('calls email_hand_send and returns the queued row', async () => {
    const { supabase, rpc } = client(
      {},
      {
        email_hand_send: {
          data: { ok: true, id: SEND, dueAt: '2026-11-30T10:00:30Z' },
          error: null,
        },
      },
    );
    expect(await handSend(supabase, input)).toEqual({
      ok: true,
      id: SEND,
      dueAt: '2026-11-30T10:00:30Z',
    });
    expect(rpc).toHaveBeenCalledWith('email_hand_send', {
      p_job: JOB,
      p_address: 'jobs@acme.test',
      p_title: ' Dev ',
      p_profile: P1,
    });
  });

  it('passes a refusal code through', async () => {
    const { supabase } = client(
      {},
      {
        email_hand_send: {
          data: { ok: false, reason: 'address_today' },
          error: null,
        },
      },
    );
    expect(await handSend(supabase, input)).toEqual({
      ok: false,
      reason: 'address_today',
    });
  });

  it('refuses bad input without calling the database', async () => {
    const { supabase, rpc } = client({});
    expect(await handSend(supabase, { ...input, jobId: 'x' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('answers failed on a database error or an odd answer', async () => {
    const err = client(
      {},
      {
        email_hand_send: { data: null, error: { code: '57014', message: 'x' } },
      },
    );
    expect(await handSend(err.supabase, input)).toEqual({
      ok: false,
      reason: 'failed',
    });
    const odd = client(
      {},
      { email_hand_send: { data: { ok: true }, error: null } },
    );
    expect(await handSend(odd.supabase, input)).toEqual({
      ok: false,
      reason: 'failed',
    });
  });
});

describe('cancelHandSend', () => {
  it('returns what the database says', async () => {
    const yes = client({}, { email_hand_cancel: { data: true, error: null } });
    expect(await cancelHandSend(yes.supabase, SEND)).toBe(true);
    expect(yes.rpc).toHaveBeenCalledWith('email_hand_cancel', { p_id: SEND });
    const no = client({}, { email_hand_cancel: { data: false, error: null } });
    expect(await cancelHandSend(no.supabase, SEND)).toBe(false);
  });

  it('is false on an error or a bad id', async () => {
    const err = client(
      {},
      { email_hand_cancel: { data: null, error: { message: 'x' } } },
    );
    expect(await cancelHandSend(err.supabase, SEND)).toBe(false);
    expect(await cancelHandSend(err.supabase, 'nope')).toBe(false);
  });
});

describe('loadHandEmail', () => {
  it('reads the newest hand row of the job', async () => {
    const { supabase, from } = client({
      email_sends: {
        data: [{ status: 'pending', maybeSent: false, reason: null }],
        error: null,
      },
    });
    expect(await loadHandEmail(supabase, 'u1', JOB)).toEqual({
      status: 'pending',
      maybeSent: false,
      reason: null,
    });
    expect(from).toHaveBeenCalledWith('email_sends');
  });

  it('is null with no row or a failed read', async () => {
    const none = client({ email_sends: { data: [], error: null } });
    expect(await loadHandEmail(none.supabase, 'u1', JOB)).toBeNull();
    const err = client({ email_sends: { data: null, error: { code: 'x' } } });
    expect(await loadHandEmail(err.supabase, 'u1', JOB)).toBeNull();
  });
});
