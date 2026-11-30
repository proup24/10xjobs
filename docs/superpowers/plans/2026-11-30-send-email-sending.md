# Send email, part 2: sending — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A connected user's qualified, emailable post roles are emailed from their Gmail with the top-ranked profile's resume, within the spec's rules and stops. Every email becomes an `applied` decision in Applications and settles its held webhook. A rescued post can be emailed by hand with a 30-second undo.

**Architecture:** This copies the match webhooks module. One SQL function, `post_email_block`, returns the first rule that fails, and the badge, the reason shown in Matches and the sender all read it. `email_sends` holds one row per email, created as soon as a role is Email pending. A worker on a new `email` queue sends one row. The 60 s sweep syncs the kill switch into the database, sets switch-on, creates missing rows, settles rows that can no longer be sent, recovers stuck rows and queues due ones. The engine refreshes the Gmail access token and calls `users.messages.send` with a hand-built MIME message.

**Tech Stack:** Nx 24, NestJS engine (`apps/xjobs`), BullMQ, Next.js web app (`apps/web`), Prisma contract with Supabase Postgres, Vitest, `@xjobs/email`, Gmail REST over `fetch` (no SDK).

**Spec:** `docs/superpowers/specs/2026-11-29-send-email-design.md`, mainly "The rules", "What happens when a rule blocks", "Every way sending stops", "Which profile", "First switch-on", "Hand send on a rescued post", "The email", "Sending (part 2)" and "Part 2 decisions (brainstorm 2026-11-30)". Model to copy: `apps/xjobs/src/modules/webhooks/README.md`.

## Global Constraints

- **Kill switch.** `EMAIL_SENDING_KEY` (engine env) must equal `emailGateKey()`:
  - The key is the first 16 hex characters of sha256 of `${postKeyPromptHash()}|${POST_SCHEMA_VERSION}|${extractionModel}`.
  - Unset or different means off, and nothing sends anywhere.
  - An automatic email also needs its post's current extraction to have `promptHash = postKeyPromptHash()`, `schemaVersion = POST_SCHEMA_VERSION` and `extractionModel` equal to the configured model.
- **Freshness.** A post is fresh while `postedAt > now() - interval '3 days'`; a null `postedAt` is too old. The role job must have `firstSeenAt >= gmail_connections."sendingSince"`, and a null `sendingSince` means not switched on.
- **Limits.** All windows roll; none is a calendar day.
  - Per address: 1 email in 24 h and 5 in 7 days.
  - Same role to the same address: none within 7 days.
  - Daily cap: `email_settings."dailyCap"` (default 50) in 24 h.
  - These count rows with `status = 'sent'`, plus `failed` rows with `"maybeSent"`, auto and hand alike.
- **Burst guard.** Before a send, let `n` be the user's sends in the last 24 h, counted only from `resumedAt` when that is within the 24 h. Let `avg` be the sends in `[now − 8 d, now − 24 h)` divided by 7. When `n + 1 > 3 × avg` and `n + 1 > 10`, set `paused = true, pausedReason = 'burst'` and send nothing.
- **Addresses.** Compared after `normalize_email_address`. The email goes to the address as written in the post.
- **Message.** Plain text, UTF-8, from the user's Gmail address to the post's address. The resume PDF is attached under `profiles."resumeFilename"`. No tracking and no added links.
- **Retries.** After 1 min, 5 min, 30 min, 2 h and 6 h, on a Gmail 5xx, a 429 or a network error. Any other 4xx fails at once. A retry never goes out once the post is 3 days old (auto) or more than 24 h after the row was first due (hand). Past that the row becomes `failed`.
- **Stuck rows.** A row `sending` for over 5 min is never retried: it becomes `failed`, `"maybeSent" = true`, `lastError = 'may have been sent, check Gmail'`.
- **One send at a time per user.** The claim locks the user's `email_settings` row `FOR UPDATE`.
- **Hand send.** The row is due `now() + interval '30 seconds'`. Undo cancels it while `pending`. When a rule blocks, nothing is queued.
- **Templates.** Render with `renderTemplate` and validate with `validateTemplate` from `@xjobs/email` before every send (the TS length rule is the stricter one). The profile's override wins over the user's template, which wins over `DEFAULT_TEMPLATE`.
- **Values.** `{linkedin}` is the user's primary LinkedIn `contacts` row, or else the oldest. `{name}` is `users.name`, trimmed. A blank value for a placeholder in use holds the row.
- **Schema rules.**
  - Every user-owned row carries `userId` with RLS.
  - `email_sends` and `job_decisions` are owner-readable only; the engine writes them.
  - `email_runtime` is engine-only.
  - The Prisma contract is the only schema source.
  - After each migration: set `refs/db.json` `hash` to the new `to`, run `pnpm db:migrate`, confirm with `pg_get_functiondef`, then run `pnpm db:types`.
- **Secrets.** Never log a token, an address's local part, a subject or a body. Logs name the row id, the user id and Gmail's HTTP status.
- **Workspace.** Work in `.worktrees/<branch>`, run Nx with `NX_NO_CLOUD=true`, and never `db:reset` or stop the shared local Supabase. Export `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` from `pnpm exec supabase --workdir /home/lab/apps/10xjobs status -o env` before `pnpm db:test`. `*.postgres.spec.ts` runs against a scratch Postgres container that is removed afterwards.
- **PRs.** Four, one at a time. Each branches from `main` after the previous one merges. No stacking.

## Review Focus

1. **Two roles of one post qualify in the same match run.** Expected: one `email_sends` row; the second role's enqueue returns null and its block code is `post_emailed`. Test in Task 4.
2. **A held role whose limit clears and whose post turns 3 days old in the same sweep.** Expected: `skipped` with `too_old`, never sent, with one `match.qualified` delivery carrying `notEmailed.reason`. Test in Task 4.
3. **The kill switch turned off between enqueue and claim**, via the env on a restarted engine or a key mismatch. Expected: the claim returns `held` without sending, and the row stays pending. Test in Task 9.
4. **A Gmail send that succeeds but the engine crashes before recording.** Expected: after 5 min the row is `failed` with `maybeSent`, it counts toward the limits, it is not retried, and no webhook goes out twice. Test in Task 4 (SQL recover) and Task 9 (service).
5. **A user who blocks the address, rescues the post or applies by hand while a row is pending.** Expected: the claim re-checks, the row becomes `skipped` with that reason, nothing is sent, and a rescue or decision sends no webhook. Test in Task 4.

