# Email

The email module sends a user's application emails from their own Gmail, with their resume attached: an automatic email for a qualified LinkedIn post role, or a hand send on a rescued post. Every email is a row of `email_sends`; the rules, limits and locks live in the SQL functions (`email_claim` and the rest), so the engine never decides on its own whether a row may go out. An email cannot be unsent: a held or failed row is always preferred to a duplicate.

Design: `docs/superpowers/specs/2026-11-29-send-email-design.md` ("The rules", "Every way sending stops", "Part 2 decisions").

## Flow

1. **Rows.** `email_enqueue_match` (the matcher, and `email_sweep_enqueue`'s catch-up) creates a pending automatic row; `email_hand_send` (the web app) creates a pending hand row due in 30 seconds.
2. **Kill switch.** `EmailGateService.on()` is true only when `EMAIL_SENDING_KEY` equals `emailGateKey(PROCESSOR_EXTRACTION_MODEL)` (the key a passing post eval prints). `sync()` writes it to `email_runtime` in one transaction: on, one UPDATE sets `sendingOn`, the gate fields (`emailGateFields`) and `firstOnAt = COALESCE(firstOnAt, now())`, then every connected, unexpired Gmail connection without `sendingSince` gets `now()`; off, only `sendingOn = false` (the gate fields stay as the record of the last pass; `post_email_block` reads them only while on).
3. **One send.** The worker calls `EmailSendService.send(id)`:

   | Step | Does                                                                                                                                                                                                                                                                                                                                     |
   | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | 1    | `claim(id, gate.on())`: `email_claim`, the final re-check under the user's `email_settings` lock. `none`, `busy`, `held` and `skipped` end here with nothing sent. `sending` counts the attempt and has refreshed the row's profile, address and facts.                                                                                  |
   | 2    | `loadForSend`: the row, its role job's `postedAt`, the Gmail address, the template (the profile's override, else the user's, else `DEFAULT_TEMPLATE`), `{name}` and `{linkedin}` trimmed, the profile's resume, and the match's `checks` (stored as `matchReasons`).                                                                     |
   | 3    | Validate the template, fill `{role}`, `{name}`, `{linkedin}` with `renderTemplate`, and check the rendered text (not empty, within the lengths, a one-line subject; a brace in a value such as `Engineer {Remote}` is text and goes out as written). Download the resume (`RESUMES_BUCKET`), get an access token, `buildMime`, and send. |
   | 4    | Record the outcome (below). The stored subject and body are exactly those in the MIME.                                                                                                                                                                                                                                                   |

   `send` returns `{ result, userId }`, `result` one of `sent`, `retry`, `failed`, `uncertain`, `skipped`, `held`, `busy`, `gone`, `none`. `userId` is set after a Gmail outcome, a retry, a skip or a hold, so the caller can chain the user's next due row (`nextDue`); it is null for `busy`, `gone` and `none`. The email worker chains after `sent`, `retry`, `failed`, `skipped` and `held`, never after `uncertain` (the row stays `sending`, so the user's next claim is busy until recovery).

4. **Queue and worker.** The matcher's transaction calls `email_enqueue_match` right before `webhook_enqueue_match` for each stored qualified match (lock order: email lock, row, webhook lock) and returns the new row ids as `emailIds`; the match step queues each on the BullMQ `email` queue (job id = the email id, one BullMQ attempt: the SQL owns retries). A failed enqueue is logged with the id only; the sweep covers it. The `email` worker (`WORKER_ROLE=email`, also in `all`) runs two jobs at a time (the claim's per-user lock serializes one user's sends) and chains the user's `nextDue` after `sent`, `retry`, `failed`, `skipped` and `held`.
5. **Sweep.** Every 60 s, registered only with `XJOBS_RUN_SCHEDULES=1`: `gate.sync()`, `recoverStuck()`, `sweepSettle()`, `sweepEnqueue(200)`, then `listDue(200)` and each id queued. The webhook deliveries the email SQL creates (`emailed`, `not_emailed`) are picked up by the webhook worker's own sweep, which lists every due pending delivery whatever its trigger.

## Outcomes

