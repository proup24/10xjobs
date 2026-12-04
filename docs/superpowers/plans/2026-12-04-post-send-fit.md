# Post Send Fit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Email a post role automatically only when, for the profile the email uses, the location check passes and the top-importance stack unit is covered; let the user email the rest by hand from the Posts page without a rescue.

**Architecture:** One pure SQL function reads a match row's stored `checks` and answers the fit code. `email_profile_fit` ranks the qualified profiles by fit, then by today's order, and returns the profile with its fit. `email_profile_for` and `post_email_block` both read it, so they always agree. A second migration opens the three rescue-only hand-send gates to fit-blocked roles. The web app words the two codes and adds an "Email by hand" dialog built from the rescue dialog's email part.

**Tech Stack:** Postgres plpgsql in Prisma Next raw-SQL migrations, db-tests (Vitest + `pg`), Next.js App Router + React Query, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-post-send-fit-design.md`

## Global Constraints

- Codes: `location_unconfirmed`, `lead_stack_uncovered`. Never holds: `email_block_is_hold` and `EMAIL_HOLD_CODES` stay unchanged.
- Location is tested before stack.
- Location fits when the check with `rule = 'location'` has `outcome = 'pass'`.
- Stack fits when the check with `rule = 'stack'` has `outcome = 'pass'`, its `detail.units` is a non-empty array, and every unit whose `importance` equals the highest `importance` has a non-null `mastery`. A `units` value that is missing or not an array means uncovered. A `checks` value that is not an array means both checks are missing, so the code is `location_unconfirmed`.
- A settled review counts for its rule only. When `m.outcome = 'review'` and the user's live choice is `qualified` (the `d.choice` that `email_profile_for` already computes), `m."reviewRule"` is waived: `location` skips the location test, and `stack` skips the whole stack test, lead technology included. Any other `reviewRule` waives nothing.
- Order in `post_email_block`: the fit code is returned right after the `email_settled` rule and before `webhook_sent`.
- Profile choice: among qualified profiles that may act, fitting ones first, then `array_position(s."profileOrder", pr.id) NULLS LAST, pr."createdAt", pr.id`.
- A hand send is allowed (`email_hand_send`, `email_hand_options`) when the role is rescued, or rescuable (options only, as today), or fit-blocked: `email_profile_fit` returns a row whose fit is not null.
- The hand claim (`email_claim`, hand branch) goes ahead when the role is rescued or `email_profile_for` is not null. Otherwise the row is skipped: `not_rescued` when the user has an undone rescue of the job (`post_rescues` row with `"undoneAt" IS NOT NULL`), else `not_qualified`.
- Copy:
  - `location_unconfirmed` → `Not emailed automatically: the location isn't confirmed for you`
  - `lead_stack_uncovered` → `Not emailed automatically: its main technology isn't in your skills`
  - `email_settled` on a skipped row with either reason → those same words.
  - A skipped hand row with `not_qualified` → `Not sent: it is no longer a match`
  - A hand refusal with `not_qualified` → `This role is no longer a match`
  - Button: `Email by hand`. Dialog title: `Email this role`.
- Migrations: create with `pnpm --filter @xjobs/database exec prisma migration new --name <name>`, use one same-hash `rawSql` with `operationClass: 'data'`, and add its invariant to `refs/db.json` while keeping every earlier one. Each function is its latest definition copied verbatim plus the stated change, and a header comment names the source migration. Never edit an existing migration. Regenerate `libs/database/src/supabase/database.types.ts`. Every new function: `SET search_path TO ''`, `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated` (engine-only).
- Work in the worktree `.worktrees/post-send-fit-plan` (branch `docs/post-send-fit-plan`, holding the spec update and this plan). Never switch the main checkout. Implementation goes on a new branch `feat/post-send-fit` in its own worktree off `main`, after the plan PR merges.

## Review Focus

