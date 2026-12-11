# Hand send again after a skip that is not about the job

Status: approved 2026-12-10 (owner). Small change: one plan, one PR.

## Why

A qualified post role whose only email row was skipped or cancelled reads `email_settled`. The
hand-send gate (`email_hand_options`, `email_hand_send`) opens only for a rescued role, a send-fit
hold, a covered role or an approved unsure post, so such a role hangs in Matches with no way to
email it: the limbo the held-copies work set out to end.

Case, 2026-12-10 on `10xjobs-dev`: the post prompt changed (#232), sending was off until the new
`EMAIL_SENDING_KEY` was set, and the five automatic emails queued meanwhile (roles `01a25d42-badd…`,
`01a25d44-3735…`, `01a25d44-b762…`, `01a25d46-d13d…`, `01a25d47-caa4…`) were skipped
`old_extraction` when sending came back. Nothing about those jobs was wrong.

Anti-goal touched: missing the right jobs.

## Goal

A role whose newest email row was **cancelled**, or **skipped for a reason about the moment, not
the job**, offers **Email by hand** again. Every hand-send rule still applies when the user sends.

## Non-goals

- No automatic resend: skipped rows stay skipped, and nothing is re-queued.
- No change to `post_email_block`, the automatic rules, the match webhooks or the hold codes.
- Reasons about the job stay closed: not qualified, not sure, no email, rescued, group decided,
  blocked author or address, covered, same role, the send-fit codes (already open through
  `email_hand_fit_blocked`), and any code not in the list below.

## Decisions (owner, 2026-12-10)

1. Retry reasons (skipped rows): `old_extraction`, `sending_off`, `paused`, `no_gmail`,
   `no_resume`, `daily_cap`, `address_today`, `address_week`, `too_old`.
2. A row the user **cancelled** reopens too, whatever its source.
3. Send by hand, not an automatic resend.

## Approaches

- **A. A retry check in the hand-send gate (chosen).** One engine-only SQL function, mirrored by
  the web check that shows the button. Smallest change; nothing else reads it.
- **B. Re-queue or reset the skipped rows.** Rejected: emails without the user looking, rewrites
  email history, and the owner chose a hand send.
- **C. A new `post_email_block` code instead of `email_settled`.** Rejected: changes what the
  automatic rules and the match webhooks see, for the same result.

## Design

### SQL (one migration)

- New `email_hand_retry(p_user uuid, p_job uuid) RETURNS boolean`, engine-only (`STABLE SECURITY
DEFINER`, `SET search_path TO ''`, revoked from PUBLIC, anon, authenticated). True when:
  - the user has at least one `email_sends` row for `p_job`;
  - none of them is `sent`, `pending`, `sending` or `held`, or has `"maybeSent"`;
  - the newest one (by `("createdAt", id)`) is `cancelled`, or `skipped` with `reason` in the
    retry list.
- `email_hand_options(uuid)` and `email_hand_send(uuid, text, text, uuid, text[])`, copied from
  their latest definitions (`20261210T0910_unsure_hand_send`) plus the change: the gate also
  accepts `public.email_hand_retry(v_user, p_job)`. Grants kept.
- Everything after the gate is unchanged: `role_emailed`, the warnings, the hard refusals, the
  claim.

### Web

- `apps/web/src/lib/posts/email-reason.ts`: `export const HAND_RETRY_REASONS` (the list above) and
  `handRetry(settled)`: true for a `cancelled` settled row, or a `skipped` one whose reason is in
  the list.
- `handSendControl` (`posts-view.tsx`) also opens when `details.emailReason === 'email_settled'`
  and `handRetry(ctx.settled)`. The trigger reads `Email by hand` (no covering, not unsure).
- A test keeps `HAND_RETRY_REASONS` in step with the SQL list (as `EMAIL_HOLD_CODES` is kept in
  step with `email_block_is_hold`).

## Checks after deploy (dev)

1. The five roles above show **Email by hand**; a hand send of one is queued and reaches `sent`.
2. A role skipped for a job reason (e.g. `blocked_address`) still shows no button.

## Left to the builder

- Where the SQL list lives (a literal in the function, or a small helper both functions read).
- How the in-step test reads the SQL list (from the migration text or the database).
