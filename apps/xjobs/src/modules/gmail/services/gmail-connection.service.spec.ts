import { createHash, randomBytes } from 'node:crypto';
import { HttpException, Logger } from '@nestjs/common';
import type { GmailConfig } from 'src/config/environment.validation';
import { decryptToken } from '../crypto/token-cipher';
import { openState, sealState, STATE_TTL_MS } from '../crypto/oauth-state';
import {
  type ExchangeResult,
  GoogleOAuthClient,
  GoogleOAuthError,
} from '../google/google-oauth.client';
import { MemoryGmailConnectionsRepository } from '../repositories/testing/memory-gmail-connections.repository';
import { GmailConnectionService } from './gmail-connection.service';
import type { GmailAccessTokens } from './gmail-access-tokens.service';

const SEND = 'https://www.googleapis.com/auth/gmail.send';
const REFRESH = '1//refresh-token-very-secret';
const CODE = '4/auth-code-very-secret';
const USER = '00000000-0000-7000-8000-0000000000a1';
const OTHER = '00000000-0000-7000-8000-0000000000b2';
const T0 = new Date('2026-11-29T10:00:00.000Z');

function config(over: Partial<GmailConfig> = {}): GmailConfig {
  return {
    clientId: 'client-id',
    clientSecret: 'client-secret',
    tokenKey: randomBytes(32),
    redirectUrl: 'https://app.example.com/api/gmail/callback',
    testingMode: true,
    ...over,
  };
}

class FakeGoogle extends GoogleOAuthClient {
  result: ExchangeResult | Error = {
    refreshToken: REFRESH,
    scopes: [SEND, 'openid', 'email'],
    email: ' Me@Gmail.com ',
  };
  exchanged: Array<{ code: string; verifier: string }> = [];
  revoked: string[] = [];
  revokeError: Error | null = null;

  override async exchange(
    code: string,
    verifier: string,
  ): Promise<ExchangeResult> {
    this.exchanged.push({ code, verifier });
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }

  override async revoke(refreshToken: string): Promise<void> {
    this.revoked.push(refreshToken);
    if (this.revokeError) throw this.revokeError;
  }
}

/** Every line any Nest Logger wrote during the test file. */
const logged: string[] = [];
for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const)
  vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
    logged.push(JSON.stringify(args.map((a) => String(a))));
  });
const statesSeen: string[] = [];

function setup(over: Partial<GmailConfig> = {}) {
  const cfg = config(over);
  const repo = new MemoryGmailConnectionsRepository();
  const google = new FakeGoogle(cfg);
  let now = T0;
  const clock = {
    set: (d: Date) => {
      now = d;
    },
  };
  const forgotten: string[] = [];
  const tokens = { forget: (u: string) => forgotten.push(u) };
  const service = new GmailConnectionService(
    repo,
    cfg,
    google,
    () => now,
    tokens as unknown as GmailAccessTokens,
  );
  return { cfg, repo, google, service, clock, forgotten };
}

async function stateFrom(
  service: GmailConnectionService,
  userId = USER,
): Promise<string> {
  const { url } = service.start(userId);
  const state = new URL(url).searchParams.get('state') ?? '';
  statesSeen.push(state);
  return state;
}

async function refusal(p: Promise<unknown>): Promise<string> {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(400);
  return (error as HttpException).message;
}

