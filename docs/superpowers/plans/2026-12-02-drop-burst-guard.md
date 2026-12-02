# Drop the burst guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nothing but the user and the kill switch pauses sending (the burst guard, its pause reason, `resumedAt` and its numbers go), and the Sending page shows a pause as an amber `Alert` with a real Resume button.

**Architecture:** One migration unpauses `burst` rows, replaces the six functions that know the guard, drops `email_burst_trips` and `email_settings.resumedAt`, and tightens the `pausedReason` check to `user`. The engine's sending status loses its `burst` numbers; the web loses every burst word, gains a `components/ui` `Alert`, a `PauseSection` that replaces `PauseSwitch`, and a banner rule that hides the pause on `/preferences/sending`.

**Tech Stack:** Prisma Next contract + migrations (Postgres, plpgsql), NestJS engine, `@xjobs/engine-client`, Next.js App Router, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-02-drop-burst-guard-design.md`

## Global Constraints

- One PR, branch `feat/drop-burst-guard`, in a new worktree from `main` **after the spec PR (#195, which also carries this plan) merges**. Never stack it on `docs/drop-burst-guard-spec`.
- The daily cap is unchanged: `dailyCap` default 50, rolling 24 hours, held `daily_cap` at the cap, `too_old` past the 3-day post age. Per-address limits, same-role, kill switch and eval gate are unchanged.
- `email_counted_sends` stays (the daily cap and `email_hand_block` use it); only `email_burst_trips` is dropped.
- For one release `@xjobs/engine-client`'s `SendingStatusView.pausedReason` stays `'user' | 'burst' | null` and `isSendingStatusView` keeps accepting `'burst'`, with a comment `// 'burst': remove once the drop-burst-guard migration is live everywhere (spec 2026-12-02-drop-burst-guard-design).` The web treats any `paused: true` as the user's pause, whatever the reason.
- Migrations: edit `contract.prisma`, run `pnpm --filter @xjobs/database db:migration:plan`, add the rawSql ops, set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the new migration's `to`, keep every invariant and append each new `invariantId`. Then `pnpm db:reset` and `pnpm db:types` (CI diffs `database.types.ts`). Replaced functions are copied whole from their latest migration (named per function in Task 4) with their `SECURITY DEFINER`, `SET search_path TO ''`, `REVOKE` and `GRANT` lines unchanged.
- UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens. Exact copy (from the spec):
  - Sending on: line `Emails go out from your Gmail as posts qualify.`, outline button `Pause sending`.
  - Confirm dialog: title `Pause sending?`, description `Nothing is emailed until you resume. Emails waiting now stay queued.`, confirm label `Pause sending`.
  - Paused: `Alert` warning, title `Sending is paused`, line `Nothing is emailed until you resume.`, `Paused on <formatDay(pausedAt)>.` (omitted when `pausedAt` is null), button `Resume`.
  - Toasts: `Sending resumed`, `Sending paused`; failure: `notifySaveFailed()`.
- PostgreSQL engine specs need `PROCESSOR_TEST_DATABASE_URL` (memory note `processor-test-db-recipe`); they skip without it, so run them.

## Review Focus

1. **A user still paused by the guard at deploy** sends again with no click: the migration clears `paused`, `pausedReason` and `pausedAt` (Task 4 hand check `unpauses a burst row`, run against a database at the previous migration).
2. **The deploy gap:** the web lands while the database still holds `pausedReason = 'burst'`. The banner, the Sending page and the rescue dialog must read it as an ordinary pause, and the engine-client must not reject the status (Task 3 `a burst reason reads as a pause`; Task 2 `a burst reason from the database shows the notice`; Task 6 `accepts a burst pausedReason for one release`).
3. **Paused on the Sending page with another problem too** (a missing name, a profile with no resume): the banner skips only the pause and shows the next state (Task 3 `on the Sending page a paused user with no name gets the name line`).
4. **Resume clicked twice, or Pause confirmed while a Resume is in flight:** the button is disabled while its save runs, so one save goes out (Task 2 `Resume is disabled while saving`).
5. **A failed save:** the section stays in its state and the toast shows; a pause that fails does not show the notice (Task 2 `a failed pause keeps the button and toasts`, `a failed resume keeps the notice and toasts`).