1. **Tied top units, one uncovered.** `[{importance: 5, mastery: 8}, {importance: 5, mastery: null}, {importance: 3, mastery: 9}]` must give `lead_stack_uncovered`, not a pass because one top unit is covered. Tested in Task 1.
2. **Two qualified profiles, only the second fits.** The role is emailed, and the claim stamps the second profile's `profileId` and `matchId`. Tested in Task 1.
3. **A row pending at deploy.** It is skipped with the fit reason and its `not_emailed` webhook settles. Its code then becomes `email_settled`, yet the page still shows the fit wording and the hand send still works. Tested in Tasks 1, 2 and 3.
4. **Review on location, then the user's `qualified`, with the stack failing the lead test.** Gives `lead_stack_uncovered`: only the reviewed rule is waived. Tested in Task 1.
5. **A hand row whose role stops matching.** If the role is rejected in the 30 seconds before the claim, the row is skipped `not_qualified`. An undone rescue still gives `not_rescued`. Tested in Task 2.

---

### Task 1: The fit rule in SQL

**Files:**

- Create: `libs/database/src/migrations/app/<ts>_post_send_fit/` (via `prisma migration new --name post_send_fit`)
- Modify: `libs/database/src/migrations/app/refs/db.json` (append `post-send-fit-functions`), `libs/database/src/supabase/database.types.ts` (regenerated; expect no change, since every new function is engine-only)
- Modify: `apps/db-tests/src/support/email-fixtures.ts` (export `SEND_FIT_CHECKS`; `seedEmailable` passes it to `seedMatchOn`)
- Test: `apps/db-tests/src/post-email-block.db.spec.ts`, `apps/db-tests/src/email-queue.db.spec.ts`

**Interfaces:**

- Produces (SQL, engine-only):
  - `email_send_fit(p_checks jsonb, p_reviewed_rule text) RETURNS text`: `LANGUAGE sql IMMUTABLE`. Returns null when the checks fit, else `'location_unconfirmed'` or `'lead_stack_uncovered'`, per Global Constraints.
  - `email_profile_fit(p_user uuid, p_job uuid) RETURNS TABLE("profileId" uuid, fit text)`: at most one row. It is `email_profile_for`'s latest query (`20261130T0918_channel_switch_gates`) with `fit := email_send_fit(m.checks, CASE WHEN m.outcome = 'review' AND d.choice = 'qualified' THEN m."reviewRule" END)`, ordered `fit IS NOT NULL` first, then today's order.
  - `email_profile_for(p_user uuid, p_job uuid) RETURNS uuid`: same signature, now `SELECT "profileId" FROM email_profile_fit(p_user, p_job)`.
  - `post_email_block`: copied from `20261202T1611_drop_burst_guard`. Rule 2 reads `email_profile_fit` into `v_profile, v_fit`. After the `email_settled` block it adds `IF v_fit IS NOT NULL THEN RETURN v_fit; END IF;`.
- Produces (db-tests): `export const SEND_FIT_CHECKS` is a `checks` array with a `location` check (`outcome: 'pass'`) and a `stack` check (`outcome: 'pass'`, `detail.units: [{ unit: 'typescript', importance: 5, mastery: 8 }]`), each with the full `Check` fields (`jobValue`, `profileValue`, `reason`, `unsure: false`, `unsureField: null`).

- [ ] **Step 1: Write the failing tests.** In `post-email-block.db.spec.ts`, add a `describe('send fit')` using `seedEmailable` and `withSendingOn`, and rewrite the match's `checks` with `UPDATE job_matches` built from `SEND_FIT_CHECKS`:
  - `seedEmailable` as is → `post_email_block` null (proves the fixture fits).
  - The location outcome is `unknown`, then `fail` → `location_unconfirmed`. Both checks bad → `location_unconfirmed`. `checks = '{}'` → `location_unconfirmed`.
  - The stack outcome is `fail` → `lead_stack_uncovered`. A stack `pass` with no `units` key → `lead_stack_uncovered`.
  - Units `[{5, 8}, {5, null}, {3, 9}]` → `lead_stack_uncovered`. Units `[{5, 8}, {3, null}]` → null.
  - Review waiver: match `outcome: 'review'`, `review: { rule: 'location', field: 'openings' }`, a `match_reviews` row choosing `qualified` (as the existing `email_profile_for` review tests seed one), location `fail` → null. The same with the stack failing the lead test → `lead_stack_uncovered`. With `review.rule: 'stack'`, the stack `unknown` and the location passing → null.
  - Order: a fit-failing role with a `job_decisions` row → `group_decided`. With its own `skipped` row → `email_settled`. Posted 4 days ago → `location_unconfirmed` (fit wins over `too_old`).
  - `email_block_is_hold('location_unconfirmed')` and `email_block_is_hold('lead_stack_uncovered')` are false.
  - In the existing `describe('email_profile_for')`, add: two published profiles, both qualified. The first-ranked one fails location, the second fits → `email_profile_for` is the second and `post_email_block` is null. When neither fits → the first, and `location_unconfirmed`.
  - In `email-queue.db.spec.ts`, add three tests:
    - A pending automatic row whose match is rewritten to fail location: `email_sweep_settle()` makes it `skipped` with reason `location_unconfirmed` and one `not_emailed` webhook delivery, as the existing never-code settle test asserts.
    - For the two-profile case, `email_claim` stamps the fitting profile's `profileId` and `matchId`.
    - `email_send_fit`, `email_profile_fit` and `email_profile_for` are not callable by a signed-in user (extend the existing function-grant list).
