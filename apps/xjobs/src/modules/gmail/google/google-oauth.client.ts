import { Inject, Injectable, Optional } from '@nestjs/common';
import type { GmailConfig } from 'src/config/environment.validation';

/** Nest injection token for the fetch function; tests stub it, production uses the global. */
export const GOOGLE_FETCH = Symbol('GOOGLE_FETCH');
/** Nest injection token for the Gmail settings (`GmailConfig`). */
export const GMAIL_CONFIG = Symbol('GMAIL_CONFIG');

export const GOOGLE_SCOPES =
  'https://www.googleapis.com/auth/gmail.send openid email';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const TIMEOUT_MS = 15_000;

export type RefreshResult =
  | { ok: true; accessToken: string; expiresAt: Date }
  | {
      ok: false;
      kind: 'invalid_grant' | 'transient' | 'refused';
      status: number | null;
    };

/** A Google OAuth call failed. The message carries the HTTP status and Google's `error` field only. */
export class GoogleOAuthError extends Error {
  constructor(
    readonly status: number,
    readonly googleError: string | null,
  ) {
    super(
      `Google OAuth answered HTTP ${status}${googleError ? ` (${googleError})` : ''}`,
    );
    this.name = 'GoogleOAuthError';
  }
}

export interface ExchangeResult {
  refreshToken: string | null;
  scopes: string[];
  /** From the `id_token` payload, unverified (it comes straight from Google over TLS). */
  email: string | null;
}

async function googleError(res: Response): Promise<GoogleOAuthError> {
  let code: string | null = null;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') code = body.error.slice(0, 100);
  } catch {
    // Not JSON: the status alone says it.
  }
  return new GoogleOAuthError(res.status, code);
}

function emailOf(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try {
    const payload = JSON.parse(
      Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { email?: unknown };
    return typeof payload.email === 'string' && payload.email
      ? payload.email
      : null;
  } catch {
    return null;
  }
}

/** The Google OAuth endpoints the Gmail connection uses. */
@Injectable()
export class GoogleOAuthClient {
  constructor(
    @Inject(GMAIL_CONFIG) private readonly config: GmailConfig,
    @Optional()
    @Inject(GOOGLE_FETCH)
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  authUrl(p: { state: string; codeChallenge: string }): string {
    const q = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUrl,
      response_type: 'code',
      scope: GOOGLE_SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'false',
      state: p.state,
      code_challenge: p.codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${AUTH_URL}?${q.toString()}`;
  }

  /** Throws GoogleOAuthError on a non-2xx. */
  async exchange(code: string, verifier: string): Promise<ExchangeResult> {
    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUrl,
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw await googleError(res);
    const body = (await res.json()) as {
      refresh_token?: unknown;
      scope?: unknown;
      id_token?: unknown;
    };
    return {
      refreshToken:
        typeof body.refresh_token === 'string' && body.refresh_token
          ? body.refresh_token
          : null,
      scopes:
        typeof body.scope === 'string'
          ? body.scope.split(' ').filter(Boolean)
          : [],
      email: emailOf(body.id_token),
    };
  }

  /** A 400 means the token is already revoked or unknown, which is the goal. */
  async revoke(refreshToken: string): Promise<void> {
    const res = await this.fetchFn(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok || res.status === 400) return;
    throw await googleError(res);
  }

  /**
   * Trades a refresh token for an access token. Never throws: `invalid_grant` means Google
   * revoked the token, `transient` (429, 5xx, network, a malformed answer) is worth a retry,
   * anything else is `refused`.
   */
  async refreshAccessToken(refreshToken: string): Promise<RefreshResult> {
    let res: Response;
    try {
      res = await this.fetchFn(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { ok: false, kind: 'transient', status: null };
    }
    if (res.ok) {
      try {
        const body = (await res.json()) as {
          access_token?: unknown;
          expires_in?: unknown;
        };
        if (typeof body.access_token === 'string' && body.access_token) {
          const seconds =
            typeof body.expires_in === 'number' && body.expires_in > 0
              ? body.expires_in
              : 3600;
          return {
            ok: true,
            accessToken: body.access_token,
            expiresAt: new Date(Date.now() + seconds * 1000),
          };
        }
      } catch {
        // Falls through to transient.
      }
      return { ok: false, kind: 'transient', status: res.status };
    }
    if (res.status === 429 || res.status >= 500)
      return { ok: false, kind: 'transient', status: res.status };
    const error = await googleError(res);
    return {
      ok: false,
      kind: error.googleError === 'invalid_grant' ? 'invalid_grant' : 'refused',
      status: res.status,
    };
  }
}