---

### Task 1: `Alert` component in `components/ui`

**Files:**

- Create: `apps/web/src/components/ui/alert.tsx` (`pnpm --filter @xjobs/web exec shadcn add alert`, then restyle onto roles)
- Create: `apps/web/src/components/ui/alert.spec.tsx`
- Modify: `apps/web/src/app/design/_sections/display.tsx` (a `Block title="Alert: default, warning"` after the Badge block)
- Modify: `apps/web/DESIGN.md` (Components list, after `badge`)

**Interfaces:**

- Produces: `Alert({ variant?: 'default' | 'warning', className, ...div props })` rendering `<div role="alert" data-slot="alert">`; `AlertTitle`, `AlertDescription`, `AlertAction` (a slot for one button, placed at the end on `sm` up, below the text on phones); `alertVariants` (cva). An optional leading lucide icon is a direct child, as shadcn's alert.
- Classes: `warning` = `bg-warning/10 text-warning-text border-warning/30`; `default` = `bg-card text-card-foreground border-border`. `AlertDescription` keeps the variant's text color (no `text-muted-foreground` on warning).

- [ ] **Step 1: Failing tests** in `alert.spec.tsx`:
  - `renders the warning variant with its tint` — `alertVariants({ variant: 'warning' }).split(' ')` contains `bg-warning/10` and `text-warning-text`, and the string has no `dark:text-`.
  - `renders the default variant` — render `<Alert><AlertTitle>T</AlertTitle><AlertDescription>D</AlertDescription><AlertAction><button>Go</button></AlertAction></Alert>`; `getByRole('alert')` has text `T`, `D` and a button `Go`.
  - `light and dark warning text keeps AA over its tint` — as `badge.spec.tsx`'s `status text keeps AA over its tint`, for `warning` only: `contrastRatio(warning-text, tint(warning, background, 0.1)) >= 4.5`. Reuse `parseThemeBlocks`, `resolveColor`, `contrastRatio` from `src/theme/theme-css`; copy `tint`/`hexToRgb` locally as the badge spec does.
