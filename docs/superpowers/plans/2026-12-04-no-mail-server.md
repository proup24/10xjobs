# No Mail Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refuse every application email (automatic and hand) whose recipient domain clearly has no mail server, and show the user why.

**Architecture:** A shared `mailServerOf(address)` in a new `@xjobs/email/mail-server` subpath (Node DNS, so it stays out of the client bundle) answers `yes | no | unknown`. The web app's hand-send action checks before queueing. The engine checks an automatic row at the draft step, before the writer's Claude call, and every row in `send()` before Gmail. `no` holds an automatic row (`no_mail_server`, the existing permanent hold) and skips a hand row (a new SQL function). `unknown` always sends.

**Tech Stack:** Node `dns/promises` (`Resolver`), NestJS engine, Prisma Next raw-SQL migration, Next.js server action, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-no-mail-server-design.md`

## Global Constraints

- Answers: `yes` (at least one MX with a non-empty host), `no` (NXDOMAIN, no MX records, or only null MX `MX 0 .`), `unknown` (anything else: timeout, SERVFAIL, refused, a bad address). Only `no` blocks.
- The MX record is required: never fall back to the A record.
- One lookup, 5 s timeout (`MAIL_SERVER_TIMEOUT_MS = 5000`), one try, no cache.
- `mailServerOf` never throws.
- Reason code everywhere: `no_mail_server`.
- Logs name the row id and the code, never the address or the domain.
- Copy: hand refusal `The address's domain has no mail server` (the dialog already prefixes "Rescued, but not emailed: "); held row `Email held: the address's domain has no mail server`; skipped hand row `Not emailed: the address's domain has no mail server`.
- Migrations: `prisma migration new`, same-hash `rawSql` with `operationClass: 'data'`, an invariant added to `refs/db.json` keeping every earlier one; never edit an existing migration; regenerate `libs/database/src/supabase/database.types.ts`.
- Work in the worktree `.worktrees/no-mail-server-spec` (branch `docs/no-mail-server-spec`); never switch the main checkout.

## Review Focus

