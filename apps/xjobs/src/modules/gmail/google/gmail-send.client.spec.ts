import { GmailSendClient } from './gmail-send.client';

const res = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

describe('GmailSendClient', () => {
  it('posts the base64url message and maps 200 to the ids', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(res(200, { id: 'm1', threadId: 't1' }));
    const raw = 'From: a\r\n\r\n??>>é';
    await expect(
      new GmailSendClient(fetchFn).send('tok', raw),
    ).resolves.toEqual({
      ok: true,
      messageId: 'm1',
      threadId: 't1',
    });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    );
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe('Bearer tok');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const { raw: sent } = JSON.parse(init.body);
    expect(sent).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(sent, 'base64url').toString('utf8')).toBe(raw);
  });

  it.each([
    [401, 'invalid_grant'],
    [429, 'transient'],
    [500, 'transient'],
    [503, 'transient'],
    [400, 'permanent'],
    [403, 'permanent'],
    [404, 'permanent'],
  ])('maps HTTP %i to %s', async (status, kind) => {
    const client = new GmailSendClient(vi.fn().mockResolvedValue(res(status)));
    await expect(client.send('t', 'r')).resolves.toEqual({
      ok: false,
      kind,
      status,
    });
  });

  const reject = (err: Error) =>
    new GmailSendClient(vi.fn().mockRejectedValue(err)).send('t', 'r');
  const withCause = (code: string) => {
    const e = new TypeError('fetch failed');
    (e as Error & { cause?: unknown }).cause = { code };
    return e;
  };

  it.each([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT',
  ])('maps the connect-phase error %s to transient', async (code) => {
    await expect(reject(withCause(code))).resolves.toEqual({
      ok: false,
      kind: 'transient',
      status: null,
    });
  });

  it.each([
    ['ECONNRESET', withCause('ECONNRESET')],
    ['a socket error', withCause('UND_ERR_SOCKET')],
    ['an unknown error', new Error('boom')],
    ['a timeout', new DOMException('timed out', 'TimeoutError')],
    ['an abort', new DOMException('aborted', 'AbortError')],
  ])('maps %s to uncertain', async (_name, err) => {
    await expect(reject(err)).resolves.toEqual({
      ok: false,
      kind: 'uncertain',
      status: null,
    });
  });

  it('maps a 200 without an id to uncertain', async () => {
    const client = new GmailSendClient(vi.fn().mockResolvedValue(res(200, {})));
    await expect(client.send('t', 'r')).resolves.toEqual({
      ok: false,
      kind: 'uncertain',
      status: 200,
    });
  });
});
