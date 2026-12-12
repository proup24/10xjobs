# Pause after ticks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A search scope pauses only when it delivered new matches, then had N fully clean weekday collection ticks for the user, with no activity signal since the matches arrived.

**Architecture:** Collection writes one `collection_ticks` row per tick (planned builders, builders that finished cleanly). `pausedScopesCte` keeps being the only definition of a pause: it now finds each user's new matches since their last signal and counts the user's clean weekday ticks since the oldest one, against a per-scope N derived from each channel's cron schedule. The searches API adds the counts; the paused notice shows them.

**Tech Stack:** Prisma Next contract + migrations (Postgres), NestJS engine, `@xjobs/engine-client`, Next.js App Router, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-pause-after-ticks-design.md`

## Global Constraints

- One branch `feat/pause-after-ticks` from `main`, one PR to `main` (no stacked PRs). Work in a worktree, never in the shared main checkout.
- Scopes are exactly `'board' | 'indeed' | 'posts'`. Counted channel per scope: `board` → `LINKEDIN_JOB_BOARD`, `indeed` → `INDEED`, `posts` → `LINKEDIN_POSTS`. The trial channels (`LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY`) write ticks but are never counted. Greenhouse and Ashby write no ticks and never pause.
- N per scope = firings of the counted channel's `channelJobsConfig[channel].schedule` from Monday 00:00 to the following Wednesday 00:00 in the schedule's timezone. On `main`: board 6, indeed 6, posts 48. No config variable; `SEARCH_PAUSE_AFTER_HOURS` is removed everywhere outside `docs/superpowers/` (specs and plans are history).
- Weekday = `extract(isodow FROM "tickAt" AT TIME ZONE 'Africa/Casablanca') < 6` (Monday to Friday, Morocco time), for every scope. Tests keep tick times away from midnight (memory: Morocco tzdata split; never hardcode the offset).
- Activity signals are unchanged (`scope_signals` as today). Posts while Gmail is `sending` never pause. The expired-Gmail shortcut is removed.
- `collection_ticks` is engine-only: RLS on, no policies, no grants; no retention.
- Migrations: after `pnpm --filter @xjobs/database db:migration:plan`, set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the new migration's `to`, keeping every existing invariant. Then `pnpm db:reset` and `pnpm db:types` (CI diffs `database.types.ts`).
- PostgreSQL specs need `PROCESSOR_TEST_DATABASE_URL` (memory notes `processor-test-db-recipe`, `local-db-commands-env`); they skip without it, so run them, and migrate `processor_test` to the new contract first.
- Notice copy (exact), paused scopes only, no warning while running: `{n} new {match|matches} since {shortDate(newMatchesSince)}, and no activity over the {ticks} searches since. Mark a {job|post}, or resume now.` Titles, buttons and the posts Gmail notes (`Gmail stopped sending. Reconnect it, or mark a post.` / `Sending is paused. Turn it back on, or mark a post.`) stay as they are.
- UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens.

## Review Focus

1. An outage day: every run of a tick fails (Apify refusal), or the tick throws on input-form rejection or the all-empty rule. The row is still written, with empty `doneQueryIds`, and does not count (Task 2 `writes a tick with no done builders when the tick throws`).
2. A builder shared by two users: one user's other builder failed. The tick counts for the user whose builders all finished, not for the other (Task 3 `a shared tick counts per user`).
3. A user paused for weeks whose matched jobs closed or stopped being seen: the pause holds until a signal (Task 3 `a closed or 7-day-unseen match still holds the pause`).
4. A builder linked to the user after a tick: that tick is judged on the builders it planned, not on links made since (Task 3 `a builder linked after the tick does not spoil it`).
5. Deploy day: builders paused under the old rule wake on their first tick, because the table is empty (Task 3 `no ticks means no pause`; rollout check 2).

---

### Task 1: Pause tick counts from the schedules

**Files:**

- Create: `apps/xjobs/src/infrastructure/jobs/steps/collect/pause-ticks.ts`, `pause-ticks.spec.ts`
- Modify: `apps/xjobs/src/infrastructure/jobs/steps/collect/index.ts` (export)

**Interfaces:**

- Produces:
  - `export const COUNTED_CHANNEL: Record<SearchScope, Channel>` (board → `LINKEDIN_JOB_BOARD`, indeed → `INDEED`, posts → `LINKEDIN_POSTS`).
  - `export function firingsIn48WeekdayHours(schedule: { pattern: string; timezone: string }): number`
  - `export function pauseTicks(): Record<SearchScope, number>` (reads `channelJobsConfig[COUNTED_CHANNEL[scope]].schedule`).

- [ ] **Step 1: Failing tests** in `pause-ticks.spec.ts`:
  - `pauseTicks gives board 6, indeed 6, posts 48` → `expect(pauseTicks()).toEqual({ board: 6, indeed: 6, posts: 48 })`.
  - `counts an hourly weekday range` → `firingsIn48WeekdayHours({ pattern: '0 9-21 * * 1-5', timezone: 'Africa/Casablanca' })` is `26`.
  - `counts a stepped range` → `'0 9-21/3 * * 1-5'` is `10`.
  - `throws on a pattern with a minute other than 0 or a field it cannot read` → `'*/5 * * * *'` and `'0 8 L * *'` throw.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/infrastructure/jobs/steps/collect/pause-ticks.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** No new dependency (`cron-parser` is only transitive). Walk each UTC hour of a fixed reference span, Monday 2026-12-14 00:00 to Wednesday 2026-12-16 00:00 in the schedule's timezone, take the local hour, day-of-month, month and weekday with `Intl.DateTimeFormat`, and match the five fields. Support `*`, `n`, `a-b`, lists, and `/step` on `*` or a range; minute must be `0`. Anything else throws.
- [ ] **Step 4: Run** the spec. Expected: PASS.
- [ ] **Step 5: Commit** `feat(collect): pause tick counts from each channel's schedule`.

