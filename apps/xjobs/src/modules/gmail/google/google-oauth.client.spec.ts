import type { GmailConfig } from 'src/config/environment.validation';
import { GoogleOAuthClient, GoogleOAuthError } from './google-oauth.client';

const config: GmailConfig = {
  clientId: 'client-id.apps.googleusercontent.com',
  clientSecret: 'super-secret-value',
  tokenKey: Buffer.alloc(32, 1),
  redirectUrl: 'https://app.example.com/gmail/callback',
  testingMode: false,
};

function idToken(payload: object): string {
  const b64 = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('GoogleOAuthClient', () => {
  it('builds the authorization URL with every parameter', () => {
    const client = new GoogleOAuthClient(config, vi.fn());
    const url = new URL(client.authUrl({ state: 'st', codeChallenge: 'chal' }));
    expect(url.origin + url.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    const p = url.searchParams;
    expect(p.get('client_id')).toBe(config.clientId);
    expect(p.get('redirect_uri')).toBe(config.redirectUrl);
    expect(p.get('response_type')).toBe('code');
    expect(p.get('scope')).toBe(
      'https://www.googleapis.com/auth/gmail.send openid email',
    );
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('prompt')).toBe('consent');
    expect(p.get('include_granted_scopes')).toBe('false');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toBe('chal');
    expect(p.get('state')).toBe('st');
  });

  it('exchanges a code and maps the response', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      json(200, {
        access_token: 'at',
        refresh_token: 'rt-1',
        scope: 'openid https://www.googleapis.com/auth/gmail.send email',
        id_token: idToken({ email: 'Me@Gmail.com' }),
      }),
    );
    const client = new GoogleOAuthClient(config, fetchFn);
    await expect(client.exchange('the-code', 'ver')).resolves.toEqual({
      refreshToken: 'rt-1',
      scopes: ['openid', 'https://www.googleapis.com/auth/gmail.send', 'email'],
      email: 'Me@Gmail.com',
    });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(init.method).toBe('POST');
    const body = new URLSearchParams(init.body as string);
    expect(body.get('code')).toBe('the-code');
    expect(body.get('code_verifier')).toBe('ver');
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('client_id')).toBe(config.clientId);
    expect(body.get('client_secret')).toBe(config.clientSecret);
    expect(body.get('redirect_uri')).toBe(config.redirectUrl);
  });

  it('gives a null refresh token and email when Google sends none', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(json(200, { access_token: 'at', scope: '' }));
    const client = new GoogleOAuthClient(config, fetchFn);
    await expect(client.exchange('c', 'v')).resolves.toEqual({
      refreshToken: null,
      scopes: [],
      email: null,
    });
  });

  it('gives a null email for a malformed id_token', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        json(200, { refresh_token: 'rt', scope: 'email', id_token: 'junk' }),
      );
    const client = new GoogleOAuthClient(config, fetchFn);
    expect((await client.exchange('c', 'v')).email).toBeNull();
  });

  it('throws GoogleOAuthError on a 400 without leaking the code or secrets', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(json(400, { error: 'invalid_grant' }));
    const client = new GoogleOAuthClient(config, fetchFn);
    const err = await client.exchange('the-code', 'ver').catch((e) => e);
    expect(err).toBeInstanceOf(GoogleOAuthError);
    expect(err.message).toContain('400');
    expect(err.message).toContain('invalid_grant');
    expect(err.message).not.toContain('the-code');
    expect(err.message).not.toContain(config.clientSecret);
  });

  it('throws GoogleOAuthError when the error body is not JSON', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('<html>bad</html>', { status: 502 }));
    const client = new GoogleOAuthClient(config, fetchFn);
    const err = await client.exchange('c', 'v').catch((e) => e);
    expect(err).toBeInstanceOf(GoogleOAuthError);
    expect(err.message).toContain('502');
  });

  it('revokes a token', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(200, {}));
    const client = new GoogleOAuthClient(config, fetchFn);
    await client.revoke('rt-1');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/revoke');
    expect(init.method).toBe('POST');
    expect(new URLSearchParams(init.body as string).get('token')).toBe('rt-1');
  });

  it('treats a 400 on revoke as already revoked', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(json(400, { error: 'invalid_token' }));
    const client = new GoogleOAuthClient(config, fetchFn);
    await expect(client.revoke('rt')).resolves.toBeUndefined();
  });

  it('throws on a revoke server error without the token', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(500, {}));
    const client = new GoogleOAuthClient(config, fetchFn);
    const err = await client.revoke('rt-secret').catch((e) => e);
    expect(err).toBeInstanceOf(GoogleOAuthError);
    expect(err.message).not.toContain('rt-secret');
  });

  describe('refreshAccessToken', () => {
    it('refreshes and computes the expiry', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValue(
          json(200, { access_token: 'at-1', expires_in: 3599 }),
        );
      const before = Date.now();
      const r = await new GoogleOAuthClient(config, fetchFn).refreshAccessToken(
        'rt',
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.accessToken).toBe('at-1');
      expect(r.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 3599_000);
      const [url, init] = fetchFn.mock.calls[0];
      expect(url).toBe('https://oauth2.googleapis.com/token');
      const body = new URLSearchParams(init.body);
      expect(body.get('grant_type')).toBe('refresh_token');
      expect(body.get('refresh_token')).toBe('rt');
      expect(body.get('client_id')).toBe(config.clientId);
    });

    it.each([
      [400, { error: 'invalid_grant' }, 'invalid_grant'],
      [400, { error: 'invalid_client' }, 'refused'],
      [401, { error: 'invalid_client' }, 'refused'],
      [429, {}, 'transient'],
      [503, {}, 'transient'],
    ])('maps HTTP %i %j to %s', async (status, body, kind) => {
      const client = new GoogleOAuthClient(
        config,
        vi.fn().mockResolvedValue(json(status, body)),
      );
      await expect(client.refreshAccessToken('rt')).resolves.toEqual({
        ok: false,
        kind,
        status,
      });
    });

    it('maps a network error to transient with no status', async () => {
      const client = new GoogleOAuthClient(
        config,
        vi.fn().mockRejectedValue(new Error('down')),
      );
      await expect(client.refreshAccessToken('rt')).resolves.toEqual({
        ok: false,
        kind: 'transient',
        status: null,
      });
    });
  });
});
