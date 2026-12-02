# Decisive Activity Signals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Only acts that say "keep searching" keep a user's searches running: job views and bare webhook callbacks stop counting, and turning a search switch on starts counting.

**Architecture:** The pause rule lives in one SQL fragment, `pausedUsersCte` (`apps/xjobs/src/modules/activity/activity.sql.ts`), and `userState.lastActiveAt` (`activity.repository.ts`) mirrors its signals. Remove the `job_views` and `webhook_callbacks` clauses from both, and add the three published-profile switch on-times. Waking, the Matches notice and the admin posts-budget report follow from the fragment with no change. No migration.

**Tech Stack:** NestJS engine, raw SQL through `@xjobs/database`, Vitest Postgres specs.

**Spec:** `docs/superpowers/specs/2026-12-01-decisive-activity-signals-design.md`

## Global Constraints

- Signals that count, in `(at − hours, at]`: `job_decisions."decidedAt"` (any status, any source), `match_reviews."createdAt"`, `users."searchesResumedAt"`, published `profiles."publishedAt"`, and published `profiles."boardSearchOnAt"`, `"postSearchOnAt"`, `"indeedSearchOnAt"`.
- No longer signals: `job_views."viewedAt"`, `webhook_callbacks."receivedAt"`.
- `job_views` and `webhook_callbacks` tables, the ping call and the Matches notice copy ("Mark a job, or resume now") stay as they are.
- `SEARCH_PAUSE_AFTER_HOURS` default (24) and the waiting-match condition are unchanged.
- One PR to `main` from branch `docs/decisive-activity-signals` (rename to `feat/decisive-activity-signals` when pushing). No grace step in the rollout.

## Review Focus

1. A switch turned on in a **draft** profile is not a signal (only published profiles count, as with `publishedAt`). Test in Task 1.
2. A switch turned on, then off again, inside the span still counts. The on-time is never cleared, and the act was explicit. Test in Task 1.
3. A webhook callback that wrote a decision still keeps the user active, through `job_decisions` (`source = 'webhook'`). Test in Task 1.
4. A paused user who turns a switch on wakes on the next tick, with no Resume. Test in Task 1.
5. A user whose only signals are views and pings shows `lastActiveAt` from an older real signal, or `null` when there is none. Test in Task 1.

---

### Task 1: The pause rule and its mirror

**Files:**

