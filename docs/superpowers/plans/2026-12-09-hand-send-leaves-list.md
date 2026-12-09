# A hand-sent role leaves the list at once: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a successful **Email by hand**, the role leaves the Social posts Matches and Review lists at once, the next post opens, and a reload agrees. The `applied` decision is still written only when Gmail accepts the email.

**Architecture:** One same-hash `rawSql` migration redefines `match_list_filtered`, which both `match_list_page` and `match_list_counts` read. On the posts scope's Matches and Review lists, it leaves out a job that has a live (`pending` or `sending`) hand email. In the web app, `useListDecisions` gets a `handSent` move that does a job decision's cache steps (leave, next job, invalidate) without saving anything. `HandSendControls` calls it through an `onSent` prop wired from `PostsView`.

**Tech Stack:** Postgres SQL functions (Prisma contract migrations), Next.js client components, TanStack Query, Vitest + Testing Library, `apps/db-tests` against the local Supabase stack.

**Spec:** `docs/superpowers/specs/2026-12-09-hand-send-leaves-list-design.md`

## Global Constraints

- Hide only rows with `source = 'hand'` and `status IN ('pending','sending')`, matched on `"jobId"` and `"userId" = auth.uid()`. Automatic rows never hide a job.
- Only the posts scope's `matches` and `review` lists. Disqualified and Junk are unchanged.
- `email_record_sent` and the `applied` decision are unchanged. Nothing records a decision at Send.
- Never edit an existing migration. The new function is the latest definition (`20261204T1716_paged_lists`), copied verbatim plus the stated change, with a header comment naming that source.
- Create the migration with `pnpm --filter @xjobs/database exec prisma migration new --name hand_send_leaves_list`. Use one same-hash `rawSql` with `operationClass: 'data'` and `invariantId: 'hand-send-leaves-list'`, and append the invariant to `libs/database/src/migrations/app/refs/db.json`, keeping every earlier one.
- Toast text and the 30-second Undo are unchanged: `Emailing <address> in 30s`.
- UI follows `apps/web/DESIGN.md`. No new components are needed.

## Review Focus

1. **The send is accepted, but the user already moved to another list or post.** The next job must open only if the sent job is still open, and only from the list it was sent from, as `decideJob` does. Test in Task 2: "a Send answered after the user opened another post leaves that post open".
2. **Undo after the row was refetched away.** The `dropJob` undo puts the row back only where it's missing. The lists are then invalidated, so the server, which no longer sees a live row, adds it back too. Test in Task 2: "Undo cancels the email and puts the row back".
3. **Undo answered `too_late`.** The row must stay gone, because the email is going out. Test in Task 2: "Undo too late leaves the row out".
4. **A refused Send** (`ok: false`): nothing leaves the list and the dialog stays open with its message. Test in Task 2: "a refused Send leaves the list as it was".
5. **A rescued role emailed through the rescue dialog's "Also email".** It too is hidden from Matches while its hand email is live, through the same SQL. Test in Task 1: "a rescued role with a pending hand email is not on Matches".

---

### Task 1: The lists skip a role whose hand email is live

**Files:**

- Create: `libs/database/src/migrations/app/<ts>_hand_send_leaves_list/` (via `prisma migration new`)
- Modify: `libs/database/src/migrations/app/refs/db.json` (append `hand-send-leaves-list`)
- Modify: `libs/database/src/migrations-step/plan-steps.spec.ts:162-166` (81 → 82 covered)
- Test: `apps/db-tests/src/match-list-page.db.spec.ts`, `apps/db-tests/src/match-list-counts.db.spec.ts`

**Interfaces:**

- Consumes: `seedSend` from `apps/db-tests/src/support/email-fixtures.ts` (`opts.source`, `opts.status`, `opts.job: { jobId, postJobId }`; add `'cancelled'` to its `status` union, which lacks it today), plus the posts fixtures already imported in `match-list-page.db.spec.ts` (`seedPost`, `seedPostRole`, `seedMatchOn`, `enablePostSearch`).
- Produces: `public.match_list_filtered(text, text, uuid, text)` with an unchanged signature, so `database.types.ts` doesn't change.

