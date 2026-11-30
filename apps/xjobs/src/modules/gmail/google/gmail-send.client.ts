import { Inject, Injectable, Optional } from '@nestjs/common';
import { GOOGLE_FETCH } from './google-oauth.client';

const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const TIMEOUT_MS = 20_000;

export type SendResult =
  | { ok: true; messageId: string; threadId: string }
  | {
      ok: false;
      kind: 'invalid_grant' | 'transient' | 'permanent' | 'uncertain';
      status: number | null;
    };

/** Errors raised before the request reached Gmail: a retry cannot double-send. */
const CONNECT_PHASE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function neverReachedGmail(error: unknown): boolean {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === 'string' && CONNECT_PHASE_CODES.has(code);
}

/**
 * Gmail's `users.messages.send`. `uncertain` means Gmail may have sent the message (timeout,
 * dropped socket, a 200 with no id): never retry it blindly. Never throws and never logs; the caller logs the status. */
@Injectable()
export class GmailSendClient {
  constructor(
    @Optional()
    @Inject(GOOGLE_FETCH)
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** `raw` is the RFC 5322 message; it is base64url-encoded here. */
  async send(accessToken: string, raw: string): Promise<SendResult> {
    let res: Response;
    try {
      res = await this.fetchFn(SEND_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          raw: Buffer.from(raw, 'utf8').toString('base64url'),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      return {
        ok: false,
        kind: neverReachedGmail(error) ? 'transient' : 'uncertain',
        status: null,
      };
    }
    if (res.ok) {
      try {
        const body = (await res.json()) as { id?: unknown; threadId?: unknown };
        if (typeof body.id === 'string' && body.id)
          return {
            ok: true,
            messageId: body.id,
            threadId: typeof body.threadId === 'string' ? body.threadId : '',
          };
      } catch {
        // Falls through.
      }
      // Accepted but unreadable: Gmail may have sent it.
      return { ok: false, kind: 'uncertain', status: res.status };
    }
    if (res.status === 401)
      return { ok: false, kind: 'invalid_grant', status: 401 };
    if (res.status === 429 || res.status >= 500)
      return { ok: false, kind: 'transient', status: res.status };
    return { ok: false, kind: 'permanent', status: res.status };
  }
}
