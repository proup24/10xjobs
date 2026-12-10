# Hand Send Retry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A post role whose newest email row was cancelled, or skipped for a reason about the moment rather than the job, offers Email by hand again.

**Architecture:** One engine-only SQL function, `email_hand_retry`, joins the hand-send gate of `email_hand_options` and `email_hand_send`. The web mirrors its rule in `handRetry`, from the settled row it already loads, to show the button. A test keeps the two reason lists identical.

**Tech Stack:** Postgres plpgsql in a Prisma Next contract migration (no contract change), db-tests (Vitest + `pg`), Next.js + Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-10-hand-send-retry-design.md`

One PR, `feat/hand-send-retry` (worktree `.worktrees/hand-send-retry`), carrying the spec, this plan and both tasks.

## Global Constraints

- Retry reasons (skipped rows), exactly: `old_extraction`, `sending_off`, `paused`, `no_gmail`, `no_resume`, `daily_cap`, `address_today`, `address_week`, `too_old`.
- A `cancelled` newest row reopens too, whatever its `source`.
- `email_hand_retry(p_user uuid, p_job uuid) RETURNS boolean` is true only when the user has at least one `email_sends` row for `p_job`, none is `sent`, `pending`, `sending` or `held` or has `"maybeSent"`, and the newest (by `("createdAt", id)`) is `cancelled` or `skipped` with a retry reason.
- Nothing after the gate changes: `role_emailed`, the warnings, the hard refusals and the claim are as they are.
- No change to `post_email_block`, the automatic rules, the webhooks or `email_block_is_hold`.
- Migrations: never edit an existing one. Copy each replaced function verbatim from its latest definition (`email_hand_options` and `email_hand_send` from `20261210T0910_unsure_hand_send`), plus the stated change, under a header comment naming the source. The new function uses `SET search_path TO ''`, `STABLE SECURITY DEFINER`, and `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated`. The two replaced functions keep their `GRANT ... TO authenticated`. Same-hash migration: re-add every invariant in `refs/db.json` and append `hand-send-retry`; `plan-steps.spec.ts` 85 → 86.
- Local DB commands need `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres` (the shell's `DATABASE_URL` is the remote dev database). Never read `.env*`.
- Button words: `Email by hand` (the existing label when there is no covering and the post is not unsure).

## Review Focus

1. **A newer sent row after a skipped one.** The role was skipped, then emailed (for example by hand after a rescue): no button, and the gate refuses. Test in Task 1: "a sent row after the skip closes it".
2. **A skip for a job reason after a retry reason.** The newest row decides: `old_extraction`, then a later `blocked_address`, stays closed. Test in Task 1: "the newest row decides".
3. **A maybe-sent failure.** Never reopens, even if a newer row was skipped for a retry reason. Test in Task 1 (in "a sent row after the skip closes it").
4. **Another user's rows.** They never open a user's role. Test in Task 1: "another user's skipped row opens nothing".
5. **The web picks the same row as the SQL.** `emailContextFor` ranks settled rows (`settledRank`), so a role with a sent row and an older skipped row must read the sent one: no button. Test in Task 2: "a role with a sent row shows no Email by hand".

---

### Task 1: `email_hand_retry` in the hand-send gate

**Files:**

- Create: `libs/database/src/migrations/app/20261210T1200_hand_send_retry/` (same-hash migration; copy the shape of `20261210T0910_unsure_hand_send`, then emit with `node <dir>/migration.ts` using the local DB prefix)
- Modify: `libs/database/src/migrations/app/refs/db.json` (append `hand-send-retry`), `libs/database/src/migrations-step/plan-steps.spec.ts` (85 → 86)
- Modify: `apps/db-tests/src/support/email-fixtures.ts` (`seedSend` gains `reason?: string | null`, written to `email_sends.reason`)
- Test: `apps/db-tests/src/email-hand-send.db.spec.ts` (new `describe('retry after a skip')`)

**Interfaces:**

- Produces (SQL, engine-only): `email_hand_retry(p_user uuid, p_job uuid) RETURNS boolean`, per Global Constraints, with the reason list as a literal `IN (...)` in its body. Task 2's in-step test reads that literal from this migration file.
- Changes: `email_hand_options(uuid)` and `email_hand_send(uuid, text, text, uuid, text[])`: their gate's `OR` list gains `public.email_hand_retry(v_user, p_job)`.

- [ ] **Step 1: Write the failing tests.** Use `seedEmailable` (a qualified, emailable role) and `seedSend` with `job` set to the role:
  - `it('each retry reason reopens hand send: options load, the send is queued')`: for each of the 9 reasons, a fresh role with one `auto` row `skipped` with that reason. `email_hand_options` returns addresses, and `email_hand_send` answers `ok: true`, with a new `pending` hand row.
  - `it('a cancelled row reopens it, auto or hand')`.
  - `it('a job reason stays closed')`: `blocked_address`, `same_role`, `group_decided` and `covered` skips each leave `email_hand_send` answering `not_rescued` (unless another gate opens it, so use a role that is neither rescued, fit-held, covered nor unsure).
  - `it('the newest row decides')`: an `old_extraction` row, then a newer `blocked_address` row → closed. Reversed order → open.
  - `it('a sent row after the skip closes it')`: `old_extraction`, then `sent` → `not_rescued` or `role_emailed`, never `ok`. A `failed` row with `maybeSent` and a newer `old_extraction` row → closed.
  - `it("another user's skipped row opens nothing")`.
  - Grants: `email_hand_retry` is not callable by a signed-in user (add it to the engine-only list).
- [ ] **Step 2: Run them and see them fail.** `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=… npx nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static -- email-hand-send`. Expected: the reopen tests fail with `not_rescued`.
- [ ] **Step 3: Write the migration** (one `rawSql`, `invariantId: 'hand-send-retry'`, `operationClass: 'data'`): create `email_hand_retry`, then replace `email_hand_options` and `email_hand_send`. Emit, advance `refs/db.json`, bump `plan-steps.spec.ts`, then `pnpm db:migrate` with the local prefix. Check: `pg_get_functiondef('public.email_hand_send(uuid,text,text,uuid,text[])'::regprocedure)` contains `email_hand_retry`.
- [ ] **Step 4: Run the tests and see them pass.** The same command, then the full db-test suite once, and `npx nx test database -- plan-steps`. Expected: PASS. Regenerate `database.types.ts` (`pnpm db:types` with the prefix). It should not change, since the new function is engine-only; commit it only if it does.
- [ ] **Step 5: Commit** `feat(database): hand send again after a skip that is not about the job`.

### Task 2: Email by hand on the role

**Files:**

- Modify: `apps/web/src/lib/posts/email-reason.ts`, `apps/web/src/components/posts/posts-view.tsx` (`handSendControl`)
- Test: `apps/web/src/lib/posts/email-reason.spec.ts`, `apps/web/src/components/posts/posts-view.spec.tsx`

**Interfaces:**

- Consumes: the reason literal in `email_hand_retry` (Task 1's migration file).
- Produces (`email-reason.ts`):
  - `export const HAND_RETRY_REASONS = ['old_extraction', 'sending_off', 'paused', 'no_gmail', 'no_resume', 'daily_cap', 'address_today', 'address_week', 'too_old'] as const`
  - `export function handRetry(settled: EmailReasonContext['settled']): boolean`: true for `status === 'cancelled'`, or `status === 'skipped'` with `reason` in the list.

- [ ] **Step 1: Write the failing tests:**
  - email-reason: `describe('hand retry reasons')` with `it('match email_hand_retry in the migration')`, reading `20261210T1200_hand_send_retry/migration.ts` the way the `hold codes` test reads `email_block_is_hold`. `handRetry` returns true for a cancelled row and for each listed skip, and false for a `blocked_address` skip, a `sent` row and `undefined`.
  - posts-view, next to `describe('Email by hand on a role the send fit holds back')`:
    - `it('a role skipped old_extraction offers Email by hand')`: details `emailReason: 'email_settled'`, with the env's settled row `{ status: 'skipped', reason: 'old_extraction' }`.
    - `it('a role skipped blocked_address offers no Email by hand')`.
    - `it('a role with a sent row shows no Email by hand')` (Review Focus 5).
- [ ] **Step 2: Run them and see them fail.** `npx nx test web -- email-reason posts-view`.
- [ ] **Step 3: Implement** `HAND_RETRY_REASONS` and `handRetry`. Then, in `handSendControl`, open the control also when `details.emailReason === 'email_settled' && handRetry(ctx.settled)`. Keep every other guard: list, kind, rescue, undecided rows, and the `handEmail` check.
- [ ] **Step 4: Run them and see them pass.** Run the same command, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: green.
- [ ] **Step 5: Commit** `feat(web): Email by hand on a role skipped for a reason that is not about the job`.

**Checks after deploy (dev):**

1. Roles `01a25d42-badd…`, `01a25d44-3735…`, `01a25d44-b762…`, `01a25d46-d13d…` and `01a25d47-caa4…` show **Email by hand**. A hand send of one is queued and reaches `sent`.
2. A role skipped for a job reason still shows no button.