describe('GmailConnectionService', () => {
  afterAll(() => {
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).not.toContain(REFRESH);
      expect(line).not.toContain(CODE);
      for (const state of statesSeen) expect(line).not.toContain(state);
    }
  });

  it("start gives a URL whose state opens to the caller with the challenge's verifier", async () => {
    const { cfg, service } = setup();
    const url = new URL(service.start(USER).url);
    expect(url.origin + url.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    const state = url.searchParams.get('state') ?? '';
    statesSeen.push(state);
    const opened = openState(state, cfg.tokenKey, T0);
    expect(opened?.userId).toBe(USER);
    const verifier = opened?.verifier ?? '';
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('finish stores an encrypted token, the normalized address and a 7-day expiry', async () => {
    const { cfg, repo, google, service } = setup();
    const state = await stateFrom(service);
    const status = await service.finish(USER, CODE, state);
    expect(status).toEqual({
      status: 'connected',
      address: 'me@gmail.com',
      connectedAt: '2026-11-29T10:00:00.000Z',
      expiresAt: '2026-12-06T10:00:00.000Z',
    });
    expect(google.exchanged).toEqual([
      { code: CODE, verifier: openState(state, cfg.tokenKey, T0)?.verifier },
    ]);
    const row = repo.rows.get(USER);
    expect(row?.address).toBe('me@gmail.com');
    expect(row?.refreshTokenCiphertext).not.toContain(REFRESH);
    expect(decryptToken(row?.refreshTokenCiphertext ?? '', cfg.tokenKey)).toBe(
      REFRESH,
    );
    expect(row?.connectedAt).toEqual(T0);
    expect(row?.expiresAt).toEqual(new Date('2026-12-06T10:00:00.000Z'));
    expect(row?.scopes).toContain(SEND);
  });

  it('has no expiry outside testing mode', async () => {
    const { repo, service } = setup({ testingMode: false });
    const status = await service.finish(USER, CODE, await stateFrom(service));
    expect(status.expiresAt).toBeNull();
    expect(repo.rows.get(USER)?.expiresAt).toBeNull();
  });

  describe('finish refusals store nothing', () => {
    it('refuses a state sealed for another user, without exchanging', async () => {
      const { repo, google, service } = setup();
      const state = await stateFrom(service, OTHER);
      const message = await refusal(service.finish(USER, CODE, state));
      expect(message).toBe('state_invalid');
      expect(message).not.toContain(OTHER);
      expect(google.exchanged).toEqual([]);
      expect(repo.rows.size).toBe(0);
    });

    it('refuses an expired state', async () => {
      const { repo, service, clock } = setup();
      const state = await stateFrom(service);
      clock.set(new Date(T0.getTime() + STATE_TTL_MS + 1));
      expect(await refusal(service.finish(USER, CODE, state))).toBe(
        'state_invalid',
      );
      expect(repo.rows.size).toBe(0);
    });

    it('refuses a tampered state or one sealed with another key', async () => {
      const { repo, service } = setup();
      const state = await stateFrom(service);
      const flipped =
        state.slice(0, 20) + (state[20] === 'A' ? 'B' : 'A') + state.slice(21);
      const foreign = sealState(
        { userId: USER, verifier: 'v'.repeat(43), exp: T0.getTime() + 60_000 },
        randomBytes(32),
      );
      statesSeen.push(flipped, foreign);
      for (const bad of [flipped, foreign, '', 'not a state'])
        expect(await refusal(service.finish(USER, CODE, bad))).toBe(
          'state_invalid',
        );
      expect(repo.rows.size).toBe(0);
    });

    it.each([
      [
        'send_not_granted',
        { refreshToken: REFRESH, scopes: ['openid', 'email'], email: 'a@b.co' },
      ],
      [
        'no_refresh_token',
        { refreshToken: null, scopes: [SEND], email: 'a@b.co' },
      ],
      ['no_email', { refreshToken: REFRESH, scopes: [SEND], email: null }],
      [
        'no_email',
        { refreshToken: REFRESH, scopes: [SEND], email: 'not-an-address' },
      ],
    ] as const)('refuses with %s', async (reason, result) => {
      const { repo, google, service } = setup();
      google.result = { ...result, scopes: [...result.scopes] };
      expect(
        await refusal(service.finish(USER, CODE, await stateFrom(service))),
      ).toBe(reason);
      expect(repo.rows.size).toBe(0);
      // A refresh token Google issued for a refused grant is given back.
      expect(google.revoked).toEqual(result.refreshToken ? [REFRESH] : []);
    });

    it.each([
      ['a GoogleOAuthError', new GoogleOAuthError(400, 'invalid_grant')],
      ['a timeout', new DOMException('timed out', 'TimeoutError')],
      ['a network error', new TypeError(`fetch failed for code=${CODE}`)],
      ['a non-JSON body', new SyntaxError('Unexpected token < in JSON')],
    ])('maps %s to google_refused', async (_name, error) => {
      const { repo, google, service } = setup();
      google.result = error;
      expect(
        await refusal(service.finish(USER, CODE, await stateFrom(service))),
      ).toBe('google_refused');
      expect(repo.rows.size).toBe(0);
    });
  });

  it.each([
    [
      'send_not_granted',
      { scopes: ['openid', 'email'], email: 'me@gmail.com' },
    ],
    ['no_email', { scopes: [SEND], email: null }],
  ] as const)(
    'a %s refusal over a live connection revokes nothing and leaves the row',
    async (reason, over) => {
      const { repo, google, service } = setup();
      await service.finish(USER, CODE, await stateFrom(service));
      const before = await repo.get(USER);
      google.result = {
        refreshToken: `${REFRESH}-retry`,
        scopes: [...over.scopes],
        email: over.email,
      };
      expect(
        await refusal(service.finish(USER, CODE, await stateFrom(service))),
      ).toBe(reason);
      expect(google.revoked).toEqual([]);
      expect(await repo.get(USER)).toEqual(before);
      expect((await service.status(USER)).status).toBe('connected');
    },
  );

  it('a refusal over a revoked connection gives the new token back', async () => {
    const { repo, google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    await repo.markRevoked(USER, T0);
    google.result = {
      refreshToken: `${REFRESH}-retry`,
      scopes: ['openid', 'email'],
      email: 'me@gmail.com',
    };
    expect(
      await refusal(service.finish(USER, CODE, await stateFrom(service))),
    ).toBe('send_not_granted');
    expect(google.revoked).toEqual([`${REFRESH}-retry`]);
  });

  it('a second finish with another Gmail replaces the first', async () => {
    const { repo, google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    google.result = {
      refreshToken: `${REFRESH}-2`,
      scopes: [SEND],
      email: 'second@gmail.com',
    };
    const status = await service.finish(USER, CODE, await stateFrom(service));
    expect(status.address).toBe('second@gmail.com');
    expect(repo.rows.size).toBe(1);
    expect(repo.rows.get(USER)?.address).toBe('second@gmail.com');
  });

  it('revokes the old account token before the upsert when the address differs', async () => {
    const { repo, google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    const order: string[] = [];
    const revoke = google.revoke.bind(google);
    google.revoke = async (t) => {
      order.push('revoke');
      return revoke(t);
    };
    const upsert = repo.upsert.bind(repo);
    repo.upsert = async (c) => {
      order.push('upsert');
      return upsert(c);
    };
    google.result = {
      refreshToken: `${REFRESH}-2`,
      scopes: [SEND],
      email: 'second@gmail.com',
    };
    await service.finish(USER, CODE, await stateFrom(service));
    expect(order).toEqual(['revoke', 'upsert']);
    expect(google.revoked).toEqual([REFRESH]);
  });

  it('does not revoke when the same address reconnects', async () => {
    const { google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    google.result = {
      refreshToken: `${REFRESH}-2`,
      scopes: [SEND],
      email: 'ME@gmail.com',
    };
    await service.finish(USER, CODE, await stateFrom(service));
    expect(google.revoked).toEqual([]);
  });

  it('still connects the new account when revoking the old token fails', async () => {
    const { repo, google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    google.revokeError = new GoogleOAuthError(500, null);
    google.result = {
      refreshToken: `${REFRESH}-2`,
      scopes: [SEND],
      email: 'second@gmail.com',
    };
    await service.finish(USER, CODE, await stateFrom(service));
    expect(repo.rows.get(USER)?.address).toBe('second@gmail.com');
  });

  it('logs the granted scope names on connect and on refusal, never a token', async () => {
    const { google, service } = setup();
    const start = logged.length;
    await service.finish(USER, CODE, await stateFrom(service));
    google.result = {
      refreshToken: null,
      scopes: ['openid', 'email'],
      email: 'a@b.co',
    };
    await refusal(service.finish(USER, CODE, await stateFrom(service)));
    const mine = logged.slice(start).join('\n');
    expect(mine).toContain(SEND);
    expect(mine).toContain('granted scopes: openid email');
    expect(mine).not.toContain(REFRESH);
  });

  it('drops the cached access token on every successful connect and on disconnect', async () => {
    const { google, service, forgotten } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    expect(forgotten).toEqual([USER]);
    google.result = {
      refreshToken: `${REFRESH}-2`,
      scopes: [SEND],
      email: 'second@gmail.com',
    };
    await service.finish(USER, CODE, await stateFrom(service));
    expect(forgotten).toEqual([USER, USER]);
    await service.disconnect(USER);
    expect(forgotten).toEqual([USER, USER, USER]);
  });

  it('does not drop the cache when a connect is refused', async () => {
    const { google, service, forgotten } = setup();
    google.result = { refreshToken: null, scopes: [SEND], email: 'a@b.co' };
    await refusal(service.finish(USER, CODE, await stateFrom(service)));
    expect(forgotten).toEqual([]);
  });

  it('reports none, connected, expired and revoked', async () => {
    const { repo, service, clock } = setup();
    expect(await service.status(USER)).toEqual({
      status: 'none',
      address: null,
      connectedAt: null,
      expiresAt: null,
    });
    await service.finish(USER, CODE, await stateFrom(service));
    expect((await service.status(USER)).status).toBe('connected');
    clock.set(new Date('2026-12-06T09:59:59.999Z'));
    expect((await service.status(USER)).status).toBe('connected');
    clock.set(new Date('2026-12-06T10:00:00.000Z'));
    const expired = await service.status(USER);
    expect(expired).toEqual({
      status: 'expired',
      address: 'me@gmail.com',
      connectedAt: '2026-11-29T10:00:00.000Z',
      expiresAt: '2026-12-06T10:00:00.000Z',
    });
    clock.set(T0);
    await repo.markRevoked(USER, T0);
    expect((await service.status(USER)).status).toBe('revoked');
    expect(JSON.stringify(await service.status(USER))).not.toContain('refresh');
  });

  it('disconnect revokes the decrypted token, then deletes', async () => {
    const { repo, google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    expect(await service.disconnect(USER)).toEqual({
      status: 'none',
      address: null,
      connectedAt: null,
      expiresAt: null,
    });
    expect(google.revoked).toEqual([REFRESH]);
    expect(repo.rows.size).toBe(0);
  });

  it('disconnect still deletes when revoke fails, and logs no token', async () => {
    const { repo, google, service } = setup();
    await service.finish(USER, CODE, await stateFrom(service));
    google.revokeError = new TypeError(`network down token=${REFRESH}`);
    const before = logged.length;
    expect((await service.disconnect(USER)).status).toBe('none');
    expect(repo.rows.size).toBe(0);
    expect(logged.length).toBeGreaterThan(before);
  });

  it('disconnect with nothing connected answers none', async () => {
    const { google, service } = setup();
    expect((await service.disconnect(USER)).status).toBe('none');
    expect(google.revoked).toEqual([]);
  });
});
