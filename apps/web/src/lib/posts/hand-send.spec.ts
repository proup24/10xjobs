import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import {
  cancelHandSend,
  handBlocked,
  handEmailText,
  handMissing,
  handReasonText,
  handSend,
  loadHandEmail,
  loadHandOptions,
  warningText,
  WARNING_CODES,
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
  it('words no_mail_server', () => {
    expect(handReasonText('no_mail_server')).toBe(
      "The address's domain has no mail server",
    );
  });

  it('words a refusal plainly, never the Waiting phrasing', () => {
    expect(handReasonText('address_today')).toBe(
      'Address already emailed today',
    );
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
    expect(handReasonText('role_emailed')).toBe(
      'This role already has an email, sent, on its way or held',
    );
    expect(handReasonText('covered')).toBe(
      'Another email about this ad was sent or is on its way',
    );
    // Hand rows skipped before held copies carry the old codes: the covered words.
    expect(handReasonText('post_emailed')).toBe(
      'Another email about this ad was sent or is on its way',
    );
    expect(handReasonText('post_held')).toBe(
      'Another email about this ad was sent or is on its way',
    );
  });

  it('words a decided job as the user did it', () => {
    expect(handReasonText('group_decided')).toBe(
      'You already decided on this job',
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

  it('a skipped no_mail_server row words the missing mail server', () => {
    expect(handEmailText(row('skipped', false, 'no_mail_server'))).toBe(
      "Not sent: The address's domain has no mail server",
    );
  });

  it('an undone rescue says so, not "Rescue this post first"', () => {
    expect(handEmailText(row('skipped', false, 'not_rescued'))).toBe(
      'Not sent: the rescue was undone',
    );
  });

  it('a hand row skipped under the old post_emailed or post_held codes reads as covered', () => {
    for (const code of ['post_emailed', 'post_held'])
      expect(handEmailText(row('skipped', false, code))).toBe(
        'Not sent: Another email about this ad was sent or is on its way',
      );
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
      { id: P1, label: 'Backend', hasResume: true, resumeFilename: 'ada.pdf' },
      { id: P2, label: 'Platform', hasResume: false, resumeFilename: null },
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
      resumeFilename: 'ada.pdf',
      template: { subject: 'User {role}', body: 'U {name}' },
    });
    expect(got?.profiles[1].template).toEqual({
      subject: 'Own {role}',
      body: 'O {linkedin}',
    });
  });

  it('reads only the English templates and passes the role job company on', async () => {
    const { supabase, from } = client(
      {},
      {
        email_hand_options: {
          data: { ...options, company: 'Acme' },
          error: null,
        },
      },
    );
    const got = await loadHandOptions(supabase, JOB);
    expect(got?.company).toBe('Acme');
    const idx = from.mock.calls.findIndex((c) => c[0] === 'email_templates');
    const b = from.mock.results[idx].value as { eq: ReturnType<typeof vi.fn> };
    expect(b.eq).toHaveBeenCalledWith('language', 'en');
  });

  it('a missing company is null', async () => {
    const { supabase } = client(
      {},
      { email_hand_options: { data: options, error: null } },
    );
    expect((await loadHandOptions(supabase, JOB))?.company).toBeNull();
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
      p_confirm: [],
    });
  });

  it('passes the confirmed warnings as p_confirm', async () => {
    const { supabase, rpc } = client(
      {},
      {
        email_hand_send: {
          data: { ok: true, id: SEND, dueAt: 'x' },
          error: null,
        },
      },
    );
    await handSend(supabase, { ...input, confirm: ['covered', 'same_role'] });
    expect(rpc).toHaveBeenCalledWith(
      'email_hand_send',
      expect.objectContaining({ p_confirm: ['covered', 'same_role'] }),
    );
    expect(
      await handSend(supabase, { ...input, confirm: ['post_held'] }),
    ).toEqual({ ok: false, reason: 'invalid' });
  });

  it('parses a warning row and drops an unknown code', async () => {
    const covering = {
      id: 'e1',
      jobId: 'j1',
      postJobId: 'p1',
      kind: 'copy',
      status: 'sent',
      at: '2026-11-09T10:00:00Z',
      title: null,
      address: 'jobs@acme.test',
      authorName: null,
    };
    const { supabase } = client(
      {},
      {
        email_hand_send: {
          data: {
            ok: false,
            reason: 'covered',
            warning: true,
            warnings: [
              { code: 'covered', covering },
              { code: 'brand_new' },
              { code: 'same_role', at: '2026-11-08T10:00:00Z' },
              { code: 'address_today', at: '2026-11-09T01:00:00Z' },
              { code: 'address_week' },
            ],
          },
          error: null,
        },
      },
    );
    expect(await handSend(supabase, input)).toEqual({
      ok: false,
      reason: 'covered',
      warnings: [
        { code: 'covered', covering },
        { code: 'same_role', at: '2026-11-08T10:00:00Z' },
        { code: 'address_today', at: '2026-11-09T01:00:00Z' },
        { code: 'address_week' },
      ],
    });
  });

  it('refuses without the database when the domain has no mail server', async () => {
    const { supabase, rpc } = client({}, {});
    const check = vi.fn().mockResolvedValue('no');
    expect(await handSend(supabase, input, check)).toEqual({
      ok: false,
      reason: 'no_mail_server',
    });
    expect(check).toHaveBeenCalledWith('jobs@acme.test');
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown', () => Promise.resolve('unknown' as const)],
    ['a throw', () => Promise.reject(new Error('dns'))],
  ])('still sends when the check answers %s', async (_n, check) => {
    const { supabase, rpc } = client(
      {},
      {
        email_hand_send: {
          data: { ok: true, id: SEND, dueAt: 'x' },
          error: null,
        },
      },
    );
    expect(await handSend(supabase, input, check)).toEqual({
      ok: true,
      id: SEND,
      dueAt: 'x',
    });
    expect(rpc).toHaveBeenCalledTimes(1);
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
  it('cancelled when the database cancels, too_late when it was not pending', async () => {
    const yes = client({}, { email_hand_cancel: { data: true, error: null } });
    expect(await cancelHandSend(yes.supabase, SEND)).toBe('cancelled');
    expect(yes.rpc).toHaveBeenCalledWith('email_hand_cancel', { p_id: SEND });
    const no = client({}, { email_hand_cancel: { data: false, error: null } });
    expect(await cancelHandSend(no.supabase, SEND)).toBe('too_late');
  });

  it('failed on an error or a bad id (not "too late": it may still be pending)', async () => {
    const err = client(
      {},
      { email_hand_cancel: { data: null, error: { message: 'x' } } },
    );
    expect(await cancelHandSend(err.supabase, SEND)).toBe('failed');
    expect(await cancelHandSend(err.supabase, 'nope')).toBe('failed');
  });
});

