import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { normalizeAddress } from '@xjobs/email';
import type { GmailConfig } from 'src/config/environment.validation';
import { openState, sealState, STATE_TTL_MS } from '../crypto/oauth-state';
import { decryptToken, encryptToken } from '../crypto/token-cipher';
import {
  type ExchangeResult,
  GMAIL_CONFIG,
  GoogleOAuthClient,
  GoogleOAuthError,
} from '../google/google-oauth.client';
import { GMAIL_CLOCK } from './gmail-clock';
import { GmailAccessTokens } from './gmail-access-tokens.service';
import {
  type GmailConnectionRow,
  GmailConnectionsRepository,
} from '../repositories/gmail-connections.repository';

export { GMAIL_CLOCK };

const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
/** An app in Google's "testing" publishing status gets refresh tokens that last 7 days. */
const TESTING_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** What the web app sees of a user's Gmail connection. Never the token. */
export interface GmailStatus {
  status: 'none' | 'connected' | 'expired' | 'revoked';
  address: string | null;
  /** ISO timestamps. */
  connectedAt: string | null;
  expiresAt: string | null;
}

/** The 400 messages `finish` answers with. */
export type GmailFinishRefusal =
  | 'state_invalid'
  | 'send_not_granted'
  | 'no_refresh_token'
  | 'no_email'
  | 'google_refused';

const NONE: GmailStatus = {
  status: 'none',
  address: null,
  connectedAt: null,
  expiresAt: null,
};

function refuse(reason: GmailFinishRefusal): BadRequestException {
  return new BadRequestException(reason);
}