- [ ] **Step 2: Run** `npx vitest run src/components/ui/alert.spec.tsx` from `apps/web`. Expected: FAIL (no module).
- [ ] **Step 3: Implement** `alert.tsx` per Interfaces; add the `/design` block (one default, one warning with `TriangleAlertIcon`, title, description and an outline `sm` button in `AlertAction`); add the DESIGN.md entry: ``- **`alert`**: `Alert` (`variant` `default`, `warning`) with `AlertTitle`, `AlertDescription`, `AlertAction`. Warning is tinted like the warning badge (`bg-warning/10`, `warning-text`). Use for: A state on a page that the user should act on (sending paused). Not for: Feedback after an action (use a toast) or an app-wide message (the sending banner).``
- [ ] **Step 4: Run** the spec and `npx vitest run src/components/ui` from `apps/web` (the a11y recipe specs scan every ui file). Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): an Alert component`.

### Task 2: The Sending page's pause section

**Files:**

- Modify: `apps/web/src/lib/preferences/sending.ts` (`SendingSettings`, `loadSendingSettings`, the `saveSendingSettings` comment's "a burst pause set meanwhile stays")
- Modify: `apps/web/src/components/preferences/sending-settings-form.tsx` (replace `PauseSwitch` with `PauseSection`)
- Modify: `apps/web/src/app/(app)/preferences/sending/page.tsx:96-104`
- Test: `apps/web/src/components/preferences/sending-settings-form.spec.tsx` (replace the `PauseSwitch` describe and the `BURST` constant), the `loadSendingSettings` spec next to `sending.ts` if one exists

**Interfaces:**

- Produces: `SendingSettings` loses `pausedReason` and gains `pausedAt: string | null` (ISO). `loadSendingSettings` selects `dailyCap, paused, pausedAt, profileOrder, otherLanguages`; defaults `pausedAt: null`.
- Produces: `PauseSection({ paused, pausedAt }: Pick<SendingSettings, 'paused' | 'pausedAt'>)`. The page renders it inside the existing `pause-title` section, keyed `` `${settings.paused}:${settings.pausedAt}` ``.

- [ ] **Step 1: Failing tests** (mocks as today's spec: `saveSendingSettings`, `refresh`, `toast`; `notifySaveFailed` from `@/components/setup/step-frame`, mocked or observed through `toast.error` as the existing spec does):
  - `sending on shows the Pause sending button and no notice` — `paused={false}`: text `Emails go out from your Gmail as posts qualify.`, button `Pause sending`, `queryByRole('alert')` null, no `switch`.
  - `Pause asks to confirm, then saves and shows the notice` — click `Pause sending`; dialog `Pause sending?` with its description; click the dialog's `Pause sending`; `saveSendingSettings` called once with `{ paused: true }`; then `getByRole('alert')` has `Sending is paused`, `toast.success('Sending paused')`, `refresh` called.
  - `cancel saves nothing` — open the dialog, click `Cancel`: `saveSendingSettings` not called, button still shown.
  - `paused shows the notice with its date and Resume` — `paused pausedAt="2026-12-02T14:04:43.000Z"`: alert with `Sending is paused`, `Nothing is emailed until you resume.`, `Paused on 2 Dec 2026.`, button `Resume`; no `Pause sending` button.
  - `paused with no date shows no date line` — `pausedAt={null}`: no text matching `/Paused on/`.
  - `Resume saves and shows the button` — click `Resume`: called with `{ paused: false }`, then button `Pause sending` and no alert, `toast.success('Sending resumed')`, `refresh` called.
  - `Resume is disabled while saving` — `saveSendingSettings` returns a pending promise; click `Resume`: the button is disabled (and shows the spinner, as `Button loading`); a second click does not call save again.
  - `a failed resume keeps the notice and toasts` — save resolves `{ status: 'failed' }`: alert still shown, failure toast, `toast.success` not called. Same with a rejected promise.
  - `a failed pause keeps the button and toasts` — confirm with save resolving `{ status: 'failed' }`: no alert, `Pause sending` button shown, failure toast.
  - `a burst reason from the database shows the notice` — a `loadSendingSettings` test: a row `{ paused: true, pausedReason: 'burst', pausedAt: '…' }` returns `paused: true` and that `pausedAt` (deploy gap, Review Focus 2).
- [ ] **Step 2: Run** `npx vitest run src/components/preferences/sending-settings-form.spec.tsx src/lib/preferences` from `apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement** `PauseSection`: local `paused` state and `saving` state. Sending on: `ConfirmDialog` with `trigger={<Button variant="outline">Pause sending</Button>}` and `onConfirm` running the save (the confirm button's own spinner is the pause's loading state; on a failure the dialog closes and the toast shows). Paused: `<Alert variant="warning">` with `TriangleAlertIcon`, `AlertTitle`, `AlertDescription` (line + date line), `AlertAction` holding `<Button variant="outline" size="sm" loading={saving}>Resume</Button>`. One `save(next: boolean)` helper: `saveSendingSettings({ paused: next })`; on `status === 'saved'` set state, `toast.success(next ? 'Sending paused' : 'Sending resumed')`, `router.refresh()`; otherwise (or on throw) `notifySaveFailed()` and keep state. Remove `PauseSwitch` and its `Switch` import if nothing else uses it.
- [ ] **Step 4: Run** the specs from Step 2 and `npx nx typecheck web`. Expected: PASS (typecheck flags any other reader of `SendingSettings.pausedReason`; fix each).
- [ ] **Step 5: Commit** `feat(web): pause and resume sending from an Alert on the Sending page`.

