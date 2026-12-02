# Phase 4 slice 05: Send email

Date: 2026-11-29
Status: design, awaiting owner approval
Brief: [docs/roadmap/phase-4-social-posts/05-send-email.md](../../roadmap/phase-4-social-posts/05-send-email.md)

## Intent

Many engineering roles exist only as LinkedIn posts that say "send your CV to …". Slices 01–04b collect those posts, extract their facts and decide them against each profile. This slice closes the loop: a post that qualifies and states a contact email gets one email from the user's own Gmail, with the profile's resume attached, with no human step.

Nothing is reviewed before it leaves, and a sent email can't be unsent and goes out under the user's name. So the design is mostly safeguards: who may be emailed, how often, and every way sending stops. The project's anti-goals apply in full: no email about the wrong job, no spam to recruiters, and no missed right posts through over-eager blocking.

For now the only user is the owner. The design must not need new code when other users connect Gmail later; going wider is a domain, Google's verification and a cross-user limit (see "Going wider").

## Goals

- A connected user's qualified, emailable post roles are emailed automatically within the rules below.
- The user connects Gmail (send permission only), edits a template, sets a daily cap, pauses sending and blocks addresses, all in the web app.
- Every email sent is an `applied` decision visible in Applications, with its content, time, match reason and a link to the Gmail thread.
- A rescued post can be emailed by hand, with a 30-second undo.
- Every reason an email is not sent is visible, on the post or in a banner.

## Non-goals

- Claude-written personalization (later).
- Reading the inbox, replies, follow-ups or response tracking (Phase 6/7). This slice only stores the Gmail message and thread ids that later work can use.
- Emails to anyone not stated in the post text.
- Emails, notifications or alerts sent to the user about sending. Status is shown in the web app only _(owner)_.
- Blocking a company. Extract's company names aren't reliable enough; blocked authors and blocked addresses cover the real cases _(proposal, agreed)_.
- An in-house inbox: it needs Gmail's restricted read scope and a yearly paid security assessment to go wider; Gmail already is the inbox _(owner, agreed)_.

## Anti-goals

- An email about a job that isn't right for the profile.
- The same recruiter getting near-identical emails often enough to read as spam.
- A burst of wrong emails before anyone notices (a bad prompt, a matcher bug).
- A Gmail key readable by anything but the engine.

## Constraints

- **Google, testing mode.** The Google Cloud OAuth app stays in "Testing" publishing status: up to 100 test users added by hand, an "unverified app" warning on consent, and **refresh tokens that expire 7 days after consent** for any scope beyond basic profile. So the owner reconnects weekly. `gmail.send` is a "sensitive" scope (verification needed to go wider, no CASA assessment). The builder re-checks these rules against Google's current docs while building part 1.
- **Redirect domain.** The browser never talks to the engine (the web app calls it server to server), so Google redirects to the web app's own domain, not the engine's `sslip.io` address (planning finding, 2026-11-29). An owned domain is still needed later for verification.
- **Eval gate** _(owner, slice 03)_: nothing is sent automatically until the post eval (`processor:eval -- --posts`, about $3) passes its bars on the current prompt, schema and model: 0 wrong sends (no not-hiring or junk post comes out hiring with a contact email), contact email exact on every hiring post, at least 95% of hiring posts come out hiring. The last full run passed with hiring kept at 0.952 and was never rerun on the final labels, so a fresh passing run is required before the kill switch goes on.
- **Processor backlog.** On dev, about 8–10 roles a day are sendable, but only about 3 are under 3 days old when they match, because extraction lags. With the 3-day age rule, most go to Matches for now. That's accepted _(owner)_; the fix is the separate capacity work.
- Multi-tenant conventions: every user-owned row carries `userId` with RLS; engine-only tables have RLS on and no policies. The Prisma contract is the only schema source. UI follows `apps/web/DESIGN.md`.

## Approaches

**Who handles Google sign-in and holds the Gmail key** (the one real fork):

- **A. The engine owns it (chosen, owner).** The engine builds Google's sign-in link, holds the OAuth client secret, exchanges the code, encrypts the refresh token with a key held only in the engine server's env, and stores it in an engine-only table. The web app never sees the token or the secret. Google's redirect lands on a web app route that passes the one-time code and state straight to the engine over the existing server-to-server engine client, as the webhook callback route already does (planning change, 2026-11-29: the browser never reaches the engine).
- B. The web app does the OAuth and hands the token to the engine. Avoids the `sslip.io` question, but the encryption key must live in both Vercel's env and the engine's, so a leak in either exposes every connected Gmail. Rejected.

