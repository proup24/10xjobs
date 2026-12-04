# Dollar budgets only Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the post extraction count cap (`POST_EXTRACTION_DAILY_CAP`) so only pauses and dollar budgets stop post processing.

**Architecture:** The cap lives in `ProcessorGuard.check('post')`, one config field, one sweep branch, one service helper and one controller mapping. All of it goes; posts then pass the same guard as listings (pause, `PROCESSOR_DAILY_BUDGET_USD`). No new budget is added.

**Tech Stack:** NestJS engine (`apps/xjobs`), TypeScript strict, Vitest, zod env schema.

**Spec:** `docs/superpowers/specs/2026-12-04-dollar-budgets-only-design.md`

## Global Constraints

- No new env variable and no new budget. `PROCESSOR_DAILY_BUDGET_USD` keeps default `0` (no cap).
- A post refused by the guard (`paused` or `over_budget`) still goes back to `pending` with `refundAttempt: true`.
- Pending posts stay claimed newest `firstSeenAt` first (`listPendingPosts` unchanged).
- Status endpoint keeps `posts.callsToday` and `posts.estimatedCostTodayUsd`; `posts.dailyCap` is removed.
- No migration, no data change: posts `pending` with the old cap error are plain `pending` and the sweep takes them.

## Review Focus

- More than 250 post calls already logged today (the old cap): a post must still be processed. Test in Task 1 (guard and service).
- Over budget while posts are pending: the sweep lists no posts and a post that reaches `runPost` goes back to `pending`, attempt refunded. Test in Task 1 (service).
- `processNow` on a post while over budget: throws `ProcessorBlockedError('over_budget')` from the guard path (the 429 mapping for `over_budget` stays). Test in Task 1 (service).
- A stale `POST_EXTRACTION_DAILY_CAP=…` in an env file: parsing still succeeds and the key is dropped. Test in Task 1 (validation spec).
- Listings still queue before posts in one sweep (priority unchanged). Covered by the existing "sweeps the waiting listings first, then the posts" spec; keep it.

---

### Task 1: Remove the post cap from the engine

**Files:**