### Task 3: The banner: one pause line, hidden on the Sending page

**Files:**

- Modify: `apps/web/src/lib/sending/banner.ts`
- Modify: `apps/web/src/components/layout/sending-banner.tsx`
- Test: `apps/web/src/lib/sending/banner.spec.ts`, `apps/web/src/components/layout/sending-banner.spec.tsx`

**Interfaces:**

- Produces: `bannerFor(s: SendingStatusView, now: Date, labels?: Record<string, string>, options?: { onSendingPage?: boolean }): SendingBannerContent | null`. `options.onSendingPage` skips only the pause branch; every other branch and the order are unchanged.
- `SendingBanner` passes `{ onSendingPage: usePathname() === '/preferences/sending' }`.

- [ ] **Step 1: Failing tests:**
  - `banner.spec.ts`: delete the burst cases (the `burst: { last24h: 11, usualDaily: 3 }` fixture and its texts). Add:
    - `a user pause reads Sending is paused with Resume` — `{ paused: true, pausedReason: 'user' }` → `{ text: 'Sending is paused.', href: '/preferences/sending', action: 'Resume' }`.
    - `a burst reason reads as a pause` — `pausedReason: 'burst'` → the same object (Review Focus 2).
    - `on the Sending page a paused user gets no banner` — `onSendingPage: true`, paused, nothing else → `null`.
    - `on the Sending page an expiring Gmail still shows` — paused and `expiresAt` within 2 days → the expiry line.
    - `on the Sending page a paused user with no name gets the name line` — paused, `missing: ['name']`, `onSendingPage: true` → `Add your name so emails can be signed.` (Review Focus 3).
    - `on another page a paused user gets the banner` — `onSendingPage: false` → the pause line.
  - `sending-banner.spec.tsx`: mock `next/navigation`'s `usePathname`; `on /preferences/sending a paused user sees no banner`; `on / a paused user sees the Resume link to /preferences/sending`.
- [ ] **Step 2: Run** `npx vitest run src/lib/sending src/components/layout/sending-banner.spec.tsx` from `apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement:** replace the two pause branches with one `if (s.paused && !options.onSendingPage)` returning the user line; delete the `Sending paused itself…` texts; read `usePathname` in `SendingBanner`.
- [ ] **Step 4: Run** the specs from Step 2. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): one pause line in the banner, hidden on the Sending page`.

### Task 4: Migration: the guard goes

**Files:**