**How sending runs** (my call, one sensible way): copy the match webhooks module (`apps/xjobs/src/modules/webhooks/`). A row per email in a deliveries-style table, a SQL function that decides what is sendable and creates rows, a worker that sends one row, and a sweep every 60 s that picks up due rows and recovers stuck ones. That design already handles retries, crashes and "already sent" records. A TypeScript-side rules engine was rejected: the brief decided the badge (`post_email_pending`) and the sender use the same SQL rules, so they can never disagree.

**How an email is sent** (my call): the Gmail API's `users.messages.send` with a raw MIME message, not SMTP, because the API returns the message id and thread id.

## The rules

### When an email is sent automatically

A post role job is emailed to a user when all of these hold. Most already live in `post_email_pending(p_user, p_job)` (migration `20261127T1619_post_reads`); this slice extends that same function, and the badge, the webhook hold and the sender all read it.

Already in `post_email_pending`:

1. An active, unarchived `post_role` job whose post's current extraction is `hiring` and `sure`. An unsure verdict is never emailed _(owner)_.
2. Qualified for one of the user's published profiles after reviews (an approved review counts) _(owner)_. A qualified but unverified match is emailed like any qualified one _(owner)_.
3. The role states a contact email in the post (`post_role_contact_email`). Never guessed from the author or company.
4. No live rescue by the user. Rescued posts are emailed only by hand (below) _(owner)_.
5. No decision on its linked group (`group_decision_status` is null): at most one email per linked group, and none for a group the user already applied to through a listing or another post _(owner)_.

Added by this slice:

6. **Not a blocked author** (`blocked_authors`, any author key of the post) _(owner)_.
7. **Not a blocked address** (the user's new "Never email this address" list).
8. **One email per post per user** _(owner)_: no other role of the same post was emailed to this user. When several roles of one post qualify, the first one to become sendable is emailed, naming that role.
9. **Fresh.** The role job was first seen at or after the moment sending was switched on for this user (see "First switch-on"), and its post was published less than **3 days** ago, measured from the post's `postedAt` (a reshare uses the original's date, as slice 04 records) _(owner)_.
10. **Same role, 7 days** _(owner)_: no email from this user to this address in the last 7 days about the same role. Two roles are the same if either:
    - their titles match after normalizing (lowercase; punctuation and spacing ignored; common short forms expanded, such as `sr.` → `senior`, `full stack` → `fullstack`; the builder owns the exact list), or
    - their role kind and seniority are equal and their main stacks share at least one technology.
      A fact missing on either side counts as a match, so the rule errs toward not sending.