/** The error's class (and HTTP status for Google's), never its message: it may echo request data. */
function errorKind(error: unknown): string {
  if (error instanceof GoogleOAuthError)
    return `GoogleOAuthError ${error.status}${error.googleError ? ` (${error.googleError})` : ''}`;
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Connects, reports and disconnects a user's Gmail. The refresh token is stored encrypted
 * and never leaves the engine; nothing here sends email.
 */
@Injectable()
export class GmailConnectionService {
  private readonly logger = new Logger(GmailConnectionService.name);

  constructor(
    @Inject(GmailConnectionsRepository)
    private readonly repo: GmailConnectionsRepository,
    @Inject(GMAIL_CONFIG) private readonly config: GmailConfig | null,
    @Inject(GoogleOAuthClient) private readonly google: GoogleOAuthClient,
    @Optional()
    @Inject(GMAIL_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Optional()
    @Inject(GmailAccessTokens)
    private readonly accessTokens: GmailAccessTokens | null = null,
  ) {}

  /** False when the engine runs without the Gmail env. */
  get configured(): boolean {
    return this.config !== null;
  }

  /** Google's consent URL, with a sealed state bound to the user and a PKCE challenge. */
  start(userId: string): { url: string } {
    const config = this.requireConfig();
    const verifier = randomBytes(32).toString('base64url');
    const state = sealState(
      { userId, verifier, exp: this.now().getTime() + STATE_TTL_MS },
      config.tokenKey,
    );
    const codeChallenge = createHash('sha256')
      .update(verifier)
      .digest('base64url');
    return { url: this.google.authUrl({ state, codeChallenge }) };
  }

  /** Exchanges Google's code and stores the connection; 400 with a `GmailFinishRefusal` otherwise. */
  async finish(
    userId: string,
    code: string,
    state: string,
  ): Promise<GmailStatus> {
    const config = this.requireConfig();
    const opened = openState(state, config.tokenKey, this.now());
    // Tampered, expired or someone else's: the same answer, naming no one.
    if (!opened || opened.userId !== userId) throw refuse('state_invalid');

    let grant: ExchangeResult;
    try {
      grant = await this.google.exchange(code, opened.verifier);
    } catch (error) {
      this.logger.warn(`Gmail code exchange failed: ${errorKind(error)}`);
      throw refuse('google_refused');
    }

    const { refreshToken } = grant;
    const address = grant.email ? normalizeAddress(grant.email) : null;
    const scopeNames = grant.scopes.join(' ') || 'none';
    if (!grant.scopes.includes(SEND_SCOPE)) {
      this.logger.warn(
        `Gmail connect refused (send_not_granted): user ${userId}, granted scopes: ${scopeNames}`,
      );
      throw await this.refuseGrant('send_not_granted', userId, refreshToken);
    }
    if (!refreshToken) {
      this.logger.warn(
        `Gmail connect refused (no_refresh_token): user ${userId}, granted scopes: ${scopeNames}`,
      );
      throw refuse('no_refresh_token');
    }
    if (!address) {
      this.logger.warn(
        `Gmail connect refused (no_email): user ${userId}, granted scopes: ${scopeNames}`,
      );
      throw await this.refuseGrant('no_email', userId, refreshToken);
    }

    await this.revokeReplaced(userId, address, config);
    const connectedAt = this.now();
    await this.repo.upsert({
      userId,
      address,
      refreshTokenCiphertext: encryptToken(refreshToken, config.tokenKey),
      scopes: grant.scopes,
      connectedAt,
      expiresAt: config.testingMode
        ? new Date(connectedAt.getTime() + TESTING_TOKEN_TTL_MS)
        : null,
    });
    this.accessTokens?.forget(userId);
    this.logger.log(
      `Gmail connected: user ${userId}, granted scopes: ${scopeNames}`,
    );
    return this.status(userId);
  }

  /**
   * Connecting a different Google account first gives the old account's token back, so it
   * does not linger. Same account: no revoke (Google would drop the new token with it).
   */
  private async revokeReplaced(
    userId: string,
    address: string,
    config: GmailConfig,
  ): Promise<void> {
    const old = await this.repo.get(userId);
    if (!old || old.status === 'revoked' || old.address === address) return;
    try {
      await this.tryRevoke(
        decryptToken(old.refreshTokenCiphertext, config.tokenKey),
      );
    } catch (error) {
      this.logger.warn(
        `Stored Gmail token could not be decrypted: ${errorKind(error)}`,
      );
    }
  }

  /** The user's connection as the web app sees it; needs no Gmail env. */
  async status(userId: string): Promise<GmailStatus> {
    const row = await this.repo.get(userId);
    return row ? this.view(row) : NONE;
  }

  /** Revokes the token at Google (best effort), then deletes the connection. */
  async disconnect(userId: string): Promise<GmailStatus> {
    const config = this.requireConfig();
    const row = await this.repo.get(userId);
    if (row) {
      let token: string | null = null;
      try {
        token = decryptToken(row.refreshTokenCiphertext, config.tokenKey);
      } catch (error) {
        this.logger.warn(
          `Stored Gmail token could not be decrypted: ${errorKind(error)}`,
        );
      }
      if (token) await this.tryRevoke(token);
      await this.repo.delete(userId);
    }
    this.accessTokens?.forget(userId);
    return NONE;
  }

  private view(row: GmailConnectionRow): GmailStatus {
    const status: GmailStatus['status'] =
      row.status === 'revoked'
        ? 'revoked'
        : row.expiresAt && row.expiresAt.getTime() <= this.now().getTime()
          ? 'expired'
          : 'connected';
    return {
      status,
      address: row.address,
      connectedAt: row.connectedAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
    };
  }

  /**
   * A token Google issued for a grant we refuse is given back first, unless the user has a
   * live connection: Google's revoke drops the whole user/client grant, which would kill
   * the stored token while its row still says `connected`.
   */
  private async refuseGrant(
    reason: GmailFinishRefusal,
    userId: string,
    refreshToken: string | null,
  ): Promise<BadRequestException> {
    if (refreshToken) {
      const existing = await this.repo.get(userId);
      if (!existing || existing.status === 'revoked')
        await this.tryRevoke(refreshToken);
    }
    return refuse(reason);
  }

  private async tryRevoke(refreshToken: string): Promise<void> {
    try {
      await this.google.revoke(refreshToken);
    } catch (error) {
      this.logger.warn(`Gmail token revoke failed: ${errorKind(error)}`);
    }
  }

  private requireConfig(): GmailConfig {
    if (!this.config)
      throw new ServiceUnavailableException('gmail_not_configured');
    return this.config;
  }
}