---

## PR 1: rules and records (branch `feat/send-email-rules`)

Ships safely alone. Before switch-on, `post_email_pending` is false (spec "First switch-on"), so held posts lose their badge and their webhooks go out as `match.qualified`. Nothing sends because the engine has no sender yet.

### Task 1: lock settings columns, runtime row, connection bookkeeping

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (new `EmailRuntime` model; the `email_settings` grants)
- Create: the migration `libs/database/src/migrations/app/<ts>_email_sending_setup/`
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Modify: `apps/xjobs/src/modules/gmail/repositories/gmail-connections.repository.ts` and its memory fake and contract test (`markRevoked` keeps the first `revokedAt`)
- Test: `apps/db-tests/src/email-sending-setup.db.spec.ts`, `apps/xjobs/src/modules/gmail/repositories/gmail-connections.contract.testing.ts`

**Interfaces:**

- Produces:
  - `email_runtime`: engine-only (RLS on, no policies, `REVOKE ALL FROM anon, authenticated`). Columns:
    - `id smallint PK CHECK (id = 1)`
    - `sendingOn boolean NOT NULL DEFAULT false`
    - `gatePromptHash text NULL`, `gateSchemaVersion int NULL`, `gateModel text NULL`
    - `firstOnAt timestamptz NULL`
    - `updatedAt`
    - The migration inserts the single row.
  - SQL `public.email_sending_on() RETURNS boolean`: `STABLE SECURITY DEFINER`; not granted to clients.
  - `email_settings` column grants: `REVOKE UPDATE, INSERT ON email_settings FROM authenticated`, then `GRANT INSERT ("userId", "dailyCap", paused, "profileOrder"), UPDATE ("dailyCap", paused, "profileOrder") ON email_settings TO authenticated`. The pause trigger still stamps `pausedAt`, `resumedAt` and `pausedReason`.
  - `markRevoked`: `"revokedAt" = COALESCE("revokedAt", $at)`.

- [ ] **Step 1: Write the failing tests**
  - An `authenticated` client updating `email_settings."resumedAt"`, `"pausedAt"` or `"pausedReason"` gets `42501`.
  - Updating `paused` to false still sets `resumedAt` and clears `pausedReason`.
  - The web app's existing Sending-page writes still pass: run `apps/web` tests that touch `email_settings`.
  - `authenticated` reads 0 rows from `email_runtime` and can't write it.
  - Contract: `markRevoked(u, t1)` then `markRevoked(u, t2)` leaves `revokedAt = t1`.
- [ ] **Step 2: Run them and confirm they fail**: `pnpm db:test -- email-sending-setup` and `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail/repositories` give FAIL.
- [ ] **Step 3: Implement.** Do the contract, migration plan, rawSql grants and runtime row, then `refs/db.json`, migrate, `db:types`, and the repository change.
- [ ] **Step 4: Run them and confirm they pass**, plus `pnpm db:test` (no new failures).
- [ ] **Step 5: Commit** `feat(db): lock pause bookkeeping, email runtime row`

### Task 2: `email_sends` and the same-role helpers

**Files:**

- Modify: `contract.prisma` (model `EmailSend`; `JobDecision` source check widened to `('app','webhook','email')`)
- Create: migration `<ts>_email_sends/`
- Test: `apps/db-tests/src/email-sends.db.spec.ts`

**Interfaces:**