- Modify: `apps/xjobs/src/modules/activity/activity.sql.ts` (`pausedUsersCte` body and its doc comment)
- Modify: `apps/xjobs/src/modules/activity/activity.repository.ts` (`userState`'s `GREATEST`)
- Test: `apps/xjobs/src/modules/activity/activity.postgres.spec.ts`

**Interfaces:**

- Consumes: nothing new.
- Produces: no signature changes. `pausedBuilderIds(channel, at, hours)` and `userState(userId, at, hours)` keep their types.

Test database: `PROCESSOR_TEST_DATABASE_URL=postgresql://supabase_admin:postgres@127.0.0.1:54399/processor_test`. Check `docker ps -a` for `xjobs-processor-test` first, and migrate it to the current contract (`XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=<same url> pnpm db:migrate`). If it doesn't exist, use the recipe in `apps/xjobs/src/modules/processor/README.md`. Never drop schemas on a live shared container.

- [ ] **Step 1: Add a spec helper `seedSwitchOn(profileId: string, column: 'boardSearchOnAt' | 'postSearchOnAt' | 'indeedSearchOnAt', onAt: Date)`** that sets that column with a raw `UPDATE` (as `seedProfile` already does for the 2000-01-01 on-times). The trigger only rewrites on-times when a switch flips, so a direct update of the column holds.

- [ ] **Step 2: Rewrite the signal specs in `describe('each signal keeps the user active')`.**
  - Replace `a webhook callback` with `a bare webhook callback no longer counts`: `seedCallback(u.userId, hoursBefore(1))`, then `expect(await paused()).toEqual([u.builderId])`.
  - Replace `a job view` with `a job view no longer counts`: `seedView(u.userId, u.job.jobId, hoursBefore(1))`, then `expect(await paused()).toEqual([u.builderId])`.
  - Add `it.each(['boardSearchOnAt', 'postSearchOnAt', 'indeedSearchOnAt'])('turning on %s')`: `seedSwitchOn(u.profileId, column, hoursBefore(1))`, then `expect(await paused()).toEqual([])`.
  - Add `a switch turned on and off again still counts`: `seedSwitchOn(u.profileId, 'postSearchOnAt', hoursBefore(1))`, then set `"postSearch" = false` on the profile with a raw `UPDATE` (the trigger leaves the on-time alone when a switch turns off). Expect `[]`. The board builder stays linked, so the user is still judged.
  - Add `a switch turned on in a draft profile is not a signal`: `waitingUser(25)`, plus `seedProfile(u.userId, { state: 'draft' })` with `seedSwitchOn(draftId, 'boardSearchOnAt', hoursBefore(1))`. Expect `[u.builderId]`.
  - Add `a callback that wrote a decision counts`: `seedCallback(u.userId, hoursBefore(1))` and `seedDecision(u.userId, (await seedJob()).jobId, 'applied', hoursBefore(1))`, then set that decision's `source = 'webhook'` with a raw `UPDATE`. Expect `[]`.
  - Replace `a view wakes a paused user on the next tick` with `turning a switch on wakes a paused user on the next tick`. Same shape, with `seedSwitchOn(u.profileId, 'boardSearchOnAt', at + 60 s)` in place of the view.
  - In `not a signal exactly H hours before, nor one after the tick`, drop the callback and view rows. Add `seedSwitchOn(u.profileId, 'boardSearchOnAt', hoursBefore(H))` and `seedSwitchOn(u.profileId, 'indeedSearchOnAt', hoursBefore(-1))`. Expect `[u.builderId]`.

- [ ] **Step 3: Rewrite `userState: lastActiveAt is the latest signal`.**
  - The callback at 30 h no longer counts, so the first `toEqual` expects `lastActiveAt: hoursBefore(40)` (the expired decision).
  - The view at 20 h leaves it at `hoursBefore(40)`.
  - The review at 10 h moves it to `hoursBefore(10)`.
  - Then add `seedSwitchOn(profileId, 'indeedSearchOnAt', hoursBefore(5))`, which moves it to `hoursBefore(5)`.
  - Then add a switch on-time at 1 h on a draft profile, which leaves it at `hoursBefore(5)`.
  - Keep the unknown-user `null` case.
  - Add `userState: views and pings alone give no lastActiveAt`: a user with `seedProfile(userId, { publishedAt: null })`, one view and one callback. Expect `lastActiveAt: null`.

- [ ] **Step 4: Run the specs to verify the new cases fail**

Run: `PROCESSOR_TEST_DATABASE_URL=… npx nx test xjobs -- activity.postgres`
Expected: FAIL on the two "no longer counts" cases, the switch cases and the `lastActiveAt` cases. The suite must actually run (not skipped).

- [ ] **Step 5: Change `pausedUsersCte`.** Delete the `job_views` and `webhook_callbacks` `NOT EXISTS` clauses. Extend the published-profile `publishedAt` clause so it also matches when any of the three on-times falls in `(since, at]` (one `NOT EXISTS` over `profiles` with `OR`ed range tests). Update the doc comment: "the six activity signals" becomes "a decision of any status (from the app, email or a webhook's feedback), a review choice, a resume, or a published profile's `publishedAt` or switch turn-on", plus one line: "Job views and bare webhook callbacks are not signals (2026-12-01)."

- [ ] **Step 6: Change `userState`.** In its `GREATEST`, drop the `job_views` and `webhook_callbacks` subqueries. Replace the `publishedAt` subquery with `max(GREATEST(p."publishedAt", p."boardSearchOnAt", p."postSearchOnAt", p."indeedSearchOnAt"))` over published profiles. Update the `SearchesState.lastActiveAt` doc to say "of every pause signal".

- [ ] **Step 7: Run the specs to verify they pass**

Run: `PROCESSOR_TEST_DATABASE_URL=… npx nx test xjobs -- activity.postgres`, then `npx nx test xjobs` and `npx nx typecheck xjobs`.
Expected: all pass; the activity Postgres suite ran.

- [ ] **Step 8: Commit**

```bash
git add apps/xjobs/src/modules/activity
git commit -m "feat(activity): only decisive acts keep searches running"
```

### Task 2: Docs and roadmap

**Files:**

- Modify: `docs/webhooks.md` (the bold paragraph under "Calling back", and "Every `200` counts as activity…")
- Modify: `docs/superpowers/specs/2026-11-24-activity-signals-design.md`, `docs/superpowers/specs/2026-11-23-paused-searches-design.md` (dated amendment note at the end)
- Create: `docs/roadmap/phase-3-find-quality/14-decisive-activity-signals.md`
- Modify: `docs/roadmap/phase-3-find-quality/README.md` (slice table row 14)

- [ ] **Step 1: `docs/webhooks.md`.**
  - Replace the bold paragraph with: "**Searches pause once a match has waited 24 hours and you haven't acted on any job in that time.** A ping doesn't count. Report feedback (`applied` or `dismissed`) on jobs, or act in the app, to keep your searches running."
  - Replace "Every `200` counts as activity for the user, including `invalid`." with: "Only a `saved` result counts as activity, because it records a decision. `ok`, `already_decided`, `not_matched` and `invalid` don't."
  - Keep the ping section; it still tests the setup.

- [ ] **Step 2: Amendment notes.** Add a "## Amended 2026-12-01" section at the end of each earlier spec. Say that job views and bare webhook callbacks no longer count, that switch turn-ons do, and that the [decisive activity signals spec](2026-12-01-decisive-activity-signals-design.md) is the record.

- [ ] **Step 3: Roadmap slice 14.**
  - Write the file in the shape of `12-activity-signals.md`: where it came from (2026-12-01, a dev user with views only and no decisions since 11-21 kept 36 job board searches running), the owner's decisions, links to the spec and plan, and "Planned".
  - Add the rollout checks:
    1. On the first job board tick after the engine deploys, the views-only user's job board builders get `pausedAt`, and harvestapi runs per tick drop.
    2. After a Resume, a decision or a switch turn-on, they wake on the next tick.
  - Add the README row: `| 14 | [Decisive activity signals](14-decisive-activity-signals.md) | Harvest | Planned |`.

- [ ] **Step 4: Commit**

```bash
git add docs
git commit -m "docs: decisive activity signals in webhooks, specs and roadmap"
```