| When                                                                                                                                                                                                                                                                       | Row                                                                                                                                    | Result             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Gmail accepted it                                                                                                                                                                                                                                                          | `recordSent`: sent, applied decision, emailed webhook                                                                                  | `sent`             |
| Template invalid, before or after rendering; `{role}` blank                                                                                                                                                                                                                | failed, `template invalid`                                                                                                             | `failed`           |
| No profile, no resume, or the resume object missing in storage                                                                                                                                                                                                             | failed, `resume missing`                                                                                                               | `failed`           |
| `buildMime` refuses the addresses                                                                                                                                                                                                                                          | failed, `bad address`                                                                                                                  | `failed`           |
| `{name}` or `{linkedin}` used but blank (changed since the claim)                                                                                                                                                                                                          | `recordEngineRetry`: pending in 1 min, the attempt given back, `missing value` (the next claim holds it)                               | `retry`            |
| Token refresh `invalid_grant` (GmailAccessTokens marks the connection revoked); `refused` with a stored connection and the Gmail env set (the token can't be decrypted: marked revoked here); `refused` without a connection row or without the Gmail env (nothing marked) | `holdNoGmail`: pending in 1 min, the attempt given back                                                                                | `held`             |
| Token refresh transient; Gmail 5xx, 429 or a network error before Gmail                                                                                                                                                                                                    | pending after 1 min, 5 min, 30 min, 2 h, 6 h by attempt, while before the bound; else failed                                           | `retry` / `failed` |
| Gmail other 4xx                                                                                                                                                                                                                                                            | failed, `gmail <status>`                                                                                                               | `failed`           |
| Gmail 401                                                                                                                                                                                                                                                                  | `forget` the token, refresh, send once more; a second 401 marks the connection revoked, then `holdNoGmail`; a refresh refusal as above | as that send       |
| Gmail `uncertain` (timeout, dropped socket, 200 without an id)                                                                                                                                                                                                             | nothing recorded: stays `sending`; `email_recover_stuck` makes it failed, maybe sent                                                   | `uncertain`        |
| An outcome write throws (`recordSent`, `recordFailure`, `holdNoGmail`, `recordEngineRetry`), or any throw after Gmail may have sent                                                                                                                                        | nothing else is written: stays `sending`, recovery marks it failed, maybe sent; never sent again                                       | `uncertain`        |
| Any other engine error before Gmail                                                                                                                                                                                                                                        | `recordEngineRetry`: pending in 1 min, the attempt given back (the Gmail backoff is kept), `engine error`                              | `retry`            |

The retry bound: an automatic row retries only while the retry time is before the role's `postedAt + 3 days` (none without `postedAt`); a hand row while it is before `createdAt + 24 h` (the claim skips a hand row past that as `too_old`). Gmail is called at most once per claim, twice only for the 401 retry.

## Rules

- **Kill switch.** Off (unset, empty or a different `EMAIL_SENDING_KEY`): every claim is `held` (`sending_off`) and nothing is sent.
- **One send at a time per user.** The claim locks the user's `email_settings` row; another `sending` row makes it `busy`.
- **Stuck rows.** A row `sending` for over 5 minutes is never retried: `email_recover_stuck` makes it failed with `maybeSent` (it counts toward the limits).
- **Logs** name the row id, the user id and Gmail's HTTP status or kind; never a token, an address, a subject or a body.

## Code map

- `services/email-send.service.ts`: `EmailSendService.send`, the one send. The clock is injectable (`EMAIL_CLOCK`).
- `services/email-gate.service.ts`: `EmailGateService` (`on`, `sync`); `EMAIL_GATE_SETTINGS` carries `EMAIL_SENDING_KEY` and `PROCESSOR_EXTRACTION_MODEL`.
- `repositories/email-sends.repository.ts`: the calls to the SQL functions, `loadForSend` and `syncRuntime`. `testing/memory-email-sends.repository.ts` is the in-memory fake (its claim models the not-due, busy, kill switch and sending steps; `nextClaim` forces the rest).
- `config/email.config.ts`: `EMAIL_CONFIG`, the delays and windows above and the sweep's cadence.
- The Gmail token cache, send call and MIME live in `src/modules/gmail`.
- The queue and worker: `src/infrastructure/jobs/steps/email` (`EmailQueue`, `processEmailJob`) and `src/infrastructure/worker/email.service.ts`; the sweep's scheduler is `syncEmailSweepScheduler` in `worker/scheduler.ts`.

## Verification

```sh
npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email
```

The PostgreSQL tests (`repositories/email-sends.postgres.spec.ts`) need `PROCESSOR_TEST_DATABASE_URL`, with the disposable `processor_test` database the processor README describes (migrated and with the list seeds). They skip when it is absent.