- Modify: `apps/xjobs/src/config/environment.validation.ts:253` (drop `POST_EXTRACTION_DAILY_CAP`)
- Modify: `apps/xjobs/src/modules/processor/config/processor.config.ts:26` (drop `postDailyCap`)
- Modify: `apps/xjobs/src/modules/processor/processor.module.ts:92`
- Modify: `apps/xjobs/src/modules/processor/services/processor-guard.service.ts` (`GuardBlock`, `check`, `postCapReached`, doc comment)
- Modify: `apps/xjobs/src/modules/processor/services/processor.service.ts` (`ProcessorStatus.posts.dailyCap`, `ProcessorBlockedError` message, `processNow`, `status`, `isPostCapReached`, `runPost`'s `guard.check('post')` call and its doc comment "the cap")
- Modify: `apps/xjobs/src/modules/processor/controllers/processor.controller.ts:155`
- Modify: `apps/xjobs/src/infrastructure/jobs/steps/process/processor.ts` (`ProcessJobDeps.service`, sweep posts branch and its comment)
- Modify: `apps/xjobs/src/scripts/processor-eval.ts:345`, `apps/xjobs/src/scripts/processor-golden-draft.ts:72`
- Test: `processor-guard.service.spec.ts`, `processor.service.spec.ts`, `processor.controller.spec.ts`, `infrastructure/jobs/steps/process/processor.spec.ts`, `config/validation.spec.ts`; drop `postDailyCap: 250` from the config fixtures in `extraction-pipeline.service.spec.ts`, `generation.service.spec.ts`, `post-store.service.spec.ts`, `post-pipeline.service.spec.ts`, `golden/posts/score-posts.spec.ts`, `golden/posts/run-posts.spec.ts`

**Interfaces:**

- Produces: `type GuardBlock = 'paused' | 'over_budget'`; `ProcessorGuard.check(): Promise<GuardBlock | null>` (no `docType` parameter); `ProcessorGuard.postCallsToday()` and `spentToday(docType?)` unchanged; `ProcessorService.isPostCapReached` removed; `ProcessJobDeps.service: Pick<ProcessorService, 'process' | 'isPaused'>`; `ProcessorStatus.posts: { callsToday: number; estimatedCostTodayUsd: number }`; `ProcessOutcome` no longer includes `'post_cap'` (it is `GuardBlock`-derived; follow the type).

- [ ] **Step 1: Rewrite the specs to the new behaviour**
  - `processor-guard.service.spec.ts`: replace the cap `describe` (lines ~255-306) with one test `'does not limit post calls: 300 logged today, check() is null'`: `postCalls(repo, 300)`, guard with `dailyBudgetUsd: 0`, `expect(guard.check()).resolves.toBeNull()`. Remove `postDailyCap` from the fixture. Any `check('post')` / `check('listing')` call becomes `check()`.
  - `processor.service.spec.ts`: replace the three post-cap tests (~1181-1230) with:
    - `'over budget: a post goes back to pending with the attempt given back'`: config `dailyBudgetUsd: 0.01` and a non-eval attempt logged today costing ≥ 0.01 (same way the guard spec's `postCalls` records attempts); `process('post-1')` resolves `'over_budget'`; `extraction.calls` length 0; job `{ processingStatus: 'pending', processingAttempts: 0 }`; `processingError` is `"Today's processing budget is spent"`.
    - `'processNow on a post while over budget throws ProcessorBlockedError(over_budget), the job left pending'`.
    - `'a post is processed with 300 post calls already logged today'`: resolves `'processed'`.
  - Status tests (~751, ~775): expected `posts` is `{ callsToday, estimatedCostTodayUsd }`, no `dailyCap`.
  - `processor.controller.spec.ts`: drop the `post_cap` row (~56) and the test throwing `post_cap` (~97); keep `over_budget` → 429.
  - `processor.spec.ts` (sweep): delete `'sweeps listings only while the post cap is reached'` and `isPostCapReached` from `deps()`; add `'lists posts whenever it lists listings'`: no cap mock, `listPendingPosts` called with `processSweepConfig.limit`. Keep the over-budget sweep test (posts not listed when over budget); add it if missing: `dailyBudgetUsd: 1`, `spendSince` → 1, `listPendingPosts` not called, `enqueued: 0`.
  - `config/validation.spec.ts`: `'ignores a leftover POST_EXTRACTION_DAILY_CAP'`: `validateWorkerProcessEnvironment({ ...worker, WORKER_ROLE: 'processor', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', POST_EXTRACTION_DAILY_CAP: '250' })` does not throw and the result has no `POST_EXTRACTION_DAILY_CAP` key.

- [ ] **Step 2: Run the specs to see them fail**

  Run: `npx nx test xjobs -- processor-guard processor.service processor.controller steps/process/processor validation`
  Expected: FAIL (type errors on `postDailyCap`/`check()` arity, and the 300-calls tests return `post_cap`).

- [ ] **Step 3: Remove the cap from the code**

  Delete the env key, config field, module wiring and script lines. In the guard, `check()` returns `'paused'`, then `'over_budget'`, else `null`; delete `postCapReached`; the doc comment keeps the overshoot note for the budget only. In the service, `ProcessorBlockedError` has two messages (paused / budget), `processNow` drops its `post_cap` throw (its doc comment: a guard block leaves the job `pending` and returns the outcome), `runPost` calls `guard.check()`. In the sweep, `posts = await deps.repo.listPendingPosts(processSweepConfig.limit)` unconditionally (still after the pause and budget returns); update the comment to drop the cap sentence. Controller maps only `over_budget` to 429.

- [ ] **Step 4: Check nothing references the cap**

  Run: `grep -rn "postDailyCap\|post_cap\|POST_EXTRACTION_DAILY_CAP\|isPostCapReached\|dailyCap" apps/xjobs/src`
  Expected: no output.

- [ ] **Step 5: Run the engine checks**

  Run: `npx nx run-many -t test typecheck lint -p xjobs`
  Expected: all pass.

- [ ] **Step 6: Commit**

  `git commit -am "feat(processor): drop the daily post extraction cap"` (with the session's attribution lines).

### Task 2: Docs and roadmap

**Files:**

- Modify: `.env.example:115-116` (delete the cap comment and variable)
- Modify: `deploy/engine/README.md` (delete the `### Post extraction cap` section, ~231-233)
- Modify: `apps/xjobs/src/modules/processor/README.md` (line 9: drop "While today's post cap is reached (or is 0) the sweep lists no posts." and change "at 00:00 UTC after a cap" to "after a pause or a spent budget"; line 31: replace the **Cap.** bullet with **Budget.** "Posts count toward `PROCESSOR_DAILY_BUDGET_USD` with listings; no count limits them. When paused or over budget a post goes back to `pending` with its attempt given back."; line 66: drop "or today's post cap is reached")
- Modify: `docs/roadmap/platform/05-dollar-budgets-only.md` (Status: `Built (PR open). Spec: [dollar budgets only](../../superpowers/specs/2026-12-04-dollar-budgets-only-design.md).` and answer the open questions with the spec's decisions, one line each)
- Modify: `docs/roadmap/platform/README.md:4,22` (05 built, PR open)

- [ ] **Step 1: Edit the files above**

- [ ] **Step 2: Check nothing outside history references the cap**

  Run: `git grep -n "POST_EXTRACTION_DAILY_CAP\|post cap\|post_cap" -- . ':!docs/superpowers' ':!docs/roadmap/platform/05-dollar-budgets-only.md'`
  Expected: no output (old specs and plans under `docs/superpowers` stay as history).

- [ ] **Step 3: Run the deploy tests and format check**

  Run: `pnpm test:deploy && npx prettier --check .env.example deploy/engine/README.md apps/xjobs/src/modules/processor/README.md docs/roadmap/platform`
  Expected: pass.

- [ ] **Step 4: Commit**

  `git commit -am "docs: remove the post extraction cap"` (with attribution lines).

## Rollout (after merge, dev)

1. The deploy picks up the backlog: pending posts with "Today's post extraction cap is reached" fall to the 141 out-of-scope ones within about an hour.
2. Next UTC day: `processing_attempts` with `docType = 'post'` by hour show calls after 00:12 UTC.
