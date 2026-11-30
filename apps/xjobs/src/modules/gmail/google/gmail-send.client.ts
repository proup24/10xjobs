import { Inject, Injectable, Optional } from '@nestjs/common';
import { GOOGLE_FETCH } from './google-oauth.client';

const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const TIMEOUT_MS = 20_000;

export type SendResult =
  | { ok: true; messageId: string; threadId: string }
  | {
      ok: false;
      kind: 'invalid_grant' | 'transient' | 'permanent';
      status: number | null;
    };

/** Gmail's `users.messages.send`. Never throws and never logs; the caller logs the status. */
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
    } catch {
      return { ok: false, kind: 'transient', status: null };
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
      // Accepted but unreadable: a retry could send twice, so do not retry.
      return { ok: false, kind: 'permanent', status: res.status };
    }
    if (res.status === 401)
      return { ok: false, kind: 'invalid_grant', status: 401 };
    if (res.status === 429 || res.status >= 500)
      return { ok: false, kind: 'transient', status: res.status };
    return { ok: false, kind: 'permanent', status: res.status };
  }
}
