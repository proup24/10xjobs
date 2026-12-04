import { describe, expect, it, vi } from 'vitest';
import {
  gmailThreadUrl,
  isGmailThreadId,
  loadEmail,
  loadEmailMarks,
} from './emails';

const row = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  jobId: 'j1',
  source: 'auto',
  status: 'sent',
  toAddress: 'Jobs@Acme.com',
  sentAt: '2026-11-30T10:00:00Z',
  claimedAt: '2026-11-30T09:59:00Z',
  subject: 'Hello',
  body: 'Hi\nthere',
  attachmentFilename: 'cv.pdf',
  gmailThreadId: 't1',
  maybeSent: false,
  ...over,
});

/** A query builder that records each call and resolves when awaited (or at `limit`). */
function client(
  data: unknown[],
  error: unknown = null,
  questions: { data: unknown[]; error?: unknown } = { data: [] },
) {
  const calls: Array<[string, unknown[]]> = [];
  const qcalls: Array<[string, unknown[]]> = [];
  const build = (result: unknown, log: typeof calls) => {
    const q: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
        Promise.resolve(result).then(ok, ko),
    };
    for (const m of ['select', 'eq', 'in', 'or', 'order', 'limit'])
      q[m] = vi.fn((...args: unknown[]) => {
        log.push([m, args]);
        return q;
      });
    return q;
  };
  const q = build({ data, error }, calls);
  const qq = build(
    { data: questions.data, error: questions.error ?? null },
    qcalls,
  );
  return {
    from: vi.fn((t: string) => (t === 'email_questions' ? qq : q)),
    q,
    calls,
    qcalls,
  };
}

const selected = (c: ReturnType<typeof client>) =>
  String(c.calls.find(([m]) => m === 'select')?.[1][0]);

describe('gmailThreadUrl', () => {
  it('builds the thread link for the sending account', () => {
    expect(gmailThreadUrl('me+x@gmail.com', 't1')).toBe(
      'https://mail.google.com/mail/?authuser=me%2Bx%40gmail.com#all/t1',
    );
  });
});

describe('isGmailThreadId', () => {
  it('accepts only hex ids', () => {
    expect(isGmailThreadId('18c2f0a9B1')).toBe(true);
    expect(isGmailThreadId('')).toBe(false);
    expect(isGmailThreadId('t1/../x')).toBe(false);
    expect(isGmailThreadId('abc?x=1')).toBe(false);
    expect(isGmailThreadId(null)).toBe(false);
  });
});

describe('loadEmailMarks', () => {
  it('reads only jobId and maybeSent of the given jobs\' sent and maybe-sent rows, newest per job', async () => {
    const c = client([
      { jobId: 'j1', maybeSent: true },
      { jobId: 'j1', maybeSent: false },
      { jobId: 'j2', maybeSent: false },
    ]);
    const m = await loadEmailMarks(c as never, ['j1', 'j2']);
    expect(c.from).toHaveBeenCalledWith('email_sends');
    expect(selected(c)).toBe('jobId, maybeSent');
    expect(c.calls).toContainEqual([
      'or',
      ['status.eq.sent,and(status.eq.failed,maybeSent.eq.true)'],
    ]);
    expect(c.calls).toContainEqual(['in', ['jobId', ['j1', 'j2']]]);
    expect(c.calls).toContainEqual([
      'order',
      ['claimedAt', { ascending: false, nullsFirst: false }],
    ]);
    expect(Object.fromEntries(m)).toEqual({
      j1: { maybeSent: true },
      j2: { maybeSent: false },
    });
  });

  it('throws on a read error', async () => {
    const c = client([], { message: 'x', code: '42' });
    await expect(loadEmailMarks(c as never, ['j1'])).rejects.toThrow();
  });

  it('reads nothing for no jobs', async () => {
    const c = client([{ jobId: 'j1', maybeSent: false }]);
    expect((await loadEmailMarks(c as never, [])).size).toBe(0);
    expect(c.from).not.toHaveBeenCalled();
  });
});

describe('loadEmail', () => {
  it("reads the open job's newest sent or maybe-sent email in full", async () => {
    const c = client([row()]);
    const e = await loadEmail(c as never, 'j1', 'me@gmail.com');
    expect(c.calls).toContainEqual(['eq', ['jobId', 'j1']]);
    expect(c.calls).toContainEqual([
      'or',
      ['status.eq.sent,and(status.eq.failed,maybeSent.eq.true)'],
    ]);
    expect(c.calls).toContainEqual(['limit', [1]]);
    expect(selected(c)).toContain('body');
    expect(e).toEqual({
      jobId: 'j1',
      source: 'auto',
      toAddress: 'Jobs@Acme.com',
      sentAt: '2026-11-30T10:00:00Z',
      claimedAt: '2026-11-30T09:59:00Z',
      subject: 'Hello',
      body: 'Hi\nthere',
      attachmentFilename: 'cv.pdf',
      threadId: 't1',
      fromAddress: 'me@gmail.com',
      maybeSent: false,
      questions: [],
    });
  });

  it("reads the post's questions by the record's send id, oldest first", async () => {
    const c = client([row()], null, {
      data: [
        { quote: 'Include your salary', required: 'yes' },
        { quote: 'Tell us a joke', required: 'unsure' },
      ],
    });
    const e = await loadEmail(c as never, 'j1', null);
    expect(c.from).toHaveBeenCalledWith('email_questions');
    expect(c.qcalls).toContainEqual(['eq', ['emailSendId', 's1']]);
    expect(c.qcalls).toContainEqual([
      'order',
      ['createdAt', { ascending: true }],
    ]);
    expect(e?.questions).toEqual([
      { quote: 'Include your salary', required: 'yes' },
      { quote: 'Tell us a joke', required: 'unsure' },
    ]);
  });

  it("shows an unknown required value as 'unsure'", async () => {
    const c = client([row()], null, {
      data: [{ quote: 'Send a sample', required: 'maybe' }],
    });
    const e = await loadEmail(c as never, 'j1', null);
    expect(e?.questions).toEqual([
      { quote: 'Send a sample', required: 'unsure' },
    ]);
  });

  it('leaves the questions empty, and logs no text, when they cannot be read', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = client([row()], null, {
      data: [],
      error: { code: '42501', message: 'secret quote' },
    });
    const e = await loadEmail(c as never, 'j1', null);
    expect(e?.questions).toEqual([]);
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret quote');
    spy.mockRestore();
  });

  it('is null for a job without one', async () => {
    expect(await loadEmail(client([]) as never, 'j1', null)).toBeNull();
  });

  it('keeps a maybe-sent row as maybe sent', async () => {
    const c = client([
      row({
        status: 'failed',
        maybeSent: true,
        sentAt: null,
        gmailThreadId: null,
      }),
    ]);
    const e = await loadEmail(c as never, 'j1', null);
    expect(e?.maybeSent).toBe(true);
    expect(e?.threadId).toBeNull();
    expect(e?.fromAddress).toBeNull();
  });

  it('throws on a read error', async () => {
    const c = client([], { message: 'x', code: '42' });
    await expect(loadEmail(c as never, 'j1', null)).rejects.toThrow();
  });
});
