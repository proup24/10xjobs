import { decryptToken, encryptToken } from './token-cipher';

/** How long an OAuth state stays valid. */
export const STATE_TTL_MS = 600_000;

export interface OAuthState {
  userId: string;
  verifier: string;
  /** Expiry as epoch milliseconds. */
  exp: number;
}

function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): string {
  return s.replace(/-/g, '+').replace(/_/g, '/');
}

/** AES-256-GCM sealed JSON, base64url. */
export function sealState(s: OAuthState, key: Buffer): string {
  return toBase64Url(
    encryptToken(
      JSON.stringify({ userId: s.userId, verifier: s.verifier, exp: s.exp }),
      key,
    ),
  );
}

/** Null when tampered, malformed, wrong key or past `exp`. */
export function openState(
  sealed: string,
  key: Buffer,
  now: Date,
): { userId: string; verifier: string } | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
    const parsed: unknown = JSON.parse(
      decryptToken(fromBase64Url(sealed), key),
    );
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { userId, verifier, exp } = parsed as Record<string, unknown>;
    if (
      typeof userId !== 'string' ||
      typeof verifier !== 'string' ||
      typeof exp !== 'number' ||
      now.getTime() > exp
    )
      return null;
    return { userId, verifier };
  } catch {
    return null;
  }
}