- [ ] **Step 1: Write the failing tests** in a new `describe('a live hand email', …)` in `match-list-page.db.spec.ts`. Each test seeds a user with a published profile with post search on, and a qualified post role (`seedPost` + `seedPostRole` + `seedMatchOn`).
  - `it('a role with a pending or sending hand email is on neither Matches nor Review')`: for each of `pending` and `sending`, a hand row on the role leaves `ids(user, { scope: 'posts', list: 'matches' })` without it. A review-outcome role with a hand row is missing from `list: 'review'`.
  - `it('a role whose hand email was cancelled, skipped or failed is back on Matches')`: `cancelled`, `skipped` and `failed` rows each leave the role in `matches`.
  - `it('a pending automatic email does not hide the role')`: `source: 'auto'`, `status: 'pending'` → the role is listed.
  - `it("another user's hand email does not hide the role")`: a second user's pending hand row on the same job → the role is still listed for the first user.
  - `it('a rescued role with a pending hand email is not on Matches')`: a rejected role rescued with `post_rescue`, then a pending hand row → missing from `matches`.

  In `match-list-counts.db.spec.ts`, add `it('a pending hand email lowers the posts Matches counts')`. With two qualified roles and one pending hand row, the `matches` row of `match_list_counts('posts', …)` has `count7d` 1 and `count24h` 1.

- [ ] **Step 2: Run them and see them fail**

  Run: `pnpm db:test -- match-list-page match-list-counts`
  Expected: the new hide tests FAIL (the role is listed). The "back on Matches", "automatic" and "another user" tests pass already.

- [ ] **Step 3: Write the migration.** Redefine `match_list_filtered` with its paged-lists body plus one extra `AND` in its `WHERE`. Keep the `REVOKE ... FROM PUBLIC, anon, authenticated`.

  ```sql
   AND NOT (p_scope = 'posts' AND p_list IN ('matches', 'review') AND EXISTS (
         SELECT 1 FROM public.email_sends e
          WHERE e."userId" = (SELECT auth.uid()) AND e."jobId" = k."jobId"
            AND e.source = 'hand' AND e.status IN ('pending', 'sending')))
  ```

  The existing `p_source` condition becomes `(p_source IS NULL OR EXISTS (...))`, wrapped in parentheses so the new `AND` binds correctly. Add a header comment like the one in `20261205T0026_post_send_fit_hand/migration.ts`: same hash, the invariant decides whether it runs, and re-add every earlier invariant. Self-emit with `node <dir>/migration.ts`, append the invariant to `refs/db.json`, and bump `plan-steps.spec.ts` to `all 82 covered` / `toHaveLength(82)`. Run `pnpm db:migrate` locally (the `processor_test` DB too, per its recipe).

- [ ] **Step 4: Run the tests and see them pass**

  Run: `pnpm db:test -- match-list-page match-list-counts` and `npx nx test database -- plan-steps`
  Expected: PASS. `pg_get_functiondef('public.match_list_filtered(text,text,uuid,text)'::regprocedure)` shows the `email_sends` clause.

- [ ] **Step 5: Confirm the types are unchanged.** Run `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`. Expected: no diff in `libs/database/src/supabase/database.types.ts`.

- [ ] **Step 6: Commit**: `feat(database): the posts lists skip a role whose hand email is live`

### Task 2: A sent role leaves the list and the next post opens

**Files:**

- Modify: `apps/web/src/lib/lists/use-list-decisions.ts` (add `handSent`)
- Modify: `apps/web/src/lib/lists/use-list-view.ts` (expose `handSent`)
- Modify: `apps/web/src/components/posts/hand-send-dialog.tsx` (`onSent` prop; component comment)
- Modify: `apps/web/src/components/posts/posts-view.tsx` (wire `onSent` through `OpenPost` → `handSendControl`)
- Modify: `apps/xjobs/src/modules/email/README.md:12`: after "the web app's \"Email by hand\"", add that the role leaves the Matches and Review lists while its hand email is pending or sending
- Test: `apps/web/src/components/posts/posts-view.spec.tsx`, `apps/web/src/components/posts/hand-send-dialog.spec.tsx`

**Interfaces:**

- Consumes: `dropJob`, `invalidateAfterDecision` and `cachedJobIds` (`cache-edits.ts`), `nextJob` (`components/matches/decision-feedback.ts`), and the private `leave`, `invalidate` and `sameList` inside `useListDecisions`.
- Produces:
  - `useListDecisions(...)` returns `{ decide, decideJob, handSent }`, where `handSent: (visibleJobIds: string[]) => (jobId: string) => Promise<() => Promise<void>>`. It resolves to `putBack`, which runs the `leave` undo and then `invalidate(jobId)`.
  - `ListView<S>.handSent: (jobId: string) => Promise<() => Promise<void>>`, bound to `cachedJobIds(qc, params)` at call time, like `decideJob`.
  - `HandSendControls({ jobId, onSent }: { jobId: string; onSent?: (jobId: string) => Promise<() => Promise<void>> })`.