- Modify: `libs/database/src/contract/contract.prisma:270-290` (drop `resumedAt`; the check becomes `` sql`"pausedReason" IN ('user')` `` with the same name `email_settings_paused_reason`; the model comment says the trigger stamps `pausedAt` and sets the reason `user`)
- Create: `libs/database/src/migrations/app/<timestamp>_drop_burst_guard/` (planned, then rawSql ops added)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`, `libs/database/src/contract/contract.d.ts` / `contract.json`
- Modify: `apps/web/src/lib/posts/email-reason.spec.ts:12-15` (`SQL_MIGRATION` points at the new migration, now the latest `email_block_is_hold`) and `apps/web/src/lib/posts/email-reason.ts:44-56` (`'burst'` leaves `EMAIL_HOLD_CODES`; the spec keeps the list in step with the SQL)
- Test: `apps/db-tests/src/email-queue.db.spec.ts` (the `burst guard` describe at ~505 and the function list at ~1580), `email-hand-send.db.spec.ts:322-370`, `post-email-block.db.spec.ts` (`HOLD` list ~58, the `burst:` test ~467), `email-setup.db.spec.ts:90-170`, `email-sending-setup.db.spec.ts:38-100`, `email-held.db.spec.ts:220` (title only), `apps/xjobs/src/modules/activity/activity.postgres.spec.ts:112,820` (seed only `'user'`)

**Interfaces:**

- Produces: `email_settings` without `resumedAt`; `pausedReason` is `'user'` or null; `public.email_burst_trips` does not exist; the codes `post_email_block` and `email_hand_block` return never include `burst`; `email_block_is_hold('burst')` is false; `email_hand_send` never returns `reason: 'burst'`; `email_claim` has no step 5 and goes from its rules to `-- 5. Send.`.

- [ ] **Step 1: Failing tests** (db-tests, with the fixtures each file already uses):
  - `email-queue.db.spec.ts`: replace the `burst guard` describe with `no burst guard`:
    - `the 11th and 12th sends in 24 hours against a zero average go out` — 10 counted sends in the last 24 hours, none in the 7 days before; claiming the 11th returns `{ result: 'sending', reason: null }`; after recording it sent, the 12th returns `sending`; `email_settings.paused` stays false.
    - `at the daily cap the row is held daily_cap` — `dailyCap = 12`, 12 counted sends in 24 hours: the claim returns `{ result: 'held', reason: 'daily_cap' }`.
    - In the function list, remove `'email_burst_trips(uuid)'` and add `email_burst_trips is gone` — `SELECT to_regprocedure('public.email_burst_trips(uuid)')` is null.
  - `email-hand-send.db.spec.ts`: the stops test drops `burst` (title `the stops: sending_off, paused, no_gmail, no_resume`); add `a hand send after 11 sends in 24 hours is not refused` — returns `ok: true`.
  - `post-email-block.db.spec.ts`: remove `'burst'` from `HOLD` and add it to `NEVER`'s unknown-code checks (`email_block_is_hold('burst')` is false); replace the `burst:` test with `a paused user is paused, never burst`.
  - `email-setup.db.spec.ts`: the full-row expectation loses `resumedAt` and asserts `'resumedAt' in row` is false; the resume test checks `pausedReason` null and `pausedAt` kept; replace `a burst pause by the engine keeps its reason` with `pausedReason burst is refused` — a service-role update to `'burst'` fails with code `23514`.
  - `email-sending-setup.db.spec.ts`: the refused-write list drops `resumedAt` and uses `['pausedReason', 'user']`; the insert test uses `pausedReason: 'user'`; the trigger test drops its `resumedAt` expectation (title `the pause trigger stamps pausedAt and the reason, then clears the reason`).
- [ ] **Step 2: Run** `pnpm db:test`. Expected: the new and changed tests FAIL (guard still there, column still there).
- [ ] **Step 3: Implement** the contract change, plan the migration, then add rawSql ops so they run **before** the planned check and column ops (reorder: unpause → functions → drop function → drop old check → add new check → drop column):
  1. `invariantId: 'drop-burst-guard-unpause'`: `UPDATE public.email_settings SET paused = false, "pausedReason" = NULL, "pausedAt" = NULL, "updatedAt" = now() WHERE "pausedReason" = 'burst';`
  2. `invariantId: 'drop-burst-guard-functions'`, one op with one execute step per function:
     - `email_claim` from `20261202T0003_email_claim_drafted`: delete step 5 (`email_burst_trips` … `'burst'`), renumber `-- 6. Send.` to `-- 5. Send.`.
     - `post_email_block` from `20261201T2345_email_held_drafts`: the pause check becomes `IF COALESCE(v_paused, false) THEN RETURN 'paused'; END IF;`; drop `v_paused_reason` from the `SELECT … INTO` and `DECLARE`; the rule 13 comment drops "the burst guard's pause".
     - `email_hand_block` from `20261201T0843_email_template_languages`: the same change.
     - `email_hand_send` from `20261201T2345_email_held_drafts`: delete the `IF public.email_burst_trips(v_user) THEN … 'burst' … END IF;` block and the comment's "or burst".
     - `email_block_is_hold` from `20261130T0210_post_email_block`: the list without `'burst'`.
     - `email_settings_pause_bookkeeping` from `20261129T0253_email_setup` (function only; the trigger stays): on a pause stamp `pausedAt` and set `NEW."pausedReason" := 'user'`; on a resume clear the reason; no `resumedAt`. Comment: `Pausing stamps pausedAt and records the user as the reason; resuming clears the reason.`
  3. `invariantId: 'drop-burst-guard-trips'`: `DROP FUNCTION IF EXISTS public.email_burst_trips(uuid);`
     Then advance `db.json`, `pnpm db:reset`, `pnpm db:types`, point `email-reason.spec.ts`'s `SQL_MIGRATION` at the new migration, and drop `'burst'` from `EMAIL_HOLD_CODES`.
- [ ] **Step 4: Run** `pnpm db:test`, `npx vitest run src/lib/posts/email-reason.spec.ts` from `apps/web`, and the activity PostgreSQL spec with `PROCESSOR_TEST_DATABASE_URL`. Expected: PASS. Then check `pg_get_functiondef('public.email_claim(uuid,boolean)'::regprocedure)` has no `burst`.
- [ ] **Step 5: Hand check `unpauses a burst row`:** on a database at the previous migration (`git worktree add` a scratch worktree at `origin/main` and run `pnpm db:reset` there; never `git stash`, the stash is shared), set one user `paused = true, "pausedReason" = 'burst'`, then from this branch `pnpm db:migrate`; select the row: `paused = false`, `pausedReason` and `pausedAt` null, no `resumedAt` column. Paste queries and output into the task report and the PR body.
- [ ] **Step 6: Commit** `feat(database): drop the burst guard, its pause reason and resumedAt`.

### Task 5: Engine: the sending status has no burst numbers

**Files:**

- Modify: `apps/xjobs/src/modules/gmail/services/sending-status.service.ts`, `dto/sending-status.response.dto.ts`, `repositories/sending-status.repository.ts`, `repositories/testing/memory-sending-status.repository.ts`, `repositories/sending-status.contract.testing.ts`, `repositories/sending-status.postgres.spec.ts`, `repositories/sending-status.memory.spec.ts`
- Test: `services/sending-status.service.spec.ts`, `sending.controller.spec.ts`

**Interfaces:**

- Produces: `SendingStatus` without `burst`; `pausedReason: 'user' | null`. `SendingStatusInputs` without `sends`; `pausedReason: 'user' | null` (the repository maps anything but `'user'` to null). `BurstDto` deleted; `pausedReason` `@ApiProperty({ enum: ['user'], nullable: true })`. The counts query is deleted.

- [ ] **Step 1: Failing tests:** in `sending-status.service.spec.ts` delete the three burst-number tests and `reports a burst pause`; add `the status has no burst field` — `expect(await service.status(USER)).not.toHaveProperty('burst')` for a paused user. In `sending.controller.spec.ts` drop `burst: null` from the expected body and assert the body has no `burst` key. In `sending-status.contract.testing.ts` delete the counts tests (`… resumedAt …`, the `sends` expectations) and the `resumedHoursAgo` seed field; the burst seed becomes a `'user'` pause.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/gmail` and the gmail PostgreSQL spec with `PROCESSOR_TEST_DATABASE_URL`. Expected: FAIL (`burst` present).
- [ ] **Step 3: Implement** per Interfaces; the postgres spec's seed insert drops the `resumedAt` column.
- [ ] **Step 4: Run** Step 2's commands and `npx nx typecheck xjobs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): the sending status drops the burst numbers`.