describe('loadHandEmail', () => {
  it('reads the newest hand row of the job', async () => {
    const { supabase, from } = client({
      email_sends: {
        data: [{ id: SEND, status: 'pending', maybeSent: false, reason: null }],
        error: null,
      },
    });
    expect(await loadHandEmail(supabase, 'u1', JOB)).toEqual({
      id: SEND,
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

describe('handBlocked', () => {
  const on = { sendingOn: true, paused: false, pausedReason: null };
  it('null while sending can go', () => {
    expect(handBlocked(on)).toBeNull();
  });
  it('words the kill switch and a pause', () => {
    expect(handBlocked({ ...on, sendingOn: false })).toBe(
      'Sending is off for everyone',
    );
    expect(handBlocked({ ...on, paused: true, pausedReason: 'user' })).toBe(
      'Sending paused',
    );
  });
  it('a burst reason reads as paused', () => {
    expect(handBlocked({ ...on, paused: true, pausedReason: 'burst' })).toBe(
      handReasonText('paused'),
    );
  });
  it('the kill switch comes first', () => {
    expect(
      handBlocked({ sendingOn: false, paused: true, pausedReason: 'burst' }),
    ).toBe('Sending is off for everyone');
  });
});

describe('handMissing', () => {
  const tpl = (body: string) => ({ subject: 'Re {role}', body });
  const values = { name: 'Ada', linkedin: 'https://li/ada' };
  it('null when the template has what it uses', () => {
    expect(
      handMissing(tpl('{name} {linkedin}'), values, [], 'Acme'),
    ).toBeNull();
    // {name} inside an optional part holds nothing.
    expect(
      handMissing(tpl('Hi[[ {name}]]'), { ...values, name: null }, [], 'Acme'),
    ).toBeNull();
  });
  it('a used placeholder with no value blocks, name first', () => {
    expect(
      handMissing(
        tpl('{name} {linkedin}'),
        { name: null, linkedin: null },
        [],
        'Acme',
      ),
    ).toBe('Add your name');
    expect(
      handMissing(tpl('{linkedin}'), { ...values, linkedin: null }, [], 'Acme'),
    ).toBe('Add your LinkedIn link');
  });
  it('an unused placeholder never blocks', () => {
    expect(
      handMissing(
        tpl('Hello'),
        { name: null, linkedin: null },
        ['name', 'linkedin'],
        'Acme',
      ),
    ).toBeNull();
  });
  it("the engine's missing list counts as no value", () => {
    expect(handMissing(tpl('{name}'), values, ['name'], 'Acme')).toBe(
      'Add your name',
    );
  });
  it('a bare {company} with no company blocks and says to wrap it in [[ ]]', () => {
    expect(handMissing(tpl('At {company}'), values, [], null)).toBe(
      'This post names no company. Wrap {company} in [[ ]] in your template',
    );
    expect(handMissing(tpl('At {company}'), values, [], 'Acme')).toBeNull();
    expect(handMissing(tpl('[[At {company}]]'), values, [], null)).toBeNull();
  });
});

describe('not_qualified words', () => {
  it('words a refusal and a skipped hand row', () => {
    expect(handReasonText('not_qualified')).toBe(
      'This role is no longer a match',
    );
    expect(
      handEmailText({
        id: 'x',
        status: 'skipped',
        maybeSent: false,
        reason: 'not_qualified',
      }),
    ).toBe('Not sent: it is no longer a match');
  });
});

describe('held copies words', () => {
  it('words a skipped hand row covered', () => {
    expect(
      handEmailText({
        id: 'x',
        status: 'skipped',
        maybeSent: false,
        reason: 'covered',
      }),
    ).toBe('Not sent: Another email about this ad was sent or is on its way');
  });

  it('lists the warning codes', () => {
    expect([...WARNING_CODES]).toEqual([
      'covered',
      'same_role',
      'address_today',
      'address_week',
    ]);
  });

  it('words each warning', () => {
    const c = {
      id: 'e1',
      jobId: 'j1',
      postJobId: 'p1',
      kind: 'copy' as const,
      status: 'sent' as const,
      at: '2026-11-09T10:00:00Z',
      title: 'Backend Engineer',
      address: 'jobs@acme.test',
      authorName: null,
    };
    expect(warningText({ code: 'covered', covering: c })).toBe(
      'You emailed jobs@acme.test about Backend Engineer on Nov 9. Send another email anyway?',
    );
    expect(
      warningText({ code: 'covered', covering: { ...c, status: 'queued' } }),
    ).toBe(
      'An email to jobs@acme.test about Backend Engineer is on its way. Send another email anyway?',
    );
    expect(
      warningText({ code: 'covered', covering: { ...c, status: 'held' } }),
    ).toBe(
      'An email to jobs@acme.test about Backend Engineer is held for you to review. Send another email anyway?',
    );
    expect(warningText({ code: 'same_role', at: '2026-11-08T10:00:00Z' })).toBe(
      'You emailed this address about the same role on Nov 8.',
    );
    // No covering email to name: still a question, never the refusal words.
    expect(warningText({ code: 'covered' })).toBe(
      'Another email about this ad was sent or is on its way. Send another email anyway?',
    );
    expect(warningText({ code: 'address_today' })).toBe(
      'You already emailed this address today.',
    );
    expect(warningText({ code: 'address_week' })).toBe(
      'You emailed this address 5 times this week.',
    );
  });
});