### Task 2: `collection_ticks` and the tick each collection writes

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (model `CollectionTick`, as in the spec's Data section), emitted `contract.d.ts` / `contract.json`
- Create: `libs/database/src/migrations/app/<timestamp>_collection_ticks/` (planned by `db:migration:plan`)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts` (regenerated)
- Modify: `apps/xjobs/src/modules/segments/repositories/segments.repository.ts` (abstract + Prisma `recordTick`), the fake under `apps/xjobs/src/modules/segments/testing/`
- Modify: `apps/xjobs/src/infrastructure/jobs/steps/collect/collection.service.ts`
- Test: `apps/xjobs/src/modules/segments/repositories/segments.postgres.spec.ts`, `apps/xjobs/src/infrastructure/jobs/tests/collection.service.spec.ts`

**Interfaces:**

- Produces:
  - `export interface NewCollectionTick { channel: Channel; tickAt: Date; plannedQueryIds: string[]; doneQueryIds: string[]; finishedAt: Date }`
  - `SearchSegmentsRepository.recordTick(tick: NewCollectionTick): Promise<void>`: inserts; on a `(channel, tickAt)` conflict it replaces the arrays and `finishedAt` (a retried tick with the same `until` cannot happen, but never fail on it).
  - The fake keeps `ticks: NewCollectionTick[]`.
  - Table `public.collection_ticks ("channel", "tickAt", "plannedQueryIds", "doneQueryIds", "finishedAt")`, read by Task 3.

The clean-finish rule (spec, "Successful tick"): a builder is done when it is a member (`outcome.searched`) of a run that was stored and not capped and not halved (a halved run's halves decide for its members), or it was skipped by its claim as `already-covered`. If the all-empty rule marks the tick's runs failed, or the tick throws (input-form rejection), `doneQueryIds` is empty. Everything else (failed, skipped `in-flight`, deferred for budget or shutdown, capped) is not done. `plannedQueryIds` is `runnableBuilders(...).builders` ids.

- [ ] **Step 1: Failing tests.**
  - `segments.postgres.spec.ts`: `recordTick stores one row per channel and tick time`; `recordTick on the same channel and tick time replaces it`.
  - `collection.service.spec.ts`, each asserting `segments.ticks` after `collect(channel)`:
    - `writes planned and done builders for a clean tick` (two segments stored → both segments' ids in both arrays, `tickAt` = the tick's `until`).
    - `leaves a failed segment's builders out of done`.
    - `leaves a capped run's builders out of done`.
    - `leaves budget-deferred builders out of done` (posts budget reached after the first segment).
    - `counts an already-covered claim skip as done and an in-flight one as not`.
    - `a halved run's builders are done only through their halves` (one half stored, one failed).
    - `writes a tick with no done builders when the tick throws` (all-empty rule, and input-form rejection; `collect` still rejects).
    - `a recordTick failure is logged and does not fail the tick`.
    - `writes no tick for Greenhouse or Ashby`.
- [ ] **Step 2: Run** `pnpm db:test` (database lib) and `npx nx test xjobs -- src/infrastructure/jobs/tests/collection.service.spec.ts`; the segments PostgreSQL spec with `PROCESSOR_TEST_DATABASE_URL`. Expected: FAIL.
- [ ] **Step 3: Implement.** Contract model, then `db:migration:plan`, advance `refs/db.json`, `db:reset`, `db:types`. In `collect`, wrap the body after `runnableBuilders` in `try … finally` that calls `recordTick` when `scopeOfChannel(channel)` is not null, catching and `logger.error`-ing its failure. Carry the done ids by extending `StoredRun` with `queryIds: string[]` and `halved: boolean` and the run outcome with `coveredIds: string[]` (claim skips with reason `already-covered`).
- [ ] **Step 4: Run** the specs, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(collect): log each tick's planned and cleanly finished builders`.

### Task 3: The pause rule counts clean ticks after new matches

**Files:**

- Modify: `apps/xjobs/src/modules/activity/activity.sql.ts` (`pausedScopesCte`), `activity.repository.ts`, `testing/fakes.ts`, `index.ts`
- Modify (callers): `apps/xjobs/src/infrastructure/jobs/steps/collect/collection.service.ts` (`runnableBuilders`), `apps/xjobs/src/modules/admin/posts-budget.service.ts`, `apps/xjobs/src/modules/activity/searches.controller.ts`
- Modify: `apps/xjobs/src/config/environment.validation.ts`, `validation.spec.ts`, `.env.example` (drop `SEARCH_PAUSE_AFTER_HOURS`)
- Test: `apps/xjobs/src/modules/activity/activity.postgres.spec.ts`, `activity.sql.spec.ts`, `collection.service.spec.ts`, `posts-budget.service.spec.ts`, `searches.controller.spec.ts`

**Interfaces:**

- Consumes: `pauseTicks()`, `COUNTED_CHANNEL` (Task 1); `collection_ticks` (Task 2).
- Produces:
  - `pausedScopesCte(raw: Raw, at: Date, ticks: Record<SearchScope, number>): Cte`. It still defines `search_scopes`, `scope_signals`, `gmail_states`, `paused_scopes`, and adds `new_matches ("userId", scope, "clockStart", count)` and `user_ticks ("userId", scope, n)`.
  - `ActivityRepository.pausedBuilderIds(channel, at, ticks: Record<SearchScope, number>)`, `userStates(userId, at, ticks)`.
  - `SearchesState` gains `newMatches: number`, `newMatchesSince: Date | null`, `ticks: number` (0, null, 0 when the scope has no new match).

The rule, from the spec ("The rule", "New match", "Successful tick"):

- `lastSignal` = max `scope_signals.at` ≤ `at` for (user, scope).
- New match: today's waiting-match conditions **minus** `j.status = 'active'`, the 7-day `lastSeenAt` filter and the closed/expiry filter, and with `m."decidedAt" > lastSignal` (any when null) and `<= at`. A post role counts only when `public.post_list_place(m."userId", m."jobId", false) = 'matches'` and it has no live rescue of itself or its post; the `post_email_pending` test goes.
- A tick counts for (user, scope) when its channel is `COUNTED_CHANNEL[scope]`, `"tickAt"` is in `(clockStart, at]` and a weekday, and the user's builders of that channel (linked to their published profiles at `at`) that appear in `plannedQueryIds` are non-empty and all in `doneQueryIds`.
- Paused when a new match exists, `n >= ticks[scope]`, and not (posts and Gmail `sending`).

- [ ] **Step 1: Failing tests** in `activity.postgres.spec.ts`. Replace the hour-window waiting tests and the `posts follow Gmail` expired case (their rule is gone); keep the signal cases, rewritten as "a signal after the match resets the clock". Add a helper `tick(channel, tickAt, planned, done)` that inserts into `collection_ticks`. Use `ticks = { board: 6, indeed: 6, posts: 48 }` and `at` on a Wednesday afternoon. Cases:
  - `no new match never pauses` (6 clean board ticks, empty list).
  - `pauses board after 6 clean weekday ticks since the oldest new match`; `does not pause after 5`.
  - `a tick at or before the oldest new match does not count`.
  - `a failed tick does not count` (user's builder in planned, not in done).
  - `a shared tick counts per user` (user A's two builders done; user B's second builder not done → A paused, B not).
  - `a builder linked after the tick does not spoil it`.
  - `a weekend tick does not count` (posts: 48 ticks spread so that Saturday/Sunday ones are needed to reach 48 → not paused).
  - `a trial channel tick does not count for board`.
  - `a signal after the oldest new match resets the clock` (for each signal: decision, review choice, Resume, switch turn-on, publish).
  - `a closed or 7-day-unseen match still holds the pause`.
  - `a post role in Held or Disqualified is not a new match`; `a rescued role is not a new match`.
  - `Gmail sending never pauses posts`; `expired Gmail pauses posts only by the rule` (no new match → not paused).
  - `no ticks means no pause` (old waiting match, no `collection_ticks` rows).
  - `userStates returns newMatches, newMatchesSince and ticks per scope`.
  - Keep and adapt: `keeps a shared builder runnable while one owner is active`, `a board builder ignores an owner paused only in posts`, `never pauses Greenhouse or Ashby builders`, `userStates: paused only when a builder of theirs in that scope is paused`, `resume records only its scope …`.
  - Unit specs: `runnableBuilders passes pauseTicks() to pausedBuilderIds` (collection), the same for posts budget and the controller; `validation.spec.ts` loses the `SEARCH_PAUSE_AFTER_HOURS` block.
- [ ] **Step 2: Run** the activity PostgreSQL spec (`PROCESSOR_TEST_DATABASE_URL=… npx vitest run --config apps/xjobs/vitest.config.mts src/modules/activity/activity.postgres.spec.ts` from `apps/xjobs`) and `npx nx test xjobs`. Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces. Update the `pausedScopesCte` doc comment to state the new rule (it is the definition). Run `EXPLAIN ANALYZE` of `pausedBuilderIds(LINKEDIN_POSTS, now, pauseTicks())` on the local stack seeded by `pnpm db:seed`. Add an index only if it asks for one.
- [ ] **Step 4: Run** the PostgreSQL spec, `npx nx test xjobs`, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(activity): pause only after clean weekday ticks since new matches`.

### Task 4: Searches API, client and the paused notice

**Files:**

- Modify: `apps/xjobs/src/modules/activity/searches.controller.ts`, `dto/searches-state.response.dto.ts`, `searches.controller.spec.ts`
- Modify: `libs/engine-client/src/client.ts` (`ScopeStateView`, `parseScopeState`), `client.spec.ts`
- Modify: `apps/web/src/components/matches/searches-notice.tsx`, `paused-notice.tsx`, and their specs
- Create: `docs/roadmap/phase-3-find-quality/<next number>-pause-after-ticks.md` (24 on `main` today; check it is free), with a line in that folder's README
- Modify: a dated amendment note at the end of the three specs the new spec amends

**Interfaces:**

- Consumes: `SearchesState` fields from Task 3.
- Produces:
  - API, per scope: `newMatches: number`, `newMatchesSince: string | null` (ISO), `ticks: number`, next to `paused` and `lastActiveAt`.
  - `type ScopeStateView = { paused: boolean; lastActiveAt: string | null; newMatches: number; newMatchesSince: string | null; ticks: number }`.
  - `PausedNotice({ scope, newMatches, newMatchesSince, ticks, gmail? })`.

- [ ] **Step 1: Failing tests.**
  - `searches.controller.spec.ts`: `returns newMatches, newMatchesSince and ticks per scope`.
  - `client.spec.ts`: `searchesState maps the new fields`; `searchesState rejects a scope without ticks`.
  - `paused-notice.spec.tsx`: `board shows "7 new matches since 9 Dec, and no activity over the 6 searches since. Mark a job, or resume now."`; `one match is singular` (`1 new match since …`); `posts says Mark a post`; `posts with gmail expired keeps the Reconnect Gmail note`.
  - `searches-notice.spec.tsx`: `passes the counts to the notice`; `renders nothing when the scope is not paused`.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/activity`, `npx nx test engine-client`, and `npx vitest run` for the two web spec files (from `apps/web`). Expected: FAIL.
- [ ] **Step 3: Implement.** Use the existing `shortDate` for the date. When `newMatchesSince` is null (not expected while paused), fall back to `No recent activity. Mark a {job|post}, or resume now.`.
- [ ] **Step 4: Run** the specs, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): paused notice names the new matches and clean searches`, then push `git push -u origin feat/pause-after-ticks` and open the PR with `gh pr create`. The PR body holds the rollout checks below.

## Rollout checks (PR body; owner runs on dev after merge and deploy)

1. The migration applied: `collection_ticks` exists, and the first ticks after deploy add one row per tick for each of `LINKEDIN_JOB_BOARD`, `INDEED`, `LINKEDIN_POSTS`. While Apify refuses runs, `doneQueryIds` is empty.
2. On the first tick of each scope, builders paused under the old rule wake (`pausedAt` cleared).
3. Once collection is healthy: a user with a new job board match and no activity pauses only after 6 clean weekday board ticks. Their notice shows the counts. A decision wakes them on the next tick.
4. Posts take about 3 weekdays to pause, because the daily budget ends collection early. This is expected, not a bug.
5. The owner removes `SEARCH_PAUSE_AFTER_HOURS` from the hosted `.env` if it is set.