### Task 6: Web and client: the last burst words

**Files:**

- Modify: `libs/engine-client/src/client.ts:150-165,310-318` (drop the `burst` field from `SendingStatusView`; keep `'burst'` in `pausedReason` and the validator with the Global Constraints comment)
- Modify: `apps/web/src/lib/posts/email-reason.ts:44-70` (drop `'burst'` from `FIXED`; Task 4 already took it out of `EMAIL_HOLD_CODES`), `apps/web/src/lib/posts/hand-send.ts:40,110-120` (`handBlocked` returns `handReasonText('paused')` for any pause; comment drops the burst guard), `apps/web/src/components/posts/rescue-dialog.tsx:80` (comment)
- Test: `libs/engine-client` client spec for `isSendingStatusView`, `apps/web/src/lib/posts/email-reason.spec.ts`, `apps/web/src/lib/posts/hand-send.spec.ts`, `apps/web/src/components/posts/rescue-dialog.spec.tsx:266,479`, `apps/web/src/components/posts/post-section.spec.tsx:129`, `apps/web/src/app/(app)/actions.spec.ts:135-150`

**Interfaces:**

- Consumes: Task 5's response shape (no `burst`).
- Produces: `SendingStatusView` with no `burst`; `HandSending.pausedReason` stays the client's union.