11. **Per address limits** _(owner)_: at most 1 email in the last 24 hours and 5 in the last 7 days from this user to this address, whatever the role. Rolling windows, not calendar days (my call).
12. **Daily cap** _(owner)_: at most the user's cap in the last 24 hours (rolling), across all their profiles. Default 50, settable from 1 to 100 (my calls: 100 keeps far below Gmail's limits and abuse detection).
13. **Nothing stopped** (next section) for everyone or for this user.
14. **The role never had a match webhook delivery** (from slice 04a: a role whose match webhook already went out is not emailed; it was handed to the user's receiver).

Addresses are compared lowercase with a `+tag` removed from the local part (`jobs+li@acme.com` = `jobs@acme.com`) (my call).

Rules 10–12 are counted over sent emails, hand-sent ones included.

### What happens when a rule blocks

| Rule                                                        | Outcome                                                                          |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1–5, 6, 7, 8, 14; same role in the last 7 days (10)         | Never emailed. In Matches, with the reason shown, for the user to apply by hand. |
| First seen before switch-on, or post 3 days old or more (9) | Never emailed. In Matches, "too old to email".                                   |
| Address limit (11) or daily cap (12)                        | **Held**: stays Email pending and is sent when the limit clears.                 |
| A held role whose post reaches 3 days old                   | Leaves Email pending; in Matches with the limit as its reason.                   |
| A stop (next section)                                       | Held while the post is under 3 days old, as above.                               |

A held role counts toward nothing until it is sent. When several held roles become sendable at once, the oldest-matched is sent first (my call).

The reason a role is not emailed is shown on its post in the posts page (Matches tab), worded for the user ("address already emailed today", "same role emailed to this address on Nov 24", "too old to email", "sending paused"). The builder decides how the reason is computed for display (for example, a sibling SQL function returning the first failing rule).

### Every way sending stops

| Stop          | Triggers when                                                                                                                       | Who restarts it                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Kill switch   | Engine env, off by default; nothing sends anywhere while off                                                                        | The owner (engine env)              |
| Eval gate     | The post eval hasn't passed on the current prompt, schema and model                                                                 | A passing run, then the kill switch |
| Pause sending | The user turns it on in Preferences                                                                                                 | The user                            |
| Burst guard   | Removed _(owner, 2026-12-02)_: see [drop the burst guard](2026-12-02-drop-burst-guard-design.md); the daily cap is the volume limit | n/a                                 |
| No Gmail      | Never connected, the 7-day testing connection expired, or Google refused the key (revoked)                                          | The user reconnects                 |
| No resume     | The chosen profile (see "Which profile") has no resume; that email is held, with no fallback                                        | The user uploads one                |

The eval gate is a process gate, not code: the owner runs the eval and turns the kill switch on only after it passes, and turns it off before any prompt, schema or model change ships until a new run passes. The builder may add a recorded "eval passed for prompt hash X" check if it is cheap; that's their call.

_Superseded 2026-12-02: the burst guard is removed ([drop the burst guard](2026-12-02-drop-burst-guard-design.md))._ The burst guard's floor of 10 is my call: with a near-zero average in the first days, one email would otherwise trip it. When it trips, it sets the user's pause with a reason (`burst`), so Resume is the same switch. **After a Resume, the guard counts only sends made since that Resume** (within the last 24 hours), against the same two limits _(owner)_, so it doesn't trip again on the next send.

While stopped, emailable roles stay Email pending and are held, so the age rule still moves them to Matches at 3 days old. The kill switch is read at send time by the worker, so turning it off stops sends within a sweep.

### Banner

The web app shows a banner when sending is stopped for the user, with the reason and the action: "Gmail disconnected: reconnect", "Gmail connection expires in 2 days: reconnect", "Sending paused: resume", "Sending paused itself: 11 emails today against a usual 3. Check Applications, then resume", "Profile X has no resume". The kill switch shows to the user as "Sending is off for everyone" (my wording). No email or other notification is sent _(owner)_.

### Which profile

_(owner)_ When a role qualifies for several of the user's published profiles, one email goes out, with the resume and template of the profile the user ranks first. Preferences gets a profile order (new profiles go last). If that profile has no resume, the email is held and never falls back to another profile. The applied decision is the user's, so it closes the role for every profile.

### First switch-on

Only posts first seen after sending was switched on are emailed _(owner)_, so the backlog already on dev never goes out. "Switched on" is per user: the later of the moment the user first connected Gmail and the moment the kill switch was first turned on (my call). The builder picks how it is stored (for example, `sendingSince` on the user's Gmail connection, set when the first real send could happen).

**Before switch-on there is no Email pending** _(owner, 2026-11-29; replaces slice 04a's "the badge shows before Gmail is connected")_. Until a user is switched on, `post_email_pending` is false for them: emailable posts show in Matches as "Not emailing yet: connect Gmail" (or "Sending is off for everyone" while the kill switch has never been on), and their match webhook goes out as a normal `match.qualified`. The roles held on dev since slice 04a shipped (2026-11-27) get no webhook when this slice ships: they are all past 3 days old, so they just lose the badge and stay in Matches. After switch-on, a stop (Gmail expired, pause, kill switch turned off again) holds as in "Every way sending stops".

## Hand send on a rescued post

_(owner)_ The rescue confirmation (slice 04a, posts page) gets an extra option: **"Also email `{address}` about `{role}`"**.

- Shown only when the post text contains an email address. Addresses come only from the post text; with several, the user picks one.
- The user confirms the address, the role title (Extract's when there is one, editable otherwise), the profile whose resume is attached when they have several, and a preview of the email.
- On confirm, a toast: "Emailing jobs@acme.com in 30s · Undo". The 30 seconds wait on the server (the row is due 30 s later), so leaving the page doesn't send early; Undo cancels the row.
- It still obeys: the kill switch, Pause sending, the burst guard, Gmail, the resume, blocked authors and addresses, same role 7 days, 1 a day and 5 a week per address, and the daily cap. When one blocks it, the confirmation says which, and nothing is queued (no hold for hand sends) (my call).
- It skips: qualified, a sure verdict, the age rule, first switch-on and one email per linked group (the user is overriding the pipeline).
- It counts toward every limit like an automatic email. It shows in Applications as applied, marked "sent by hand".

## The email

- **Template** _(owner)_: one per user, which any profile can override. "Use a different template for this profile" copies the user's, and turning it off returns to the user's. New users start from the owner's example email (README), with `{role}`, `{name}`, `{linkedin}` filled in.
- **Placeholders**: `{role}` (the matched role's title from Extract), `{name}` (`users.name`), `{linkedin}` (the user's primary LinkedIn `contacts` row). Subject default `Application to {role}`. The editor lists the placeholders and shows a live preview filled from a real recent post of the user, or a sample when there is none. An unknown placeholder is refused on save (my call).
- **Missing data**: no `{name}` or `{linkedin}` value when the template uses it means nothing sends for that user, with a banner ("Add your name in Preferences") (my call; never send an email with a blank where the name goes).
- **Message**: plain text (my call), from the user's Gmail address, to the post's address, the profile's resume PDF attached with its stored filename. No tracking pixels, no links added by 10xjobs.
- **Stored**: what was actually sent (subject, body, to, attachment filename), the Gmail message id and thread id, the time, the profile and the match reason at send time.

## Gmail connection (part 1)

- Preferences gets a **Sending** page: Connect Gmail / Reconnect / Disconnect, the connected address and when the connection expires, the daily cap, Pause sending, and the blocked addresses list (add, remove).
- OAuth runs on the engine (approach A): the engine builds Google's link with a sealed, short-lived state carrying the user id; Google redirects to the web app's callback route, which relays the code and state to the engine; the engine exchanges the code, checks the granted scopes are exactly `gmail.send` (plus the email address it needs to show which Gmail is connected; the builder picks the minimal scope set for that), encrypts the refresh token (AES-256-GCM, key in engine env only) and stores it in an engine-only table; then redirects to the Sending page. The builder decides the route shape and how the web app learns the connection state (an engine API read or a user-readable status row without the token).
- Expiry: in testing mode the engine records the consent time and shows expiry at consent + 7 days. A refused refresh (`invalid_grant`) marks the connection disconnected.
- Disconnect revokes the token at Google and deletes it.
- Blocked addresses: "Never email this address" on any email row in Applications and on the post, and on the Sending page. Stored per user with RLS, normalized as above.

## Sending (part 2)

- **Table** (engine-only or user-read-only, the builder's call): one row per email, with user, job, profile, address (normalized and as written), role title and facts used by the same-role rule, `source` (`auto` or `hand`), status (`pending`, `sending`, `sent`, `failed`, `cancelled`, `skipped`), due time, attempts, the sent content, Gmail message and thread ids. Kept forever while the user exists: it is the "already emailed" record the rules count over (no retention cleanup of finished rows' identity; content may stay).
- **Enqueue**: a SQL function, like `webhook_enqueue_match`, creates a pending row when a role becomes sendable: when the matcher stores a qualified match, when a review approves one, and from the sweep for held roles whose limits cleared. One pending or sent row per (user, post) at most; the rules are checked again at claim time, in the same transaction that marks the row sending, so two workers can't both pass a limit.
- **Worker and sweep**: a new queue and worker in `worker-all`, plus `npx nx worker-email xjobs` alone, with a 60 s sweep registered only with `XJOBS_RUN_SCHEDULES=1`, like the webhook worker. One send at a time per user (my call; it keeps the rolling counts exact).
- **Retries**: a Gmail 5xx, 429 or network error retries with backoff (the builder picks the schedule, bounded so a retry never goes out after the post turns 3 days old; past that it becomes `failed` and the role goes to Matches). A 4xx other than 429 fails at once. `invalid_grant` marks the connection disconnected and holds the row. A row `sending` for over 5 minutes is recovered like webhooks; since Gmail has no idempotency key, the worker records the message id before marking sent, and a recovered row whose send may have happened is marked `failed` with "may have been sent, check Gmail", never retried (my call: a possible missing email beats a possible duplicate).
- **On sent**: one transaction writes the row's ids and content, and an `applied` job decision on the role (new `job_decisions.source` value `email`, which needs the check constraint widened). The post leaves Matches and shows in Applications. This also settles the linked group.
- **Webhooks**: when an email settles, the delivery that was held while Email pending is created _(owner, slice 04a)_:
  - on sent, a new event **`post.applied`** _(owner)_ with the address, the send time, `source` (`auto` or `hand`) and the Gmail thread id, so a receiver that acts on `match.qualified` never acts on an emailed role;
  - when it can no longer be emailed (held past 3 days, failed, blocked), a normal `match.qualified`, with a new field giving why it wasn't emailed, for the user to apply by hand.
    Hand sends also send `post.applied`. The builder fits this into `webhook_enqueue_match` and the payload builder, and updates `docs/webhooks.md` (additive: v1 receivers ignore an unknown event).
- **Applications**: emailed roles show with "Emailed" (or "Sent by hand"), the address, the time, the subject and body as sent, the match reason, "Open in Gmail" (a link built from the thread id, if Gmail accepts it; the builder checks, otherwise only the ids are stored), and "Never email this address".

## Build order

Two parts, separate PR sets _(owner)_:

1. **Part 1, setup (sends nothing):** Gmail connection; the Sending page (cap, pause, blocked addresses); templates with preview; the banner for Gmail and pause states.
2. **Part 2, sending:** the rules in `post_email_pending` and the reason function; the email table, enqueue, worker and sweep; the kill switch and burst guard; Applications records; webhooks on settle; the rescue hand send with undo; then the eval rerun and switch-on as a rollout step.

## Going wider (not this slice)

Before any other user connects Gmail:

- A real domain with a homepage and privacy policy; Google's verification of `gmail.send` (demo video, justification).
- A limit across users per address: today's limits are per user, so 20 users could each email one recruiter on the same day.
- The engine on `ANTHROPIC_API_KEY` (existing gate).

## Left to the builder

Table and function names and shapes; the title-normalizing list; how the display reason is computed; how the web app reads connection state; retry schedule within the age bound; the "Open in Gmail" link format; the minimal Google scope set beyond `gmail.send`; whether the eval gate gets a recorded check; MIME building (library or hand-written).

## My calls, for the owner to check

- Rolling 24 h / 7 d windows.
- Cap range 1–100.
- Burst guard floor of 10; it sets Pause with reason `burst`.
- A null `postedAt` counts as too old; "may have been sent" rows count toward the limits.
- Addresses lowercase, `+tag` removed.
- "Switched on" = later of Gmail connect and first kill-switch on.
- Plain-text email; unknown placeholders refused; a missing name or LinkedIn stops sending with a banner.
- Hand sends are not held: if a limit blocks, nothing is queued.
- A possibly-sent stuck row is failed, never retried.
- One send at a time per user; oldest-matched held role first.

## Part 2 decisions (brainstorm 2026-11-30)

Approved by the owner on 2026-11-30. Approach: copy the match webhooks module (already chosen above); the alternative, a TypeScript rules engine, would split the rules between the badge and the sender.

- **Kill switch pinned to the eval** _(owner: option B over a plain on/off env)_: `EMAIL_SENDING_KEY` (engine env) holds a short hash of the post extraction key (post prompt, post schema, extraction model). Unset or not equal to the current key means off, shown to the user as "Sending is off for everyone". `processor:eval -- --posts` prints the key only when every bar passes. An automatic email also needs its post's current extraction to have been made under that key. A prompt, schema or model change therefore stops sending by itself until a new passing run.
- **Locked pause fields** (my call): users get column update grants on `email_settings` for `paused`, `dailyCap` and `profileOrder` only; `pausedAt`, `resumedAt` and `pausedReason` are written by the trigger or the engine. `userId` also carries an UPDATE grant, because an upsert rewrites its conflict key in `DO UPDATE SET`; RLS pins it to the user's own id, and it is the primary key.
- **One rules function** (my call): `post_email_block(user, job)` returns the first failing rule as a code, or null. `post_email_pending` is true when it is null or a hold code (cap, address limit, a stop). The badge, the sender and the reason shown in Matches all read it.
- **Email table** (my call): `email_sends`, owner-readable, engine-written. A row exists as soon as a role is Email pending, held or not. A held row that can no longer be sent becomes `skipped` with its reason; that creates the role's `match.qualified` webhook delivery with the reason. A sent row creates `post.applied`.
- **Switch-on** (my call): the email sweep sets `gmail_connections.sendingSince` the first time it sees the connection `connected` and the key matching. Reconnect keeps it; Disconnect deletes the row, so a later connect starts fresh. `markRevoked` keeps the first `revokedAt`.
- **Gmail hygiene** (my calls): reconnecting with a different Google account revokes the old token first; granted scope names are logged on connect and on refusal; sends use `users.messages.send` with a hand-built plain-text MIME message and the PDF attached.
- **Retries** (my call): 1 min, 5 min, 30 min, 2 h, 6 h; an automatic email stops retrying once its post is 3 days old, a hand send 24 hours after it was due.
- **Hand send on a Junk rescue** (my call): with no role job, the row and its applied decision sit on the post job, with the title the user typed.
- **Not in this slice**: editing the user's name after setup (the owner has one on dev); logged for later.
- **PRs** (my call): one at a time, each from `main` after the previous merges: database; engine; web (Matches reasons, Applications, banner); hand send; then the rollout (eval run, set the key, checks).
