import { describe, expect, it, vi } from 'vitest';
import {
  gmailThreadUrl,
  isGmailThreadId,
  loadEmail,
  loadEmailMarks,
} from './emails';

const row = (over: Record<string, unknown> = {}) => ({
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
function client(data: unknown[], error: unknown = null) {
  const calls: Array<[string, unknown[]]> = [];
  const result = { data, error };
  const q: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
      Promise.resolve(result).then(ok, ko),
  };
  for (const m of ['select', 'eq', 'or', 'order', 'limit'])
    q[m] = vi.fn((...args: unknown[]) => {
      calls.push([m, args]);
      return q;
    });
  return { from: vi.fn(() => q), q, calls };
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
  it('reads only jobId and maybeSent of sent and maybe-sent rows, newest per job', async () => {
    const c = client([
      { jobId: 'j1', maybeSent: true },
      { jobId: 'j1', maybeSent: false },
      { jobId: 'j2', maybeSent: false },
    ]);
    const m = await loadEmailMarks(c as never);
    expect(c.from).toHaveBeenCalledWith('email_sends');
    expect(selected(c)).toBe('jobId, maybeSent');
    expect(c.calls).toContainEqual([
      'or',
      ['status.eq.sent,and(status.eq.failed,maybeSent.eq.true)'],
    ]);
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
    await expect(loadEmailMarks(c as never)).rejects.toThrow();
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
    });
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