- Produces:
  - `email_sends`: owner `SELECT` policy only; no client writes.
    - Identity: `id uuid PK (uuid7)`, `userId`, `profileId` (FK `(profileId, userId)`, cascade), `jobId` (the role job, or the post job for a Junk hand send; FK cascade), `postJobId` (FK cascade), `matchId NULL` (FK, `SET NULL`)
    - `source text CHECK IN ('auto','hand')`
    - `status text CHECK IN ('pending','sending','sent','failed','cancelled','skipped')`
    - Address and role: `toAddress text` (as written), `toNormalized text` (`normalize_email_address`, not null), `roleTitle text`, `titleKey text`, `roleKind text NULL`, `seniority text NULL`, `mainStack text[] NOT NULL DEFAULT '{}'`
    - Scheduling: `dueAt timestamptz`, `attempts int DEFAULT 0`, `claimedAt NULL`
    - Outcome: `reason text NULL` (the block code when skipped), `lastError text NULL` (≤ 200 characters), `maybeSent bool DEFAULT false`
    - As sent: `subject NULL`, `body NULL`, `attachmentFilename NULL`, `gmailMessageId NULL`, `gmailThreadId NULL`, `sentAt NULL`, `matchReasons jsonb NULL` (the match's `checks` at send time)
    - Timestamps.
    - Indexes: unique partial `(userId, postJobId) WHERE status IN ('pending','sending','sent')`; `(userId, toNormalized, sentAt)`; `(userId, sentAt)`; `(status, dueAt)`.
  - SQL `public.email_title_key(text) RETURNS text`, `IMMUTABLE`:
    1. Lowercase.
    2. Replace `sr.`/`sr` → `senior`, `jr.`/`jr` → `junior`, `full stack`/`full-stack` → `fullstack`, `front end`/`front-end` → `frontend`, `back end`/`back-end` → `backend`, `eng` → `engineer`, `dev` → `developer`, `swe` → `software engineer`. Match whole words only.
    3. Drop everything but `[a-z0-9]`.
  - SQL `public.email_role_facts(p_job uuid) RETURNS TABLE(title text, "roleKind" text, seniority text, "mainStack" text[])`.
    - `title`: from the role's entry in the post's current extraction (as `post_role_contact_email` reads it).
    - The others come from `job_facts.facts`: `position.value.roleKind`, `seniority.value`, and `techStack.value.requirements[kind='main'].technology`, using `code`, or `lower(text)` when code is null.
  - SQL `public.email_same_role(a_title_key, a_kind, a_seniority, a_stack, b_title_key, b_kind, b_seniority, b_stack) RETURNS boolean`, `IMMUTABLE`. True when the title keys are equal, or when kind and seniority are each equal or null on either side and the stacks overlap (or either is empty).

- [ ] **Step 1: Write the failing tests**
  - RLS: the owner reads their rows; user B reads none; `authenticated` can't insert, update or delete.
  - `email_title_key`: `'Sr. Full-Stack Engineer'` = `'senior fullstack engineer'` = `'Senior FullStack Eng'`; `'Backend Developer'` ≠ `'Frontend Developer'`; `'devops engineer'` stays `devops…` (whole words only).
  - `email_same_role`:
    - same key: true;
    - different keys, same kind and seniority, stacks `{node,go}` and `{go}`: true;
    - stacks `{node}` and `{go}`: false;
    - kind null on one side with overlapping stacks: true;
    - one stack empty: true.
  - `email_role_facts` on a seeded post role returns its title, kind, seniority and main stack.
  - The unique partial index refuses a second `pending` row for the same `(userId, postJobId)`, and allows one after the first becomes `skipped`.
  - `job_decisions.source = 'email'` is accepted.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** the contract, migration and functions; then ref, migrate and types.
- [ ] **Step 4: Run them and confirm they pass.**
- [ ] **Step 5: Commit** `feat(db): email_sends and same-role helpers`

### Task 3: `post_email_block`, Email pending, reasons on the posts reads

**Files:**

- Create: migration `<ts>_post_email_block/` (replaces `post_email_pending`, `post_list_extras`, `post_details`)
- Test: `apps/db-tests/src/post-email-block.db.spec.ts`; update `apps/db-tests/src/post-email-pending.db.spec.ts` (Email pending now needs switch-on)

**Interfaces:**

- Produces:
  - `public.post_email_block(p_user uuid, p_job uuid) RETURNS text`, `STABLE SECURITY DEFINER`. It returns null when an automatic email may be sent now, else the first failing code, checked in this order.

    **Never** (not Email pending):
    - `not_sure`: rule 1
    - `not_qualified`: 2
    - `no_email`: 3
    - `rescued`: 4
    - `group_decided`: 5
    - `blocked_author`: 6, any of `post_author_keys`
    - `blocked_address`: 7
    - `post_emailed`: 8, a `pending`/`sending`/`sent` row, or `maybeSent`, for this post that isn't this role's
    - `webhook_sent`: 14, a `match` delivery with trigger `decision`/`review` exists for this job
    - `not_switched_on`: no connection, null `sendingSince`, or `firstSeenAt < sendingSince`; also when `email_runtime.firstOnAt` is null
    - `too_old`: 9
    - `old_extraction`: the extraction's key fields don't equal `email_runtime`'s gate fields while `sendingOn`
    - `same_role`: 10

    **Hold** (Email pending):
    - `sending_off`: `email_runtime.sendingOn` false
    - `paused`: reason user
    - `burst`
    - `no_gmail`: `revoked`, or `expiresAt <= now()`
    - `no_resume`: the first-ranked published profile it qualifies for has no `resumeKey`
    - `missing_name`, `missing_linkedin`: an in-use placeholder has no value
    - `address_today`, `address_week`: rule 11
    - `daily_cap`: 12

    "First-ranked" means the first id in `profileOrder` among the qualifying published profiles, else the oldest by `createdAt`. A pending row of this role is not itself a block. The SQL only checks templates for the placeholders `{name}` and `{linkedin}` (with `position`); full validation stays in TS (Task 8).

  - `public.email_block_is_hold(code text) RETURNS boolean`, `IMMUTABLE`: true for the hold codes above.
  - `public.email_profile_for(p_user uuid, p_job uuid) RETURNS uuid`: the first-ranked qualifying profile.
  - `post_email_pending(u, j)` = `post_email_block(u, j) IS NULL OR email_block_is_hold(post_email_block(u, j))`, evaluated once.
  - `post_list_extras` and `post_details` gain `"emailReason" text`: the code for a qualified post role, else null. `emailPending` is unchanged in meaning.
  - Same-role and limit counting reads `email_sends` as in Global Constraints. The same-role facts of the candidate come from `email_role_facts` and `email_title_key`.

- [ ] **Step 1: Write the failing tests.** Use one fixture: a switched-on user (connection with `sendingSince`, `email_runtime` on with gate fields equal to the fixture extraction's) and a fresh, sure, qualified, emailable post role.
  - It returns null and `post_email_pending` is true.
  - Each code, made true on its own, is returned, and `post_email_pending` matches `email_block_is_hold`. Cover at least:
    - `blocked_address` with `Jobs+x@Acme.com` blocked against a post saying `jobs@acme.com`
    - `post_emailed` (sibling role sent)
    - `same_role` (sent 6 days ago to the same normalized address, title `Sr. Backend Eng` vs `Senior Backend Engineer`)
    - not `same_role` at 8 days
    - `address_today` (sent 23 h ago, another role)
    - `address_week` (5 sent within 7 days, none in 24 h)
    - `daily_cap` (cap 2, two sent in 24 h)
    - `too_old` (`postedAt` 3 days + 1 min ago; null `postedAt`)
    - `not_switched_on` (`firstSeenAt` 1 s before `sendingSince`)
    - `sending_off`, `paused`, `burst`, `no_gmail` (expired), `no_resume`
    - `missing_name` (blank name and the default template)
    - `old_extraction`
    - `webhook_sent`
  - A `failed` row with `maybeSent` counts toward `address_today`; one without doesn't.
  - Before switch-on, `post_list_extras` shows `emailPending = false, emailReason = 'not_switched_on'`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** the migration; ref, migrate, types.
- [ ] **Step 4: Run them and confirm they pass**, plus the existing post, webhook and activity db tests.
- [ ] **Step 5: Commit** `feat(db): post_email_block and the sending rules`

### Task 4: enqueue, claim, outcomes, settle webhooks

**Files:**

- Modify: `contract.prisma` (`webhook_deliveries`: `trigger` check adds `'emailed','not_emailed'`; new nullable `emailSendId uuid` FK to `email_sends`, `SET NULL`)
- Create: migration `<ts>_email_queue/`
- Test: `apps/db-tests/src/email-queue.db.spec.ts`

**Interfaces:**

- Produces (all `SECURITY DEFINER`, not granted to clients unless stated):
  - `email_enqueue_match(p_match_id uuid) RETURNS uuid`. It locks with `pg_advisory_xact_lock(hashtextextended('email:'||user||':'||postJob, 0))`. When `post_email_pending` holds, it inserts a pending `auto` row:
    - profile `email_profile_for`, address `post_role_contact_email`, facts from `email_role_facts`;
    - `dueAt = now()` when the block is null, else `now() + interval '1 minute'`;
    - `ON CONFLICT DO NOTHING`.
    - It returns the id or null.
  - `webhook_enqueue_match` is unchanged, so a held role still gets no webhook. The matcher (Task 9) calls `email_enqueue_match` right before it in the same transaction. `match_reviews_webhook` calls `email_enqueue_match` then `webhook_enqueue_match`, each in its own exception block that warns, so a review is never blocked.
  - `email_claim(p_id uuid, p_sending_on boolean) RETURNS TABLE(result text, reason text)`. It locks the user's `email_settings` row `FOR UPDATE` (inserting the default row when missing), then decides `result` as follows.

    | Situation                                        | `result`  | Row becomes                                                |
    | ------------------------------------------------ | --------- | ---------------------------------------------------------- |
    | Row not `pending` or not due                     | `none`    | unchanged                                                  |
    | Another row of the user `sending`                | `busy`    | unchanged                                                  |
    | `p_sending_on` false                             | `held`    | `dueAt + 1 min`                                            |
    | `auto` row: a never code from `post_email_block` | `skipped` | `skipped`, with `reason`; also call `email_settle_webhook` |
    | `auto` row: a hold code past freshness           | `skipped` | `skipped`, with `reason`; also call `email_settle_webhook` |
    | `auto` row: any other hold code                  | `held`    | `dueAt = now() + 1 min`                                    |
    | `hand` row: any `email_hand_block` code          | `skipped` | `skipped`, with the code                                   |
    | Burst guard trips (Global Constraints)           | `held`    | `email_settings` paused with `pausedReason = 'burst'`      |
    | Otherwise                                        | `sending` | `sending`, `attempts + 1`, `claimedAt = now()`             |

  - `email_record_sent(p_id, p_subject, p_body, p_filename, p_message_id, p_thread_id, p_reasons jsonb) RETURNS void`. In one transaction it:
    - stores the content and ids with `sentAt = now()` and `status = 'sent'`;
    - inserts `job_decisions (userId, jobId, status 'applied', source 'email')` `ON CONFLICT ("userId","jobId") DO NOTHING`;
    - calls `email_settle_webhook(p_id)`.
  - `email_record_failure(p_id, p_error text, p_retry_at timestamptz NULL) RETURNS void`. With `p_retry_at` the row goes back to `pending`, due then. Without it the row becomes `failed`, then `email_settle_webhook`.
  - `email_hold_no_gmail(p_id) RETURNS void`: back to `pending`, `attempts - 1`, `dueAt = now() + 1 min` (used on `invalid_grant`).
  - `email_settle_webhook(p_id) RETURNS uuid`. For `sent`, `hand` included: a `match` delivery with trigger `emailed`. For `skipped` (`auto` only, and not `rescued` or `group_decided`) or `failed`: trigger `not_emailed`. Gates: the user's webhook is on, `jobId`'s `firstSeenAt >= enabledSince`, and the same merge-root dedupe as `webhook_enqueue_match`. `emailSendId` is set and `matchId` is the row's match.
  - `email_recover_stuck() RETURNS int`: rows `sending` with `claimedAt < now() - 5 min` become `failed`, `maybeSent`, `lastError 'may have been sent, check Gmail'`, then `email_settle_webhook`.
  - `email_sweep_enqueue(p_limit int) RETURNS int`: for switched-on users, calls `email_enqueue_match` for qualified post-role matches whose post is under 3 days old and have no `email_sends` row for the post.
  - `email_sweep_settle() RETURNS int`: pending `auto` rows whose `post_email_block` is now a never code, or whose post is 3 days old, become `skipped` with the code (`too_old` for age), then `email_settle_webhook`.
  - `email_list_due(p_limit int) RETURNS SETOF uuid`: at most one row per user (oldest `dueAt`, then the oldest match `createdAt`, then `id`), oldest first.
  - `email_next_due(p_user uuid) RETURNS uuid`.

- [ ] **Step 1: Write the failing tests**
  - Two qualified roles of one post enqueued in one transaction leave one row; the second enqueue returns null.
  - A qualified match for a switched-on user creates a row and no webhook delivery. For a user not switched on it creates a webhook delivery and no row.
  - Claim, one test per row of the claim table: held (cap), skipped (blocked address added after enqueue), skipped `too_old`, busy, sending.
  - Burst: 10 sends in 24 h and an avg of 0 make the claim `held`, with the settings `paused` and `burst`. After Resume (`resumedAt` now) the next claim is `sending`.
  - `email_record_sent` makes the decision `applied`/`email` and an `emailed` delivery; the role leaves `post_list_extras` Email pending.
  - A rescue made after enqueue: the claim gives `skipped`/`rescued`, and no delivery.
  - `email_recover_stuck`: a 6-minute-old `sending` row becomes `failed`, `maybeSent`, with a `not_emailed` delivery. A second recover does nothing.
  - `email_sweep_settle` on a held row past 3 days gives `skipped`/`too_old` and exactly one `not_emailed` delivery, even when run twice.
  - `email_list_due` returns one row per user.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** the migration; ref, migrate, types.
- [ ] **Step 4: Run them and confirm they pass**, plus `post-*.db.spec.ts` and `webhook*.db.spec.ts`.
- [ ] **Step 5: Commit** `feat(db): email enqueue, claim, outcomes and settle webhooks`

### Task 5: hand send RPCs

**Files:**

- Create: migration `<ts>_email_hand_send/`
- Test: `apps/db-tests/src/email-hand-send.db.spec.ts`

**Interfaces:**

- Produces (granted to `authenticated`, `auth.uid()`):
  - `email_hand_options(p_job uuid) RETURNS jsonb`: `{ addresses: text[], title: text|null, profiles: [{id, label, hasResume}] }`.
    - `addresses` are the distinct addresses found in the post text (`normalized_jobs."descriptionText"` of the post job, matched with `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`), as written, in first-seen order.
    - `title` is Extract's role title when `p_job` is a role.
    - `profiles` are the user's published profiles in `profileOrder`.
    - The job must be the user's live rescue (role or post); otherwise it raises.
  - `email_hand_block(p_user, p_job, p_address, p_profile) RETURNS text`. The codes, in order:
    - `not_in_post` (the address isn't in the post text, compared normalized)
    - `sending_off`, `paused`, `burst`, `no_gmail`
    - `no_resume` (that profile)
    - `missing_name`, `missing_linkedin`
    - `blocked_author`, `blocked_address`
    - `same_role` (against `p_title`'s key)
    - `address_today`, `address_week`, `daily_cap`
    - `group_decided` (only a decision on this exact job)
  - `email_hand_send(p_job uuid, p_address text, p_title text, p_profile uuid) RETURNS jsonb`. It returns `{ ok: true, id, dueAt }`, or `{ ok: false, reason }` and inserts nothing.
    - `p_title` must be 1–200 characters after trim.
    - It also refuses when a `pending`/`sending`/`sent` row exists for the post (`post_emailed`).
    - The row is `source 'hand'`, `dueAt now() + 30 s`, with `matchId` the user's match on `p_job` if any.
  - `email_hand_cancel(p_id uuid) RETURNS boolean`: own `pending` `hand` row to `cancelled`; true when it changed.

- [ ] **Step 1: Write the failing tests.** Cover:
  - options for a rescued role and for a Junk-rescued post with two addresses;
  - an error for a non-rescued job;
  - `not_in_post`;
  - `address_today`;
  - a successful send due about 30 s later;
  - cancel while pending (true), and cancel after `sending` (false);
  - user B cancelling A's row (false).
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement**; ref, migrate, types.
- [ ] **Step 4: Run them and confirm they pass.**
- [ ] **Step 5: Commit** `feat(db): hand send on a rescued post`, then open PR 1. The body lists the post-merge check: on dev, `post_list_extras` shows no Email pending and the reason `not_switched_on`.

---

## PR 2: engine sending (branch `feat/send-email-engine`, from main after PR 1)

### Task 6: the eval gate key

**Files:**

- Create: `apps/xjobs/src/modules/processor/services/email-gate.ts`, exported from the processor index
- Modify: `apps/xjobs/src/scripts/processor-eval.ts` (posts mode: when `report.pass`, print `EMAIL_SENDING_KEY=<key>` for the generator model it ran)
- Test: `apps/xjobs/src/modules/processor/services/email-gate.spec.ts`

**Interfaces:**

- Produces:
  - `emailGateKey(extractionModel: string): string`
  - `emailGateFields(extractionModel: string): { promptHash: string; schemaVersion: number; model: string }`

- [ ] **Step 1: Write the failing test.** The key is 16 hex characters and stable for the same inputs, and changes when the model string changes. `emailGateFields(m).promptHash === postKeyPromptHash()`.
- [ ] **Step 2: Run it and confirm it fails.**
- [ ] **Step 3: Implement**, then the eval print (only on pass; on fail print `EMAIL_SENDING_KEY not printed: bars failed`).
- [ ] **Step 4: Run it and confirm it passes**: `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor/services/email-gate`.
- [ ] **Step 5: Commit** `feat(processor): email gate key, printed by a passing post eval`

### Task 7: Gmail send client and connection hygiene

**Files:**

- Modify: `apps/xjobs/src/modules/gmail/google/google-oauth.client.ts` (`refreshAccessToken`)
- Create: `apps/xjobs/src/modules/gmail/google/gmail-send.client.ts`, `apps/xjobs/src/modules/gmail/google/mime.ts`
- Modify: `apps/xjobs/src/modules/gmail/services/gmail-connection.service.ts` (`finish`: revoke the old token first when the new address differs; log granted scope names on connect and refusal)
- Test: `google-oauth.client.spec.ts`, `gmail-send.client.spec.ts`, `mime.spec.ts`, `gmail-connection.service.spec.ts`

**Interfaces:**

- Produces:
  - `refreshAccessToken(refreshToken: string): Promise<{ ok: true; accessToken: string; expiresAt: Date } | { ok: false; kind: 'invalid_grant' | 'transient' | 'refused'; status: number | null }>`
  - `buildMime(m: { from: string; to: string; subject: string; body: string; attachment: { filename: string; content: Buffer } }): string`:
    - CRLF line endings, `MIME-Version: 1.0`, `multipart/mixed`;
    - the text part is `text/plain; charset=UTF-8` in base64;
    - the PDF part is `application/pdf`, base64 wrapped at 76 characters, with `Content-Disposition: attachment; filename*=UTF-8''<percent-encoded>`;
    - a subject that isn't ASCII uses RFC 2047 `=?UTF-8?B?…?=`;
    - CR or LF in a header value throws.
  - `GmailSendClient.send(accessToken: string, raw: string): Promise<{ ok: true; messageId: string; threadId: string } | { ok: false; kind: 'invalid_grant' | 'transient' | 'permanent'; status: number | null }>`
    - It calls `POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send` with `{ raw: base64url(raw) }`.
    - 401 → `invalid_grant`; 429, 5xx or a network error → `transient`; any other 4xx → `permanent`.
    - It uses `GOOGLE_FETCH` and a 20 s timeout.
  - `GmailAccessTokens.get(userId): Promise<RefreshResult>`: an in-memory cache until `expiresAt − 60 s`. On `invalid_grant` it calls `markRevoked` and drops the cache entry.

- [ ] **Step 1: Write the failing tests**
  - `buildMime` with the subject `Application to Développeur` encodes it.
  - A body containing `é` round-trips through base64 decoding.
  - A filename `CV Jean-Pierre.pdf` gets `filename*`.
  - A header with `\n` throws.
  - The send client maps 200 to ids, and 401, 429, 503, 400 and a fetch rejection to their kinds.
  - Refresh `invalid_grant` gives `ok:false, kind:'invalid_grant'`.
  - `finish` with a different address revokes the stored token before the upsert; with the same address it doesn't.
  - The logs from `finish` include scope names and no token.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**: `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/gmail`.
- [ ] **Step 5: Commit** `feat(gmail): token refresh, MIME and the send call`

### Task 8: email module — repository and the one send

**Files:**

- Create: `apps/xjobs/src/modules/email/` with:
  - `email.module.ts`, `index.ts`, `README.md` (flow, rules and code map, like the webhooks README)
  - `config/email.config.ts` (`EMAIL_CONFIG`: retry delays `[60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]`, `stuckSendingMs 300_000`, `sweep.everyMs 60_000`, `sweep.limit 200`, `handRetryWindowMs 86_400_000`)
  - `repositories/email-sends.repository.ts` plus `testing/memory-email-sends.repository.ts`
  - `services/email-send.service.ts`
  - `services/email-gate.service.ts`
- Modify: `apps/xjobs/src/config` (env `EMAIL_SENDING_KEY`, optional)
- Test: `services/email-send.service.spec.ts`, `services/email-gate.service.spec.ts`, `repositories/email-sends.postgres.spec.ts`

**Interfaces:**

- Consumes:
  - Task 4's SQL functions.
  - Task 7's `GmailAccessTokens`, `GmailSendClient` and `buildMime`.
  - `StorageService.download` (bucket `RESUMES_BUCKET`).
  - `@xjobs/email` (`renderTemplate`, `validateTemplate`, `DEFAULT_TEMPLATE`).
  - Task 6's `emailGateKey`.
- Produces:
  - `EmailGateService.on(): boolean` (env key equals `emailGateKey(config.extractionModel)`) and `EmailGateService.sync(): Promise<void>`. `sync` writes `email_runtime` (`sendingOn`, the gate fields, and `firstOnAt = COALESCE(firstOnAt, now())` when on). It also sets `gmail_connections."sendingSince" = now()` where it is null, `status = 'connected'`, and runtime on.
  - `EmailSendsRepository`:
    - `claim(id, sendingOn): Promise<{ result: 'none'|'busy'|'held'|'skipped'|'sending'; reason: string|null }>`
    - `loadForSend(id): Promise<SendInput|null>`
    - `recordSent(id, sent: SentContent)`, `recordFailure(id, error, retryAt: Date|null)`, `holdNoGmail(id)`
    - `recoverStuck()`, `sweepEnqueue(limit)`, `sweepSettle()`, `listDue(limit)`, `nextDue(userId)`
  - `SendInput`: `{ id, userId, source, toAddress, roleTitle, attempts, firstDueAt, postedAt: Date|null, from: string, refreshTokenCiphertext, template: Template, values: { name, linkedin }, resume: { key, filename }|null, matchReasons: unknown }`
  - `EmailSendService.send(id): Promise<{ result: 'sent'|'retry'|'failed'|'skipped'|'held'|'busy'|'gone'|'none'; userId: string|null }>`:
    1. Claim with `gate.on()`.
    2. `loadForSend`, then render and `validateTemplate`. An invalid template fails the row with `template invalid`.
    3. Download the resume, refresh the token, build the MIME and send.
    4. Record the outcome. A retry is scheduled only when its time is before `postedAt + 3 d` (auto) or `firstDueAt + 24 h` (hand), else `failed`.
    5. An engine error after the claim uses `recordFailure` with a retry in 1 min and does not count it as a Gmail failure.
  - The sent content stored is the rendered subject and body exactly as put in the MIME.

- [ ] **Step 1: Write the failing tests** (service with the memory repository and fake clients)
  - A happy path records `sent` with ids, subject and body. The subject is `Application to Senior Backend Engineer` from `DEFAULT_TEMPLATE`.
  - Gate off gives `held`, with no Gmail call.
  - 503 then 200 gives `retry`, then `sent`.
  - 400 gives `failed`.
  - `invalid_grant` gives `held` via `holdNoGmail`, with the connection marked revoked.
  - A retry that would land past `postedAt + 3 d` gives `failed`.
  - A missing resume object gives `failed` with `resume missing`.
  - A thrown repository write after the send is caught: the row stays `sending`, so recovery marks it `maybeSent` (assert no second Gmail call).
  - `EmailGateService.sync` sets `sendingSince` only once, across two syncs.
  - Postgres spec: claim, record and recover against the real functions (scratch container).
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**: `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email`.
- [ ] **Step 5: Commit** `feat(email): one send, gate and repository`

### Task 9: email queue, worker, sweep and match hook

**Files:**

- Create: `apps/xjobs/src/infrastructure/jobs/steps/email/` (`queue.service.ts` with `EMAIL_QUEUE = 'email'`, `EMAIL_SEND_JOB = 'send'`, `EMAIL_SWEEP_JOB = 'sweep'`; `processor.ts` with `processEmailJob`; `index.ts`) and `apps/xjobs/src/infrastructure/worker/email.service.ts` (`EmailWorkerService`, concurrency 2)
- Modify:
  - `worker.module.ts`, `worker.service.ts` (role `'email'`, also started by `all`), `scheduler.ts` (`syncEmailSweepScheduler`, only with `RUN_SCHEDULES`)
  - `apps/xjobs/package.json` (target `worker-email`, `WORKER_ROLE=email`)
  - `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (for each stored qualified match, `SELECT email_enqueue_match(id)` before `webhook_enqueue_match`, in the same transaction; collect the non-null ids as `emailIds`)
  - `apps/xjobs/src/infrastructure/jobs/steps/match/processor.ts` (enqueue `emailIds` on the email queue; a failure is logged and the sweep covers it)
  - `CLAUDE.md` Commands (`npx nx worker-email xjobs`; worker-all list)
- Test: `steps/email/processor.spec.ts`, `queue.service.spec.ts`, `worker/tests/email-worker.spec.ts`, `worker/tests/all-worker*.spec.ts`

**Interfaces:**

- Produces:
  - `processEmailJob(job, deps)`:
    - `send`: `service.send(id)`; after `sent`, `retry`, `failed` or `skipped`, queue `nextDue(userId)`.
    - `sweep`: `gate.sync()`, `recoverStuck()`, `sweepSettle()`, `sweepEnqueue(200)`, then `listDue(200)` and enqueue each id.
    - The BullMQ job id is the email id, with one BullMQ attempt.
  - Matcher `store` returns `{ deliveryIds, emailIds }`.

- [ ] **Step 1: Write the failing tests.**
  - The processor calls the sweep steps in that order.
  - It chains `nextDue` after a send.
  - The worker registers the sweep only with `XJOBS_RUN_SCHEDULES=1`.
  - `worker-all` starts the email worker.
  - The match step enqueues `emailIds`.
  - The kill switch turned off between enqueue and send (the gate fake flips to off) gives `held` and no Gmail call (Review Focus 3).
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, plus `npx nx run-many -t lint test typecheck -p xjobs` with `NX_NO_CLOUD=true`.
- [ ] **Step 5: Commit** `feat(email): queue, worker and sweep`

### Task 10: webhook payloads for settled emails

**Files:**

- Modify: `apps/xjobs/src/modules/webhooks/payload/build.ts`, `repositories/webhooks.repository.ts` (`loadPayloadInput` reads the `email_sends` row through `emailSendId`; an `emailed` or `not_emailed` row is never skipped for a missing or non-qualified match), the memory fake
- Modify: `docs/webhooks.md`, `apps/xjobs/src/modules/webhooks/README.md`
- Test: `payload/build.spec.ts`, `services/delivery.service.spec.ts`

**Interfaces:**

- Produces:
  - Event `post.applied` for trigger `emailed`. The body is the version 1 shape with `trigger: 'emailed'` and `email: { address, sentAt, source: 'auto'|'hand', threadId }`, and `match` is `null` when the row has no match (a Junk hand send).
  - Trigger `not_emailed` sends `match.qualified` with `post.notEmailed: { reason }` (the block code, `failed`, or `may_have_been_sent`).
  - Every other payload gains `email: null` and `post.notEmailed: null`.
  - The `X-10xjobs-Event` header carries the event.

- [ ] **Step 1: Write the failing tests.** Check both payload shapes, the event header, and that a `not_emailed` row whose match was re-decided is still sent.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement**, and update `docs/webhooks.md`: the post rules ("settles when the email is sent or can't be"), the event list, the new fields, and the version 1 additive note.
- [ ] **Step 4: Run them and confirm they pass.**
- [ ] **Step 5: Commit** `feat(webhooks): post.applied and not-emailed reasons`

### Task 11: sending status for the banner

**Files:**

- Modify: `apps/xjobs/src/modules/gmail/services/sending-status.service.ts`, `repositories/sending-status.repository.ts`, `dto/`, `libs/engine-client/src/client.ts` (`SendingStatusView`)
- Test: `sending-status.service.spec.ts`, `sending.controller.spec.ts`

**Interfaces:**

- Produces: `SendingStatus` gains these fields.
  - `sendingOn: boolean` (from `EmailGateService.on()`)
  - `burst: { last24h: number; usualDaily: number } | null` (set when `pausedReason = 'burst'`; `usualDaily` is the 7-day average rounded up)
  - `noResume: Array<{ profileId: string; label: string }>`: published profiles without a resume that are first-ranked for a currently held row
  - The `missing` lookup reads the primary LinkedIn row first, else the oldest.

- [ ] **Step 1: Write the failing tests** for each new field.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.** Update `apps/xjobs/src/modules/gmail/README.md` and `.env.example` (`EMAIL_SENDING_KEY`, with how to get it).
- [ ] **Step 4: Run them and confirm they pass**, plus `npx nx run-many -t lint test build typecheck`.
- [ ] **Step 5: Commit** `feat(gmail): kill switch and burst numbers in the sending status`, then open PR 2. The body says the kill switch stays unset until the rollout.

---

## PR 3: web views (branch `feat/send-email-views`, from main after PR 2)

### Task 12: why a post isn't emailed

**Files:**

- Create: `apps/web/src/lib/posts/email-reason.ts`
- Modify: `apps/web/src/lib/posts/load.ts`, `apps/web/src/components/posts/post-row.tsx`, `post-detail.tsx`
- Test: `apps/web/src/lib/posts/email-reason.spec.ts`, `post-section.spec.tsx`

**Interfaces:**

- Produces: `emailReasonText(code: string, ctx: { sentOn?: string; profileLabel?: string }): string | null`.

  | Code                                                                | Text                                                                                                  |
  | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
  | `not_switched_on`                                                   | "Not emailing yet: connect Gmail" ("Sending is off for everyone" while `sendingOn` has never been on) |
  | `too_old`                                                           | "Too old to email"                                                                                    |
  | `address_today`                                                     | "Address already emailed today"                                                                       |
  | `address_week`                                                      | "Address emailed 5 times this week"                                                                   |
  | `same_role`                                                         | "Same role emailed to this address on {sentOn}"                                                       |
  | `daily_cap`                                                         | "Daily email limit reached"                                                                           |
  | `sending_off`                                                       | "Sending is off for everyone"                                                                         |
  | `paused`                                                            | "Sending paused"                                                                                      |
  | `burst`                                                             | "Sending paused itself"                                                                               |
  | `no_gmail`                                                          | "Gmail disconnected"                                                                                  |
  | `no_resume`                                                         | "{profileLabel} has no resume"                                                                        |
  | `missing_name`, `missing_linkedin`                                  | "Add your name" / "Add your LinkedIn link"                                                            |
  | `blocked_author`                                                    | "Author blocked"                                                                                      |
  | `blocked_address`                                                   | "Address blocked"                                                                                     |
  | `post_emailed`                                                      | "Another role of this post was emailed"                                                               |
  | `webhook_sent`                                                      | "Sent to your webhook"                                                                                |
  | `old_extraction`                                                    | "Read by an older version; not emailed"                                                               |
  | `not_sure`, `not_qualified`, `no_email`, `rescued`, `group_decided` | `null` (the existing UI already says why)                                                             |

  Hold codes show under the Email pending badge as "Waiting: …".

- [ ] **Step 1: Write the failing tests.** Every code maps; the badge shows "Waiting: Daily email limit reached" for `daily_cap`; a `too_old` row shows the text in Matches.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** following `apps/web/DESIGN.md`.
- [ ] **Step 4: Run them and confirm they pass**: `npx nx test web`.
- [ ] **Step 5: Commit** `feat(web): why a post isn't emailed`

### Task 13: emails in Applications

**Files:**

- Create: `apps/web/src/lib/applications/emails.ts`, `apps/web/src/components/applications/email-record.tsx`
- Modify: `apps/web/src/app/(app)/applications/page.tsx`, `applications-view.tsx`, `decision-row.tsx`
- Test: `emails.spec.ts`, `applications-view.spec.tsx`

**Interfaces:**

- Produces:
  - `loadEmails(supabase): Promise<Map<jobId, EmailRecord>>` from `email_sends` (status `sent` or `failed` with `maybeSent`).
  - `EmailRecord = { source, toAddress, sentAt, subject, body, attachmentFilename, threadId, fromAddress, maybeSent }`.
  - `gmailThreadUrl(fromAddress, threadId): string` is `https://mail.google.com/mail/?authuser=${encodeURIComponent(fromAddress)}#all/${threadId}`. Verify by hand on dev that it opens the thread. If it doesn't, drop the link (the spec allows ids only) and note it in the PR.

- [ ] **Step 1: Write the failing tests**
  - A sent row shows "Emailed" or "Sent by hand", the address, the time, the subject and body, and "Open in Gmail".
  - A `maybeSent` row shows "May have been sent, check Gmail".
  - "Never email this address" inserts into `blocked_addresses` (the existing action from part 1) and then shows "Blocked".
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass.**
- [ ] **Step 5: Commit** `feat(web): emailed applications`

### Task 14: banner states

**Files:**

- Modify: `apps/web/src/lib/sending/banner.ts`
- Test: `apps/web/src/lib/sending/banner.spec.ts`

**Interfaces:**

- Consumes: Task 11's `sendingOn`, `burst` and `noResume`.

- [ ] **Step 1: Write the failing tests.** The order is: Gmail states, then sending off, then burst, then user pause, then no resume, then missing name or LinkedIn.
  - `sendingOn: false` with Gmail connected gives "Sending is off for everyone." with no action.
  - The burst text is "Sending paused itself: 11 emails today against a usual 3. Check Applications, then resume."
  - `noResume` gives "Backend engineer has no resume." linking to that profile.
  - `none` Gmail still gives null.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, plus `npx nx run-many -t lint test build typecheck -p web`.
- [ ] **Step 5: Commit** `feat(web): sending banner for the kill switch, burst and resume`, then open PR 3.

---

## PR 4: hand send (branch `feat/send-email-hand`, from main after PR 3)

### Task 15: "Also email" on the rescue confirmation

**Files:**

- Modify: `apps/web/src/components/posts/rescue-dialog.tsx`, `apps/web/src/app/(app)/actions.ts` (`handSendAction`, `cancelHandSendAction`), `apps/web/src/lib/posts/` (new `hand-send.ts` calling the Task 5 RPCs)
- Test: `apps/web/src/lib/posts/hand-send.spec.ts`, `rescue-dialog.spec.tsx`

**Interfaces:**

- Consumes: `email_hand_options`, `email_hand_send`, `email_hand_cancel`, `emailReasonText` (Task 12, for refusals, plus `not_in_post` → "That address isn't in the post"), and `renderTemplate` for the preview.
- Produces:
  - `handSendAction(input: { jobId; address; title; profileId }): Promise<{ ok: true; id; dueAt } | { ok: false; reason: string }>`
  - `cancelHandSendAction(id): Promise<boolean>`

- [ ] **Step 1: Write the failing tests.**
  - The option is hidden when `addresses` is empty.
  - With two addresses the user must pick one.
  - The title is prefilled from Extract and is editable only when null.
  - The profile picker shows only with several profiles.
  - The preview renders the chosen profile's template.
  - Confirm runs the rescue then `handSendAction`. On ok a toast reads "Emailing jobs@acme.com in 30s · Undo", and Undo calls cancel and shows "Email cancelled". A refusal (for example `address_today`) shows its text in the dialog and queues nothing.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement** with `components/ui` only (DESIGN.md).
- [ ] **Step 4: Run them and confirm they pass**, plus `npx nx run-many -t lint test build typecheck`.
- [ ] **Step 5: Commit** `feat(web): email a rescued post by hand, with undo`, then open PR 4. The body includes the roadmap update: mark part 2 built in `docs/roadmap/phase-4-social-posts/05-send-email.md`.

---

## Rollout (after PR 4 merges and deploys to dev; the owner runs the paid and env steps)

1. The owner reconnects Gmail if it is within 2 days of expiry (current expiry 2026-12-07).
2. The owner runs `pnpm --filter @xjobs/xjobs processor:eval -- --posts` (about $3). Only a passing run prints `EMAIL_SENDING_KEY=…`.
3. The owner sets that value in the hosted engine's env and restarts the email worker.
4. Read-only checks (supabase-dev MCP; never select `refreshTokenCiphertext`):
   - `email_runtime.sendingOn` is true and `firstOnAt` is set within a sweep.
   - The owner's `gmail_connections."sendingSince"` is set.
   - Within a day, the first `email_sends` rows: `status`, `reason` and `sentAt`, with no subject or body in the logs.
5. The owner opens one sent email in Gmail and checks the subject, body, attachment and that the "Open in Gmail" link works.
6. Before any later prompt, schema or model change ships, nothing extra is needed: the key stops matching and sending goes off until a new passing eval.
