import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { GmailConfig } from 'src/config/environment.validation';
import { decryptToken } from '../crypto/token-cipher';
import {
  GMAIL_CONFIG,
  GoogleOAuthClient,
  type RefreshResult,
} from '../google/google-oauth.client';
import { GmailConnectionsRepository } from '../repositories/gmail-connections.repository';
import { GMAIL_CLOCK } from './gmail-clock';

const MARGIN_MS = 60_000;

/**
 * A usable access token with the address of the connection it was refreshed from, or why
 * there is none. `undecryptable`: the stored refresh token can't be decrypted (only that and
 * Gmail refusing a fresh token make the connection unusable); `refused`: no connection, no
 * Gmail env, or Google refused the refresh for another reason (a hold, nothing revoked).
 */
export type AccessTokenResult =
  | { ok: true; accessToken: string; expiresAt: Date; address: string }
  | {
      ok: false;
      kind: 'invalid_grant' | 'transient' | 'refused' | 'undecryptable';
      status: number | null;
    };

type Cached = Extract<AccessTokenResult, { ok: true }> & {
  /** sha256 of the refresh token ciphertext the token came from; never logged. */
  connection: string;
};

const connectionKey = (ciphertext: string): string =>
  createHash('sha256').update(ciphertext).digest('hex');

/**
 * Short-lived Gmail access tokens per user, refreshed from the stored refresh token. Each
 * cached token is tied to the connection (its refresh token ciphertext) it came from: the API
 * and the worker are separate processes, so a reconnect's forget() in one never reaches the
 * other's cache; a caller passing the ciphertext it read never gets another connection's token.
 */
@Injectable()
export class GmailAccessTokens {
  private readonly logger = new Logger(GmailAccessTokens.name);
  private readonly cache = new Map<string, Cached>();
  private readonly inFlight = new Map<string, Promise<AccessTokenResult>>();

  constructor(
    @Inject(GmailConnectionsRepository)
    private readonly repo: GmailConnectionsRepository,
    @Inject(GMAIL_CONFIG) private readonly config: GmailConfig | null,
    @Inject(GoogleOAuthClient) private readonly google: GoogleOAuthClient,
    @Optional()
    @Inject(GMAIL_CLOCK)
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * A usable access token, cached until a minute before it expires. With `ciphertext` (the
   * stored refresh token ciphertext the caller read), a cached token from any other connection
   * is not reused. `invalid_grant` marks the connection revoked. No connection, a revoked one
   * or no Gmail env answer without calling Google; an undecryptable token answers
   * `undecryptable` and is not marked here.
   */
  async get(
    userId: string,
    ciphertext?: string | null,
  ): Promise<AccessTokenResult> {
    const wanted = ciphertext ? connectionKey(ciphertext) : null;
    const hit = this.cache.get(userId);
    if (
      hit &&
      (wanted === null || hit.connection === wanted) &&
      hit.expiresAt.getTime() - MARGIN_MS > this.now().getTime()
    )
      return this.answer(hit);
    const key = `${userId}:${wanted ?? ''}`;
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const run = this.refresh(userId).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, run);
    return run;
  }

  /** Drops the cached token, e.g. after Gmail answered 401 to it. */
  forget(userId: string): void {
    this.cache.delete(userId);
  }

  private answer(c: Cached): AccessTokenResult {
    return {
      ok: true,
      accessToken: c.accessToken,
      expiresAt: c.expiresAt,
      address: c.address,
    };
  }

  private async refresh(userId: string): Promise<AccessTokenResult> {
    this.cache.delete(userId);
    if (!this.config) return { ok: false, kind: 'refused', status: null };
    const row = await this.repo.get(userId);
    if (!row) return { ok: false, kind: 'refused', status: null };
    if (row.status === 'revoked')
      return { ok: false, kind: 'invalid_grant', status: null };
    let token: string;
    try {
      token = decryptToken(row.refreshTokenCiphertext, this.config.tokenKey);
    } catch {
      this.logger.warn(
        `Stored Gmail token could not be decrypted: user ${userId}`,
      );
      return { ok: false, kind: 'undecryptable', status: null };
    }
    const result: RefreshResult = await this.google.refreshAccessToken(token);
    if (result.ok) {
      const cached: Cached = {
        ...result,
        address: row.address,
        connection: connectionKey(row.refreshTokenCiphertext),
      };
      this.cache.set(userId, cached);
      return this.answer(cached);
    }
    if (result.kind === 'invalid_grant') {
      await this.repo.markRevoked(userId, this.now());
      this.logger.warn(
        `Google revoked the Gmail token: user ${userId}, HTTP ${result.status}`,
      );
    } else {
      this.logger.warn(
        `Gmail token refresh ${result.kind}: user ${userId}, HTTP ${result.status ?? 'none'}`,
      );
    }
    return result;
  }
}
