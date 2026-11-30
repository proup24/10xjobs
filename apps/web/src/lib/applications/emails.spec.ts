import { describe, expect, it, vi } from 'vitest';
import { gmailThreadUrl, loadEmails } from './emails';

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

function client(data: unknown[], error: unknown = null) {
  const calls: string[][] = [];
  const q = {
    select: vi.fn(() => q),
    or: vi.fn((f: string) => {
      calls.push([f]);
      return q;
    }),
    order: vi.fn(() => Promise.resolve({ data, error })),
  };
  return { from: vi.fn(() => q), q, calls };
}

describe('gmailThreadUrl', () => {
  it('builds the thread link for the sending account', () => {
    expect(gmailThreadUrl('me+x@gmail.com', 't1')).toBe(
      'https://mail.google.com/mail/?authuser=me%2Bx%40gmail.com#all/t1',
    );
  });
});

describe('loadEmails', () => {
  it('maps sent and maybe-sent rows by job', async () => {
    const c = client([
      row(),
      row({
        jobId: 'j2',
        status: 'failed',
        maybeSent: true,
        sentAt: null,
        subject: null,
        body: null,
        gmailThreadId: null,
      }),
    ]);
    const m = await loadEmails(c as never, 'me@gmail.com');
    expect(c.from).toHaveBeenCalledWith('email_sends');
    expect(m.get('j1')).toEqual({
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
    expect(m.get('j2')?.maybeSent).toBe(true);
    expect(m.get('j2')?.threadId).toBeNull();
  });

  it('keeps the newest row per job', async () => {
    const c = client([row({ subject: 'new' }), row({ subject: 'old' })]);
    const m = await loadEmails(c as never, null);
    expect(m.get('j1')?.subject).toBe('new');
    expect(m.get('j1')?.fromAddress).toBeNull();
  });

  it('throws on a read error', async () => {
    const c = client([], { message: 'x', code: '42' });
    await expect(loadEmails(c as never, null)).rejects.toThrow();
  });
});
