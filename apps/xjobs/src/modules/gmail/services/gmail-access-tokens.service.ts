import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { GmailConfig } from 'src/config/environment.validation';
import { decryptToken } from '../crypto/token-cipher';
import {
  GMAIL_CONFIG,
  GoogleOAuthClient,
  type RefreshResult,
} from '../google/google-oauth.client';
import { GmailConnectionsRepository } from '../repositories/gmail-connections.repository';
import { GMAIL_CLOCK } from './gmail-connection.service';

const MARGIN_MS = 60_000;

/** Short-lived Gmail access tokens per user, refreshed from the stored refresh token. */
@Injectable()
export class GmailAccessTokens {
  private readonly logger = new Logger(GmailAccessTokens.name);
  private readonly cache = new Map<
    string,
    Extract<RefreshResult, { ok: true }>
  >();
  private readonly inFlight = new Map<string, Promise<RefreshResult>>();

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
   * A usable access token, cached until a minute before it expires. `invalid_grant` marks
   * the connection revoked. No connection, a revoked one, no Gmail env or an undecryptable
   * token answer `refused` (status null) without calling Google.
   */
  async get(userId: string): Promise<RefreshResult> {
    const hit = this.cache.get(userId);
    if (hit && hit.expiresAt.getTime() - MARGIN_MS > this.now().getTime())
      return hit;
    const pending = this.inFlight.get(userId);
    if (pending) return pending;
    const run = this.refresh(userId).finally(() =>
      this.inFlight.delete(userId),
    );
    this.inFlight.set(userId, run);
    return run;
  }

  /** Drops the cached token, e.g. after Gmail answered 401 to it. */
  forget(userId: string): void {
    this.cache.delete(userId);
  }

  private async refresh(userId: string): Promise<RefreshResult> {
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
      return { ok: false, kind: 'refused', status: null };
    }
    const result = await this.google.refreshAccessToken(token);
    if (result.ok) {
      this.cache.set(userId, result);
    } else if (result.kind === 'invalid_grant') {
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
