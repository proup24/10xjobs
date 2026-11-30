import { randomBytes } from 'node:crypto';
import type { GmailConfig } from 'src/config/environment.validation';
import { encryptToken } from '../crypto/token-cipher';
import {
  GoogleOAuthClient,
  type RefreshResult,
} from '../google/google-oauth.client';
import { MemoryGmailConnectionsRepository } from '../repositories/testing/memory-gmail-connections.repository';
import { GmailAccessTokens } from './gmail-access-tokens.service';

const USER = '00000000-0000-7000-8000-0000000000a1';
const T0 = new Date('2026-11-30T10:00:00.000Z');
const cfg: GmailConfig = {
  clientId: 'id',
  clientSecret: 's',
  tokenKey: randomBytes(32),
  redirectUrl: 'https://x/cb',
  testingMode: false,
};

class FakeGoogle extends GoogleOAuthClient {
  calls: string[] = [];
  results: RefreshResult[] = [];
  override async refreshAccessToken(t: string): Promise<RefreshResult> {
    this.calls.push(t);
    return (
      this.results.shift() ?? {
        ok: true,
        accessToken: `at-${this.calls.length}`,
        expiresAt: new Date(now.getTime() + 3600_000),
      }
    );
  }
}
let now = T0;

async function setup(status: 'connected' | 'none' = 'connected') {
  now = T0;
  const repo = new MemoryGmailConnectionsRepository();
  if (status === 'connected')
    await repo.upsert({
      userId: USER,
      address: 'me@gmail.com',
      refreshTokenCiphertext: encryptToken('rt-secret', cfg.tokenKey),
      scopes: [],
      connectedAt: T0,
      expiresAt: null,
    });
  const google = new FakeGoogle(cfg);
  return {
    repo,
    google,
    tokens: new GmailAccessTokens(repo, cfg, google, () => now),
  };
}

describe('GmailAccessTokens', () => {
  it('refreshes with the decrypted token and caches until a minute before expiry', async () => {
    const { google, tokens } = await setup();
    const a = await tokens.get(USER);
    expect(a).toMatchObject({ ok: true, accessToken: 'at-1' });
    expect(google.calls).toEqual(['rt-secret']);
    now = new Date(T0.getTime() + 3600_000 - 61_000);
    expect(await tokens.get(USER)).toMatchObject({ accessToken: 'at-1' });
    expect(google.calls).toHaveLength(1);
    now = new Date(T0.getTime() + 3600_000 - 60_000);
    expect(await tokens.get(USER)).toMatchObject({ accessToken: 'at-2' });
    expect(google.calls).toHaveLength(2);
  });

  it('shares one refresh between concurrent callers', async () => {
    const { google, tokens } = await setup();
    await Promise.all([tokens.get(USER), tokens.get(USER)]);
    expect(google.calls).toHaveLength(1);
  });

  it('forget drops the cached token', async () => {
    const { google, tokens } = await setup();
    await tokens.get(USER);
    tokens.forget(USER);
    expect(await tokens.get(USER)).toMatchObject({ accessToken: 'at-2' });
    expect(google.calls).toHaveLength(2);
  });

  it('marks the connection revoked on invalid_grant and drops the cache', async () => {
    const { repo, google, tokens } = await setup();
    await tokens.get(USER);
    now = new Date(T0.getTime() + 7200_000);
    google.results.push({ ok: false, kind: 'invalid_grant', status: 400 });
    expect(await tokens.get(USER)).toEqual({
      ok: false,
      kind: 'invalid_grant',
      status: 400,
    });
    const row = await repo.get(USER);
    expect(row?.status).toBe('revoked');
    expect(row?.revokedAt).toEqual(now);
    // Revoked row: answered without another Google call.
    const calls = google.calls.length;
    expect(await tokens.get(USER)).toMatchObject({ kind: 'invalid_grant' });
    expect(google.calls).toHaveLength(calls);
  });

  it('does not revoke on a transient failure and does not cache it', async () => {
    const { repo, google, tokens } = await setup();
    google.results.push({ ok: false, kind: 'transient', status: 503 });
    expect(await tokens.get(USER)).toMatchObject({ kind: 'transient' });
    expect((await repo.get(USER))?.status).toBe('connected');
    expect(await tokens.get(USER)).toMatchObject({ ok: true });
  });

  it('answers with the address of the connection the token came from', async () => {
    const { tokens } = await setup();
    expect(await tokens.get(USER)).toMatchObject({
      ok: true,
      address: 'me@gmail.com',
    });
  });

  it('reuses the cache for the same stored ciphertext', async () => {
    const { repo, google, tokens } = await setup();
    const ct = (await repo.get(USER))!.refreshTokenCiphertext;
    await tokens.get(USER, ct);
    expect(await tokens.get(USER, ct)).toMatchObject({ accessToken: 'at-1' });
    expect(google.calls).toHaveLength(1);
  });

  it('a reconnect in another process: a new ciphertext gets a fresh token, not the cached one', async () => {
    const { repo, google, tokens: worker } = await setup();
    const before = (await repo.get(USER))!.refreshTokenCiphertext;
    expect(await worker.get(USER, before)).toMatchObject({
      accessToken: 'at-1',
      address: 'me@gmail.com',
    });
    // The API process: its own cache, its forget never reaches the worker's.
    const api = new GmailAccessTokens(
      repo,
      cfg,
      new FakeGoogle(cfg),
      () => now,
    );
    await repo.upsert({
      userId: USER,
      address: 'new@gmail.com',
      refreshTokenCiphertext: encryptToken('rt-new', cfg.tokenKey),
      scopes: [],
      connectedAt: T0,
      expiresAt: null,
    });
    api.forget(USER);
    const after = (await repo.get(USER))!.refreshTokenCiphertext;
    expect(await worker.get(USER, after)).toMatchObject({
      accessToken: 'at-2',
      address: 'new@gmail.com',
    });
    expect(google.calls).toEqual(['rt-secret', 'rt-new']);
  });

  it('answers undecryptable for a stored token it cannot decrypt, without calling Google or marking it', async () => {
    const { repo, google, tokens } = await setup();
    repo.rows.get(USER)!.refreshTokenCiphertext = 'not-a-ciphertext';
    expect(await tokens.get(USER)).toEqual({
      ok: false,
      kind: 'undecryptable',
      status: null,
    });
    expect(google.calls).toHaveLength(0);
    expect((await repo.get(USER))?.status).toBe('connected');
  });

  it('a Google refusal other than invalid_grant stays refused and does not revoke', async () => {
    const { repo, google, tokens } = await setup();
    google.results.push({ ok: false, kind: 'refused', status: 403 });
    expect(await tokens.get(USER)).toEqual({
      ok: false,
      kind: 'refused',
      status: 403,
    });
    expect((await repo.get(USER))?.status).toBe('connected');
  });

  it('answers refused without a connection', async () => {
    const { google, tokens } = await setup('none');
    expect(await tokens.get(USER)).toEqual({
      ok: false,
      kind: 'refused',
      status: null,
    });
    expect(google.calls).toHaveLength(0);
  });
});
