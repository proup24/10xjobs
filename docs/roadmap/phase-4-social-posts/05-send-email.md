# 05: Send email

Status: part 1 (setup; nothing sends email) and part 2 (sending) built; the rollout below is open. Spec: [send email design](../../superpowers/specs/2026-11-29-send-email-design.md). Part 1 is built as three stacked PRs: #170 (tables, engine-side setup data), #171 (the engine's Gmail connection: sign-in, encrypted key, status), and #172 (Preferences: Sending, Email template, the Gmail callback, and the app-wide sending banner). Part 2 is built as four PRs: #174 (the rules, in the database), #175 (the engine), #176 (the web views), and #177 (hand send), which adds "Also email" on the rescue confirmation (with small migrations that let `email_hand_options` answer before the rescue and skip a hand send claimed while sending is off).

After merge, the owner: (1) follows the runbook's Gmail section: a Google Cloud project, the Testing consent screen with yourself as test user, a Web client with the redirect `${WEB_APP_URL}/api/gmail/callback`, and the four engine env values on the hosted server; (2) connects Gmail from `/preferences/sending`, checks the address and expiry date, and disconnects and reconnects once; (3) checks that `gmail_connections` has one row whose ciphertext doesn't contain the token (read-only: select `"userId"`, `address`, `status`, `"expiresAt"`, never the ciphertext).

## Goal

A post that qualifies for a profile and states a contact email gets one email from the user's Gmail, with the profile's resume attached and no human step. The user can see every email sent.

## What already exists (on `main`)

- One resume PDF per profile, stored privately, meant to be "sent with applications as it is" (Phase 1 slice 06).
- Match webhooks: the engine already acts on new matches for a user.

## Decided

- Fully automatic: a qualified post with a stated contact email is sent with no approval step _(user)_.
- Email v1 is a template based on the owner's example (see the README): subject `Application to {role}`, the role filled in from Extract, the user's name and LinkedIn URL. Personalization per post comes later _(user)_.
- The safeguards in the README's "Decided" list _(agreed in the brainstorm)_.
- **One email per user per address and role, not per address** _(user, 2026-11-21)_: an address that heard about one role can still get an email about a later, different role at the same company; a repost of the same role gets none. Slice 02 merges only exact duplicate posts, so a lightly edited repost reaches this slice as a new post, and this rule is what stops the second email.
- **An emailed post is an `applied` decision and shows in Applications**, never under Matches _(user, 2026-11-25, slice 04 brainstorm; replaces the Applied tab)_.
- **At most one email per linked group** _(user, 2026-11-25)_: slice 04 links posts and listings that share a job key. The first qualified role in a group is emailed; no email goes out for a group the user already applied to, through a listing or another post.
- **Missing facts don't hold a post back** _(user, 2026-11-25)_: a qualified but unverified post is emailed like any qualified one.
- **A post by an author the user blocked is never emailed** (the per-user list from slice 04a) _(user)_.

- **Gate** _(user, 2026-11-22, slice 03)_: nothing is sent automatically until slice 03's post eval passes its bars on the current prompt, schema and model: no not-hiring or junk post comes out hiring with a contact email, the contact email is exact on every hiring post, and at least 95% of hiring posts come out hiring.
- **Never for an unsure verdict** _(user, 2026-11-22)_: a role job whose post verdict is unsure is never emailed, whatever its match outcome.
- **Approved post reviews are emailed** like any qualified post when their verdict is sure and they state an email _(user, 2026-11-27, slice 04a)_.
- **Never for a rescued post** _(user, 2026-11-27, slice 04a)_: a post the user rescued from Junk or Disqualified is applied to by hand, never emailed.
- **"Email pending" is slice 04a's definition, extended here** _(user, 2026-11-27)_: the badge shows while a post would be or is queued to be emailed, before and after this slice ships. This slice adds the address-and-role rule, the cap, Gmail and the blocked-author check at send time to the same SQL function.
- **Post webhooks wait for the send** _(user, 2026-11-27, slice 04a)_: an emailable post gets no match webhook while Email pending. This slice creates it when the send settles: applied by email, or apply by hand with the reason.
- **One email per post per user**, naming the role that matched, when a post names several roles (slice 03 makes one job per role).

