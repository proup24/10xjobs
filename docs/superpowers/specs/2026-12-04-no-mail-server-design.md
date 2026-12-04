# No mail server: refuse emails to domains that can't receive mail

## Why

On 2026-12-02 the engine sent an automatic application to an address on `novanox.io`. That domain is parked: it has no MX record, its nameservers are a parking service (`parklogic.com`), and its A record points at a parking server that doesn't accept SMTP. Gmail accepted the email, so the row is `sent` with an applied decision. Gmail then kept retrying for days and sent "Delivery incomplete" notices, which will end in a bounce. The application never arrived.

An email that can't arrive is a wasted application and leaves a false "applied" record. A post with a dead address is often a typo or a dead or fake company, so the email shouldn't go out.

## Goal

Before an application email goes out, automatic or by hand, check that the recipient's domain says it receives mail. When it clearly doesn't, don't send, and show the user why.

Non-goals:

- Reading Gmail bounces back into the row's status (a possible later slice).
- Checking that the mailbox exists (SMTP probing). Hetzner blocks outgoing port 25, and probing a recipient's server from our box is the kind of contact we avoid.
- Checking addresses when the processor extracts them.

Anti-goals: blocking a real address over a temporary DNS problem; holding or slowing sends when DNS is flaky.

## The rule

`hasMailServer(domain)` answers one of:

| Answer    | When                                                                                     | Effect |
| --------- | ---------------------------------------------------------------------------------------- | ------ |
| `yes`     | at least one MX record with a non-empty host                                             | send   |
| `no`      | the domain doesn't exist (NXDOMAIN), has no MX records, or has only a null MX (`MX 0 .`) | refuse |
| `unknown` | a timeout, SERVFAIL, refused connection or any other resolver error                      | send   |

An MX record is required. The email standard's fallback to the A record would have passed `novanox.io`. Real companies publish MX records, so the risk of refusing a real address is small. `unknown` sends ("fail open"): the worst case is today's behaviour, and no new retry path is needed.

One lookup with a short timeout (my call: 5 s). Results are not cached; sending volume is low.

## Approaches

- **A. The engine only, just before Gmail.** Simplest. But a hand send is refused about 30 s after the click with no toast, and an automatic row pays for its Claude draft before the check.
- **B. One shared check at three points (chosen).** In the web app when Send is clicked, at the engine's draft step, and in the engine's `send()` before Gmail. The user sees the reason right away and no Claude call is spent on a dead address.
- **C. Check when the address is extracted.** Dropped: it runs for every post role, qualified or not, and the domain can change before sending, so a check at send time would still be needed.

## Where it runs

`hasMailServer` lives in `@xjobs/email`, which the engine and the web app already share. It uses Node's `dns/promises` (`resolveMx`) and takes an injectable resolver so tests make no DNS calls.

1. **Web, on Send (hand rows).** The hand-send server action (`handSendAction` in `apps/web/src/app/(app)/actions.ts`, which calls `handSend`) checks the chosen address's domain before calling `email_hand_send`. On `no` it returns `{ ok: false, reason: 'no_mail_server' }`: nothing is queued, and the toast shows the reason text (below). `unknown` goes ahead.
2. **Engine, at the draft step (automatic rows).** `EmailDraftService.draft` checks the row's address before the writer's Claude call. On `no` the row is held for good with `no_mail_server` (`email_record_held`, its allowed reasons extended). This is the existing permanent hold: the row is never sent, counts toward no limit, keeps the post's one live row, the post shows in Matches and its `not_emailed` webhook is made, so the user can still apply another way (an apply link, a DM).
3. **Engine, in `send()` after the claim and before Gmail (every row).** This catches a domain that changed after the draft or after the click. On `no`, an automatic row is held as in 2. A hand row is never held, so it is `skipped` with reason `no_mail_server` (my call: a small SQL function for the engine to record it, like the claim's own hand skips). Either way nothing is sent; the row's attempts stay as the claim left them (a held or skipped row counts toward no limit).

Logs name the row id and the `no_mail_server` code, never the address or the domain, as the module's logging rule says.

## What the user sees

- Hand send refused at the click: the toast says "Rescued, but not emailed: The address's domain has no mail server" (the dialog's existing prefix).
- An automatic row held: the posts page shows "Email held: the address's domain has no mail server" (`HELD_REASONS`).
- A hand row skipped by the engine: the same words on the role, in place of the generic "Not emailed" (the `email_settled` case reads the row's reason).

## Changes

- `@xjobs/email`: `hasMailServer` and its tests (MX present, NXDOMAIN, no records, null MX, timeout and SERVFAIL as `unknown`).
- A migration: `no_mail_server` added to `email_record_held`'s reasons, and the engine's hand-row skip function. Advance the migration ref hash and regenerate `database.types.ts`.
- Engine: `HoldReason` gains `no_mail_server`; the check in `EmailDraftService.draft` and `EmailSendService.send`; the in-memory repository; the outcome rows in the email README.
- Web: the check in the hand-send action, and the reason text in `email-reason.ts` (`HELD_REASONS`, and the skipped-hand case).

## Left to the builder

- The exact name and shape of the hand-row skip SQL function, following the existing `email_record_held` pattern (post lock, then the row).
- How to extract the domain from an address (`normalizeAddress` already exists in `@xjobs/email`).

## Rollout

Merge deploys the engine to dev and the web app. Check: `db:analyze` or a query on `email_sends` shows no new errors, and a hand send to an address on a domain with no MX (such as `novanox.io` while it stays parked) is refused at the click with the text above.