1. Mixed-case address or a trailing-dot domain (`Jobs@Acme.COM.`): looks up `acme.com`; tested in Task 1.
2. An internationalized domain (`jobs@münchen.de`): looked up as its ASCII form (`xn--mnchen-3ya.de`) via `domainToASCII`; tested in Task 1.
3. A resolver that never answers: `unknown` after the timeout, never a hang (the engine's Gmail bound is 4 min, the click waits on it); tested in Task 1 with fake timers.
4. A hand row whose domain lost its MX between click and claim: skipped, not held and not failed, and no webhook; tested in Tasks 2 and 3.
5. A DNS failure in the web action (the import or the lookup throws): the send still queues; tested in Task 4.

---

### Task 1: `mailServerOf` in `@xjobs/email/mail-server`

**Files:**

- Create: `libs/email/src/mail-server.ts`, `libs/email/src/mail-server.spec.ts`
- Modify: `libs/email/package.json` (an `"./mail-server"` export shaped like database's subpaths: `@xjobs/source` `./src/mail-server.ts`, `types` `./dist/mail-server.d.ts`, `default` `./dist/mail-server.js`)
- Do not export it from `libs/email/src/index.ts` (client components import the index).

**Interfaces:**

- Produces:
  - `export type MailServerAnswer = 'yes' | 'no' | 'unknown'`
  - `export type MxResolver = (domain: string) => Promise<{ exchange: string; priority: number }[]>`
  - `export const MAIL_SERVER_TIMEOUT_MS = 5000`
  - `export async function mailServerOf(address: string, opts?: { resolveMx?: MxResolver; timeoutMs?: number }): Promise<MailServerAnswer>`

- [ ] **Step 1: Write the failing tests** (`mail-server.spec.ts`, a fake `resolveMx` recording the domain it got):
  - `yes` for `[{ exchange: 'mx.acme.com', priority: 10 }]`.
  - `no` when the resolver rejects with `Object.assign(new Error(), { code: 'ENOTFOUND' })`, and with `code: 'ENODATA'`.
  - `no` for `[]`, and for null MX `[{ exchange: '', priority: 0 }]` and `[{ exchange: '.', priority: 0 }]`.
  - `unknown` for `code: 'ESERVFAIL'`, `'ETIMEOUT'`, `'ECONNREFUSED'`, and for a plain `Error` without a code.
  - `unknown` without calling the resolver for `'no-at-sign'` and `'a@'`.
  - `Jobs@Acme.COM.` → the resolver gets `acme.com`; `jobs@münchen.de` → `xn--mnchen-3ya.de`.
  - A resolver that never settles, `timeoutMs: 5000`, `vi.useFakeTimers()`, advance 5000 ms → `unknown`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run --config libs/email/vitest.config.mts src/mail-server`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `mailServerOf`**: the domain is the text after the last `@`, lowercased, trailing dots stripped, then `domainToASCII` (`node:url`; empty means `unknown`). The default resolver is `new Resolver({ timeout: MAIL_SERVER_TIMEOUT_MS, tries: 1 }).resolveMx` from `node:dns/promises`. Race it against a `timeoutMs` timer that answers `unknown`, and clear the timer. Wrap everything in try/catch → `unknown`.

- [ ] **Step 4: Run them and see them pass**, plus `npx nx run-many -t lint typecheck build -p @xjobs/email`.

- [ ] **Step 5: Commit** `feat(email): mailServerOf, a domain's MX check`

---

### Task 2: Migration: `no_mail_server` hold and the hand-row skip

**Files:**

- Create: the migration package `libs/database/src/migrations/app/<ts>_no_mail_server/` via `pnpm --filter @xjobs/database exec prisma migration new --name no_mail_server`
- Modify: `libs/database/src/migrations/app/refs/db.json` (append invariant `no-mail-server-functions`), `libs/database/src/supabase/database.types.ts` (regenerated)
- Test: `apps/xjobs/src/modules/email/repositories/email-sends.postgres.spec.ts`

**Interfaces:**

- Produces (SQL, engine-only: `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated`):
  - `email_record_held(p_id uuid, p_reason text)`: the latest definition (`20261201T2345_email_held_drafts`) copied verbatim, with `'no_mail_server'` added to the allowed reasons.
  - `email_record_skipped(p_id uuid, p_reason text) RETURNS void`: raises on any reason but `'no_mail_server'`. It takes the post's lock first (`email_post_lock_key`, as `email_record_held` does), then `UPDATE ... SET status = 'skipped', reason = p_reason, "claimedAt" = NULL, "updatedAt" = now() WHERE id = p_id AND source = 'hand' AND status = 'sending'`. `attempts` is unchanged, and it calls no webhook settle (a skipped hand row settles none).

- [ ] **Step 1: Write the failing Postgres tests** (they run only with `PROCESSOR_TEST_DATABASE_URL`; see the email README's Verification):
  - `email_record_held(id, 'no_mail_server')` on a sending automatic row: status `held`, reason `no_mail_server`, one `not_emailed` webhook delivery, as the existing `check_failed` test asserts.
  - `email_record_skipped` on a sending hand row: status `skipped`, reason `no_mail_server`, `claimedAt` null, no webhook delivery.
  - `email_record_skipped` on a pending hand row, and on a sending automatic row: no change.
  - `email_record_skipped(id, 'other')` raises.
- [ ] **Step 2: Run them and see them fail** (`npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email/repositories/email-sends.postgres`): the function does not exist.
- [ ] **Step 3: Write the migration** (one `rawSql` op, `invariantId: 'no-mail-server-functions'`, a header comment naming the copied definition), self-emit with `node <package>/migration.ts`, append the invariant to `refs/db.json`, then `pnpm db:migrate` locally and on `processor_test`, and regenerate the types (`XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`).
- [ ] **Step 4: Run them and see them pass.** Also `SELECT pg_get_functiondef('public.email_record_skipped(uuid,text)'::regprocedure)` on the local DB, to prove it applied.
- [ ] **Step 5: Commit** `feat(database): no_mail_server hold and email_record_skipped`

---

### Task 3: Engine: check at the draft step and before Gmail

**Files:**

- Create: `apps/xjobs/src/modules/email/services/mail-server.ts`, holding `MAIL_SERVER_CHECK` and `MailServerCheck`
- Modify: `email-sends.repository.ts` (`HoldReason` gains `'no_mail_server'`; `DraftInput.toAddress: string`, selected as `s."toAddress"` in `loadForDraft`; `recordSkipped`), `testing/memory-email-sends.repository.ts` (`recordSkipped` records `recordSkipped:<reason>` and sets status `skipped`; `draftInput` fixtures gain `toAddress`), `email.module.ts` (provider `{ provide: MAIL_SERVER_CHECK, useValue: (a: string) => mailServerOf(a) }`), `email-draft.service.ts`, `email-send.service.ts`, `apps/xjobs/src/modules/email/README.md` (Flow step 3, the step-4 table, Outcomes)
- Test: `email-draft.service.spec.ts`, `email-send.service.spec.ts`

**Interfaces:**

- Consumes: `mailServerOf`, `MailServerAnswer` (Task 1); `email_record_held` with `no_mail_server` and `email_record_skipped` (Task 2).
- Produces:
  - `export const MAIL_SERVER_CHECK = Symbol('MAIL_SERVER_CHECK')`; `export type MailServerCheck = (address: string) => Promise<MailServerAnswer>`
  - `EmailSendsRepository.recordSkipped(id: string, reason: 'no_mail_server'): Promise<void>` (`SELECT 1 AS ok FROM email_record_skipped(...)`)
  - `EmailDraftService` constructor: a last parameter `@Inject(MAIL_SERVER_CHECK) mailServer: MailServerCheck`. `EmailSendService`: the same parameter right before the optional clock.

- [ ] **Step 1: Write the failing tests** (the specs' existing constructors pass `async () => 'yes'`; the new tests pass a fake that records its argument):
  - Draft: answer `no` → `{ result: 'held' }`, repo calls include `recordHeld:no_mail_server`, the writer was never called, and the check got the row's `toAddress`.
  - Draft: answer `unknown` → drafted as today.
  - Send, automatic row already drafted, the check answering `no` at send time → result `skipped`, `recordHeld:no_mail_server`, no Gmail call.
  - Send, hand row, `no` → result `skipped`, `recordSkipped:no_mail_server`, no Gmail call, no `recordHeld`.
  - Send, `unknown` → sent as today.
- [ ] **Step 2: Run them and see them fail** (`npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email`).
- [ ] **Step 3: Implement.** Draft: right after `loadForDraft` returns a row, `no` → `recordHeld(id, 'no_mail_server')`, log `Email ${id} (user ${userId}) held: no_mail_server`, return `held`. Send: in `sendClaimed`, after `loadForSend` and before `prepare`. On `no`, an automatic row → `this.hold(input, 'no_mail_server')`. A hand row → a private `skip(input)` that logs the id and the code, writes `recordSkipped` through `this.write('recordSkipped', ...)`, and returns `{ result: 'skipped', userId }`. Add the rows to the README (Outcomes: automatic `no` → held `no_mail_server`, `skipped`; hand `no` at send → skipped `no_mail_server`, `skipped`; `unknown` → as if checked `yes`).
- [ ] **Step 4: Run them and see them pass**, then `npx nx affected -t lint test typecheck build`.
- [ ] **Step 5: Commit** `feat(email): hold or skip a send to a domain with no mail server`

---

### Task 4: Web: refuse at the click and show the reason

**Files:**

- Modify: `apps/web/src/lib/posts/hand-send.ts` (`handSend` takes the check; `HAND_REASONS.no_mail_server`), `apps/web/src/app/(app)/actions.ts` (`handSendAction` passes `mailServerOf`), `apps/web/src/lib/posts/email-reason.ts` (`HELD_REASONS.no_mail_server`; the `email_settled` skipped case)
- Test: `hand-send.spec.ts`, `email-reason.spec.ts`, `apps/web/src/app/(app)/actions.spec.ts`

**Interfaces:**

- Consumes: `mailServerOf`, `MailServerAnswer` (Task 1). `hand-send.ts` uses only `import type` from `@xjobs/email/mail-server`: it is imported by the client `rescue-dialog.tsx`, so it must never import `node:dns` at runtime.
- Produces: `handSend(supabase: Client, input: unknown, checkDomain?: (address: string) => Promise<MailServerAnswer>): Promise<HandSendResult>`

- [ ] **Step 1: Write the failing tests**:
  - `handSend` with a check answering `no` → `{ ok: false, reason: 'no_mail_server' }`, and the rpc was not called.
  - With `unknown`, and with a check that rejects → the rpc is called (a throw counts as `unknown`).
  - `handReasonText('no_mail_server')` → `The address's domain has no mail server`.
  - `emailReasonText('email_settled', { settled: { status: 'held', maybeSent: false, reason: 'no_mail_server' } })` → `Email held: the address's domain has no mail server`.
  - The same with `status: 'skipped'` → `Not emailed: the address's domain has no mail server`; `skipped` with another reason still → `Not emailed`.
  - `actions.spec.ts`: `handSendAction` passes a check to `handSend` (mock `@xjobs/email/mail-server`).
- [ ] **Step 2: Run them and see them fail** (`npx nx test @xjobs/web -- src/lib/posts src/app`).
- [ ] **Step 3: Implement.** `handSend`: after the input parses and before the rpc, `no` returns the refusal; a throw from the check is caught as `unknown`. `handSendAction`: `handSend(supabase, input, (a) => mailServerOf(a))`.
- [ ] **Step 4: Run them and see them pass**, plus `npx nx run-many -t lint typecheck build -p @xjobs/web`. The build proves `node:dns` stays out of the client bundle.
- [ ] **Step 5: Commit** `feat(web): refuse a hand send to a domain with no mail server`

---

### Task 5: Branch check and PR

- [ ] **Step 1:** `npx nx affected -t lint test build typecheck` from the worktree; all green.
- [ ] **Step 2:** Push `git push -u origin docs/no-mail-server-spec` and open the PR to `main` with `gh pr create`. The body has the rollout: after merge and deploy, a hand send to an address on a domain with no MX is refused at the click with the copy above, and `email_sends` gains no new `failed` rows from it.
