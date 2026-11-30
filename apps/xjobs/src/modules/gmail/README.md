# Gmail

The Gmail module connects a user's Gmail account so the engine can later send their emails from it. Nothing here sends email yet. The web app drives it server-to-server through `@xjobs/engine-client`; its `/api/gmail/callback` route relays Google's `code` and `state` to `finish`.

Design: `docs/superpowers/specs/2026-11-29-send-email-design.md`.

## Routes

All under `/api/me/gmail`, with the engine key and the user's bearer (`UserGuard`). Without the Gmail env every route answers 503 `gmail_not_configured`.

| Route         | Does                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST start`  | `{ url }`: Google's consent URL (scopes `gmail.send openid email`, offline, PKCE S256). Its `state` is sealed with `GMAIL_TOKEN_KEY` and carries the user id, the PKCE verifier (32 random bytes, base64url) and a 10-minute expiry.                                                                                                                               |
| `POST finish` | Body `{ code, state }`. Opens the state (tampered, expired or sealed for another user: 400 `state_invalid`), exchanges the code (any failure: `google_refused`), then needs `gmail.send` granted (`send_not_granted`), a refresh token (`no_refresh_token`) and an address (`no_email`). Stores the connection, replacing any earlier one, and returns the status. |
| `GET`         | The status.                                                                                                                                                                                                                                                                                                                                                        |
| `DELETE`      | Revokes the token at Google (a failure is logged and the row still goes), deletes the connection, returns status `none`.                                                                                                                                                                                                                                           |

The status is `{ status, address, connectedAt, expiresAt }`, with `status` one of `none`, `connected`, `expired` (`expiresAt` reached) or `revoked` (Google refused the token). In testing mode (`GMAIL_TESTING_MODE`, default true) Google's refresh tokens last 7 days, so `expiresAt` is `connectedAt` + 7 days; otherwise it is null. The stored address is normalized (`normalizeAddress` from `@xjobs/email`).

## Secrets

- The refresh token is stored AES-256-GCM encrypted with `GMAIL_TOKEN_KEY` and never leaves the engine: no route returns it.
- Logs name an error's class (and Google's HTTP status and `error` field), never a token, code, state or error message.
- A refresh token Google issued for a refused grant (`send_not_granted`, `no_email`) is revoked right away, unless the user has a live connection: Google's revoke drops the whole grant, which would kill the stored token.

## Env

`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GMAIL_TOKEN_KEY` (base64 of 32 bytes) and `GMAIL_OAUTH_REDIRECT_URL` (the web app's `/api/gmail/callback`) are set together or not at all; `GMAIL_TESTING_MODE` is optional. See `.env.example`.

## Sending status

`GET /api/me/sending` (`SendingController`, `SendingStatusService`) feeds the web banner: the Gmail status, `paused` and `pausedReason`, `missing` template values (`name`, `linkedin`; the LinkedIn value is the primary contact, else the oldest, as in `post_email_block`), and:

- `sendingOn`: the kill switch, `emailSendingOn(EMAIL_SENDING_KEY, PROCESSOR_EXTRACTION_MODEL)` from the processor module (the `SENDING_ON` provider in `GmailCoreModule`; this module never imports the email module, which imports it).
- `burst`: set only while paused with reason `burst`: `last24h` counted sends and `usualDaily`, the 7 days before those 24 hours divided by 7, rounded up. Counted sends are `sent`, or `failed` with `maybeSent`, by `COALESCE("sentAt","claimedAt")`; the repository inlines the `email_counted_sends` predicate.
- `noResume`: published profiles without a resume that a pending email waits on (`email_sends.profileId`), with the role kind label.

`EMAIL_SENDING_KEY` is empty by default (see `.env.example` for how to get it).

## Code map

- `services/gmail-connection.service.ts`: `GmailConnectionService` (`start`, `finish`, `status`, `disconnect`, `configured`), `GmailStatus`. The clock is injectable (`GMAIL_CLOCK`).
- `google/google-oauth.client.ts`: the consent URL, code exchange and revoke (`GOOGLE_FETCH` for tests).
- `repositories/`: `gmail_connections` reads and writes; `testing/` holds the in-memory fake.
- `crypto/`: the token cipher and the sealed OAuth state.

## Verification

```sh
npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail
```

`repositories/gmail-connections.postgres.spec.ts` needs `PROCESSOR_TEST_DATABASE_URL` and skips without it.