- [ ] **Step 2: Run them and see them fail.** Run `pnpm db:test`. Expected: the new tests FAIL (`function email_send_fit does not exist` / null instead of a code). Every existing test passes.
- [ ] **Step 3: Write the migration** (one `rawSql`, `invariantId: 'post-send-fit-functions'`, executing in this order: `email_send_fit`, `email_profile_fit`, `email_profile_for`, `post_email_block`). Self-emit it with `node <package>/migration.ts`, append the invariant to `refs/db.json`, then run `pnpm db:migrate` locally and on `processor_test`. Regenerate the types with `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`.
- [ ] **Step 4: Make `seedEmailable` fit.** Pass `checks: SEND_FIT_CHECKS` to its `seedMatchOn`. Then run `pnpm db:test`, plus the engine PostgreSQL specs that seed qualified post-role matches: `PROCESSOR_TEST_DATABASE_URL=... npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email src/modules/webhooks src/modules/activity src/modules/gmail`. A test that expected a post role to be sendable with `checks` `{}` now gets `location_unconfirmed`: give its match `SEND_FIT_CHECKS` (engine specs inline the same JSON). Never loosen an assertion. Expected: all PASS.
- [ ] **Step 5: Prove the migration applied.** `SELECT pg_get_functiondef('public.post_email_block(uuid,uuid)'::regprocedure)` on the local DB contains `v_fit`.
- [ ] **Step 6: Commit** `feat(database): post send fit, email a post role only when location and lead tech fit`

---

### Task 2: Hand send for a fit-blocked role in SQL

**Files:**

- Create: `libs/database/src/migrations/app/<ts>_post_send_fit_hand/` (`--name post_send_fit_hand`)
- Modify: `refs/db.json` (append `post-send-fit-hand-functions`), `database.types.ts` (regenerated)
- Test: `apps/db-tests/src/email-hand-send.db.spec.ts`

**Interfaces:**

- Consumes: `email_profile_fit`, `email_profile_for` (Task 1).
- Produces (SQL):
  - `email_hand_fit_blocked(p_user uuid, p_job uuid) RETURNS boolean`: engine-only. `EXISTS (SELECT 1 FROM email_profile_fit(p_user, p_job) f WHERE f.fit IS NOT NULL)`.
  - `email_hand_options(p_job uuid)` (from `20261201T0843_email_template_languages`): the gate becomes `email_hand_rescued OR post_rescuable OR email_hand_fit_blocked`.
  - `email_hand_send(...)` (from `20261202T1611_drop_burst_guard`): the first gate becomes `NOT (email_hand_rescued(v_user, p_job) OR email_hand_fit_blocked(v_user, p_job))`. The reason stays `'not_rescued'`.
  - `email_claim(uuid, boolean)` (from `20261202T1611_drop_burst_guard`): the hand branch goes ahead when `email_hand_rescued(...) OR email_profile_for(...) IS NOT NULL`. Otherwise it skips the row with `v_code := CASE WHEN EXISTS (undone rescue of the job by the user) THEN 'not_rescued' ELSE 'not_qualified' END`, and the rest of that block is unchanged.

- [ ] **Step 1: Write the failing tests** in `email-hand-send.db.spec.ts` (reuse its fixtures; a fit-blocked role is `seedEmailable` with the location check rewritten to `unknown`, and no rescue):
  - `email_hand_options` as the user returns the addresses and profiles.
  - `email_hand_send` returns `ok: true`, and the row is `source = 'hand'`, `pending`, due in 30 s.
  - The same after the role's automatic row was skipped `location_unconfirmed` (the deploy case): `ok: true`.
  - A fitting qualified role that is not rescued: `email_hand_options` raises, and `email_hand_send` returns `not_rescued`.
  - A fit-blocked role with a `job_decisions` row: `email_hand_send` returns `group_decided` (from `email_hand_block`).
  - The claim of that hand row with sending on → `sending`.
  - Its match rewritten to `rejected` before the claim → `skipped`, reason `not_qualified`.
  - A rescued role's hand row whose rescue was undone → still `not_rescued`.