- [ ] **Step 1: Write the failing tests** in `posts-view.spec.tsx`, in a new `describe('a hand Send', …)`. Open `q1` on Matches with `emailReason: 'location_unconfirmed'`, mock `loadHandOptionsAction` with an offer like `hand-send-dialog.spec.tsx`'s `options()` and `handSendAction` with `{ ok: true, id: 'send-1', dueAt }`, then click **Email by hand** → **Send**.
  - `it('the sent role leaves the list and the next post opens')`: the URL moves to the next Matches job after `q1` in the seeded order, `rowsOf('Matches')` no longer holds `q1`, and the Matches count in the List select is one lower.
  - `it('Undo cancels the email and puts the row back')`: call the toast's `action.onClick()` with `cancelHandSendAction` → `'cancelled'`. `q1` is listed again at its old position.
  - `it('Undo too late leaves the row out')`: `cancelHandSendAction` → `'too_late'`. `q1` stays out of the list.
  - `it('a refused Send leaves the list as it was')`: `handSendAction` → `{ ok: false, reason: 'sending_off' }`. The URL is unchanged, `q1` is still listed, and the dialog is still open.
  - `it('a Send answered after the user opened another post leaves that post open')`: hold `handSendAction` with `deferred()`, click another row, then resolve. The other post stays open and `q1` leaves the list.

  In `hand-send-dialog.spec.tsx`, update `sends to the only address, toasts with Undo, and Undo cancels`. Render with an `onSent` mock that resolves to a `putBack` mock. Expect `onSent` to be called with `JOB` after Send, `putBack` to be called after Undo answers `cancelled`, and `emailEnvKey()` to be invalidated. Drop the `jobKey('posts', JOB)` invalidation expectation, because the detail is dropped by `handSent`.

- [ ] **Step 2: Run them and see them fail**

  Run: `npx nx test web -- posts-view hand-send-dialog`
  Expected: the new view tests FAIL (the URL stays on `q1`, the row stays). The dialog test FAILS (`onSent` is never called).

- [ ] **Step 3: Implement `handSent` in `useListDecisions`.** Do what `decideJob` does with no save and no `movedToast`: `await leave(jobId, true)`, open `nextJob(visibleJobIds, jobId)` only when `current().job === jobId` and it's the same list (else `null` if still open), then `void invalidate(jobId, true)`. Return `putBack`. Extend the hook's doc comment by one line. Expose it from `useListView` as `handSent: (jobId) => handSent(cachedJobIds(qc, params))(jobId)`.

- [ ] **Step 4: Wire it.** `PostsView` passes `view.handSent` to `OpenPost` as `onHandSent`, which passes it to `handSendControl` and on to `<HandSendControls jobId onSent />`. In `HandSendControls.submit`, on `sent.ok`: close the dialog, invalidate `emailEnvKey()`, `const putBack = await onSent?.(jobId)`, then show the toast. Undo calls `cancelHand(sent.id)`; on `'cancelled'` it calls `putBack?.()` and invalidates `emailEnvKey()` and `jobKey('posts', jobId)`. Replace "The open post stays open." in the component comment with "The role then leaves the lists and the next post opens (`handSent`); Undo puts it back." Update the README line.

- [ ] **Step 5: Run the tests and see them pass**

  Run: `npx nx test web -- posts-view hand-send-dialog use-job-detail cache-edits`
  Expected: PASS.

- [ ] **Step 6: Run the full checks**

  Run: `npx nx affected -t lint test build typecheck`
  Expected: all green.

- [ ] **Step 7: Commit**: `feat(web): a hand-sent role leaves the list and the next post opens`

## After merge (dev)

1. The migration applies at deploy. Check that `pg_get_functiondef` of `match_list_filtered` on dev holds the `email_sends` clause (supabase-dev MCP, read-only).
2. Owner check: hand-send a held-back role. The row leaves, the next post opens, a reload within 30 seconds doesn't bring it back, and after the send the role is in Applications as applied.