- [ ] **Step 1: Failing tests:**
  - client spec: `accepts a burst pausedReason for one release` (a status with `pausedReason: 'burst'` and no `burst` field passes `isSendingStatusView`), and `accepts a status with no burst field`.
  - `hand-send.spec.ts`: `a burst reason reads as paused` — `handBlocked({ sendingOn: true, paused: true, pausedReason: 'burst' })` equals `handReasonText('paused')`.
  - `email-reason.spec.ts`: `burst has no fixed text` — `emailReasonText('burst', {})` is not `Sending paused itself`, and `isEmailHold('burst')` is false.
  - `rescue-dialog.spec.tsx`: the `[{ paused: true, pausedReason: 'burst' }, 'Sending paused itself']` row expects the paused text instead; the hand-send refusal with `reason: 'burst'` (~479) becomes `reason: 'paused'`.
  - `post-section.spec.tsx:129` uses `emailReason: 'paused'`; `actions.spec.ts` title `passes the kill switch, a pause and the missing values on` with `pausedReason: 'user'`.
- [ ] **Step 2: Run** `npx vitest run src/lib/posts src/components/posts "src/app/(app)/actions.spec.ts"` from `apps/web` and `npx nx test engine-client`. Expected: FAIL.
- [ ] **Step 3: Implement** per Files and Interfaces; then `grep -rni burst apps/web/src libs/engine-client/src apps/xjobs/src/modules/{email,gmail} --include='*.ts*'` shows only the client's one-release `'burst'` and its comment.
- [ ] **Step 4: Run** `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): drop the burst guard's words`.

### Task 7: Docs

**Files:**

- Modify: `docs/superpowers/specs/2026-11-29-send-email-design.md` ("Every way sending stops", line ~105: remove the burst guard row and its notes; add one line `The burst guard was removed on 2026-12-02: see [drop the burst guard](2026-12-02-drop-burst-guard-design.md).`; the pause switch's description points to the same spec's "The Sending page's pause")
- Modify: `docs/roadmap/phase-4-social-posts/05-send-email.md:58` (stops: `a kill switch, the eval gate, Pause sending, the daily cap, no Gmail, no resume`, with a link to the new spec)
- Modify: `apps/xjobs/src/modules/email/README.md:32` (hold codes without `burst`), `apps/xjobs/src/modules/gmail/README.md:35` (delete the `burst` field line; `pausedReason` is `user` or null)
- Modify: `docs/superpowers/specs/2026-12-02-drop-burst-guard-design.md` status line: `built on feat/drop-burst-guard (PR #<n>)`

- [ ] **Step 1:** Make the edits; `grep -rn -i "burst" docs/roadmap apps/xjobs/src/modules/email/README.md apps/xjobs/src/modules/gmail/README.md` shows only links to the new spec.
- [ ] **Step 2: Commit** `docs: the burst guard is gone`.
- [ ] **Step 3:** Push `git push -u origin feat/drop-burst-guard`, open the PR to `main` with `gh pr create`. The body carries the Task 4 hand check output and the rollout from the spec: after deploy, check on dev that the owner's `email_settings` row is unpaused, that the waiting email ("AI Software Engineer & Automation Developer") sends within the cap, and that `/preferences/sending` shows the Pause sending button; a follow-up removes `'burst'` from the engine-client once the migration is live.