- [ ] **Step 2: Run** `pnpm db:test`. Expected: the new tests FAIL.
- [ ] **Step 3: Write the migration** (one `rawSql`, `invariantId: 'post-send-fit-hand-functions'`, the four functions in the order above), then emit it, migrate locally and on `processor_test`, and regenerate the types, as in Task 1.
- [ ] **Step 4: Run** `pnpm db:test`. Expected: all PASS. Check `pg_get_functiondef('public.email_claim(uuid,boolean)'::regprocedure)` contains `not_qualified`.
- [ ] **Step 5: Commit** `feat(database): hand send a post role the send fit holds back`

---

### Task 3: The words

**Files:**

- Modify: `apps/web/src/lib/posts/email-reason.ts`, `apps/web/src/lib/posts/hand-send.ts`
- Test: `apps/web/src/lib/posts/email-reason.spec.ts`, `apps/web/src/lib/posts/hand-send.spec.ts`

**Interfaces:**

- Produces:
  - `export const FIT_CODES = ['location_unconfirmed', 'lead_stack_uncovered'] as const`; `export type FitCode = (typeof FIT_CODES)[number]`
  - `export function fitBlock(code: string | null | undefined, settled?: EmailReasonContext['settled']): FitCode | null`: returns the code when it is a fit code. When `code === 'email_settled'` and `settled` is `skipped` with a fit-code `reason`, returns that reason. Otherwise null.
  - `emailReasonText` maps the two codes to the Global Constraints words (in `FIXED`). Its `email_settled` skipped case returns the same words when `s.reason` is a fit code.
  - `HAND_REASONS.not_qualified = 'This role is no longer a match'`. `handEmailText` on a skipped row with reason `not_qualified` returns `Not sent: it is no longer a match`.

- [ ] **Step 1: Write the failing tests:**
  - `emailReasonText('location_unconfirmed')` and `emailReasonText('lead_stack_uncovered')` → their words.
  - `emailReasonText('email_settled', { settled: { status: 'skipped', maybeSent: false, reason: 'lead_stack_uncovered' } })` → the stack words. With `reason: 'too_old'` → `Not emailed`.
  - `waitingText('location_unconfirmed', {})` → null (not a hold).
  - `fitBlock`:
    - `fitBlock('lead_stack_uncovered')` → `'lead_stack_uncovered'`
    - `fitBlock('email_settled', { status: 'skipped', maybeSent: false, reason: 'location_unconfirmed' })` → `'location_unconfirmed'`
    - the same with `status: 'sent'` → null
    - `fitBlock('too_old')` → null
  - `handEmailText({ id: 'x', status: 'skipped', maybeSent: false, reason: 'not_qualified' })` → `Not sent: it is no longer a match`; `handReasonText('not_qualified')` → `This role is no longer a match`.