## In scope

- Connecting a user's Gmail, with permission only to send.
- The user's email template, editable in the web app.
- Sending, with the safeguards: clean `qualified` only, the address stated in the post, one email per address and role, no email to a blocked author, a daily cap, a kill switch, no Gmail or no resume means nothing sent.
- A record of every email sent, visible to the user in Applications.

## Out of scope

- Claude-written personalization.
- Follow-ups, replies and tracking responses.

## Settled in the brainstorm (2026-11-29)

Spec: [2026-11-29-send-email-design.md](../../superpowers/specs/2026-11-29-send-email-design.md). In short _(user)_:

- **Gmail:** only the owner connects, with Google's app in Testing mode (a connection lasts 7 days, then reconnect). The engine runs the Google sign-in and holds the encrypted key; the web app never sees it. Going wider needs a domain, Google's verification and a limit across users.
- **No in-house inbox:** replies land in the user's Gmail; the Gmail message and thread ids are stored for later tracking.
- **Same role:** the same normalized title, or the same role kind and seniority with a shared main technology, within 7 days to the same address. A missing fact counts as the same.
- **Per address, per user:** at most 1 email a day and 5 a week.
- **Daily cap per user:** set in Preferences, default 50.
- **Age:** only posts first seen after switch-on, and under 3 days old. A role blocked by a limit is held and goes to Matches once its post is 3 days old.
- **Before setup:** no Email pending; posts show in Matches and webhooks go out as normal. Several profiles: the one ranked first sends. Emailed posts reach webhooks as `post.applied`.
- **Stops:** a kill switch, the eval gate, Pause sending, the daily cap, no Gmail, no resume (the burst guard was removed: see [drop the burst guard](../../superpowers/specs/2026-12-02-drop-burst-guard-design.md)). Shown in a banner; no emails to the user about it.
- **Blocked addresses:** "Never email this address", per user. No company blocking.
- **Template:** per user, with an optional per-profile override.
- **Rescued posts:** "Also email" on the rescue confirmation, with a 30-second undo toast; hand sends follow the address limits and stops.
- **Two parts:** setup (Gmail, template, Preferences) first, then sending.

## Rollout of part 2 (open)

After the last PR merges and deploys to dev, the owner runs the paid and env steps:

1. Reconnect Gmail if it is within 2 days of expiry (the current expiry is 2026-12-07).
2. Run `pnpm --filter @xjobs/xjobs processor:eval -- --posts` (about $3). Only a passing run prints `EMAIL_SENDING_KEY=<key> (model …)`.
3. Copy only `EMAIL_SENDING_KEY=<key>` into the hosted engine's env, without the ` (model …)` suffix: a pasted suffix makes the key not match, and sending silently stays off. Restart the email worker.
4. Read-only checks (the `supabase-dev` MCP; never select `refreshTokenCiphertext`):
   - `email_runtime.sendingOn` is true and `firstOnAt` is set within a sweep.
   - The owner's `gmail_connections."sendingSince"` is set.
   - Within a day, the first `email_sends` rows: `status`, `reason` and `sentAt`, with no subject or body in the logs.
5. On the first sent email, open it in Gmail and check the subject, body and attachment, and how Gmail shows the From line (the bare address, with no display name). Check that "Open in Gmail" opens the thread, and again after reconnecting another Gmail account.
6. Try "Also email" once, only on a post the owner genuinely wants to apply to (the first real email goes to a real person and can't be unsent): the preview matches what arrives, and Undo within 30 seconds cancels it.

Before any later prompt, schema or model change ships, nothing extra is needed: the key stops matching and sending goes off until a new passing eval.