- [ ] **Step 2: Run** `npx vitest run src/lib/posts` from `apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** the same. Expected: PASS (the existing `hold codes` sync test included).
- [ ] **Step 5: Commit** `feat(web): word the post send fit codes`

---

### Task 4: "Email by hand" on the Posts page

**Files:**

- Create: `apps/web/src/components/posts/hand-send-dialog.tsx`, `apps/web/src/components/posts/hand-send-dialog.spec.tsx`
- Modify: `apps/web/src/components/posts/rescue-dialog.tsx` (export `HandEmailFields` with a new `optional?: boolean` prop; default `true` keeps the checkbox, `false` shows the fields always on. Move the address, title and profile state, the defaults effect and `problem()` into an exported hook that both dialogs use. Rescue behaviour does not change), `apps/web/src/components/posts/posts-view.tsx`
- Test: `hand-send-dialog.spec.tsx`, `posts-view.spec.tsx`; `rescue-dialog.spec.tsx` must stay green unchanged.

**Interfaces:**

- Consumes: `fitBlock`, `handReasonText`, `handEmailText` (Task 3); `loadHandOptionsAction`, `handSendAction`, `cancelHandSendAction` (existing); `email_hand_options` / `email_hand_send` accepting fit-blocked roles (Task 2).
- Produces:
  - `export function useHandChoice(hand: HandOffer | null): { address, setAddress, title, setTitle, profileId, setProfileId, problem(): string | null }` in `rescue-dialog.tsx`.
  - `export function HandSendControls({ jobId }: { jobId: string })`: the `Email by hand` outline button. It opens a dialog titled `Email this role` that loads `loadHandOptionsAction(jobId)` on open, like `RescueControls`. While loading, Send is disabled. When the options are null, the dialog shows `This role can't be emailed by hand now` and Send stays disabled. When `handBlocked(hand)` is set, it shows that text and Send stays disabled.
  - On Send: the hook's `problem()`, then `handSendAction`.
    - `ok`: close the dialog, invalidate `jobKey('posts', jobId)` and `emailEnvKey()`, and show the toast `Emailing ${address} in 30s` with an Undo action, exactly as `RescueControls` does. The open post stays open.
    - Refused: keep the dialog open and show `handReasonText(reason === 'not_rescued' ? 'not_qualified' : reason, { profileLabel })`.
  - In `posts-view.tsx`, add `handSendControl` next to `rescueControl`. It renders `<HandSendControls jobId={jobId} />` when all of these hold:
    - `state.list === 'matches'`, `details?.kind === 'post_role'` and `!details.rescue`
    - every detail row has `decisionStatus == null`
    - `fitBlock(details.emailReason, ctx.settled)` is not null, where `ctx` is the open role's `emailContextFor` result
    - there is no `handEmail`, or its status is `cancelled` or `skipped` without `maybeSent`

    It goes in the same area as the rescue buttons, above `HandEmailStatus`.

- [ ] **Step 1: Write the failing tests** (`hand-send-dialog.spec.tsx`, mocking the actions as `rescue-dialog.spec.tsx` does):
  - The dialog opens with one address preselected, Send calls `handSendAction` with `{ jobId, address, title, profileId }`, the toast shows `Emailing jobs@acme.test in 30s`, and Undo calls `cancelHandSendAction`.
  - A refusal `not_rescued` shows `This role is no longer a match`, and the dialog stays open.
  - Null options show `This role can't be emailed by hand now`, and Send is disabled.
  - The rendered fields have no `Also email` checkbox.
  - In `posts-view.spec.tsx`, add: `Email by hand` shows for a Matches role with `emailReason: 'location_unconfirmed'`, and for one with `emailReason: 'email_settled'` and a skipped settled row with reason `lead_stack_uncovered`. It does not show for `emailReason: 'too_old'`, for a role with a decision, or for one with a pending hand email.
- [ ] **Step 2: Run** `npx vitest run src/components/posts` from `apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces (build only from `components/ui` and theme tokens, per `apps/web/DESIGN.md`).
- [ ] **Step 4: Run** `npx vitest run src/components/posts src/lib/posts` from `apps/web`, then `npx nx run-many -t lint typecheck build -p @xjobs/web`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): email a role the send fit holds back by hand`

---

### Task 5: Docs, branch check and PR

**Files:**

- Modify: `apps/xjobs/src/modules/email/README.md`:
  - Flow, "Which profile emails": fitting profiles first.
  - A bullet after it: the two fit codes, what they test, the review waiver, and their place after `email_settled`.
  - The hand claim: `not_qualified`.
- Modify: `docs/roadmap/phase-3-find-quality/README.md` row 17 → `Plan written (2026-12-04); build next`, and `17-post-send-fit.md` (link the plan).

- [ ] **Step 1:** Update the docs.
- [ ] **Step 2:** From the worktree, run `npx nx affected -t lint test build typecheck` and `pnpm db:test`. All green.
- [ ] **Step 3:** Commit `docs(email): post send fit in the email README and roadmap`, push with `git push -u origin feat/post-send-fit`, and open the PR to `main` with `gh pr create`. The body lists the spec's three dev checks as the rollout. For check 2, the query: sent automatic `email_sends` of the last 7 days joined to their `job_matches` (by `matchId`) where `email_send_fit(checks, NULL)` is not null must return no rows (`email_send_fit` is engine-only, so run it through the read-only `supabase-dev` MCP as `postgres`).
