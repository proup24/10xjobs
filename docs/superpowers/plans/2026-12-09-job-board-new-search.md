# Job Board on the New Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The `LINKEDIN_JOB_BOARD` channel collects again on LinkedIn's new search (24-hour window, no level, no sort), and a run an actor rejects can no longer pass as an empty success.

**Architecture:** The harvestapi input mapper sends what the new search accepts. The job board and Indeed move to three weekday ticks. `CollectionService.collect` gains two checks around the segment loop: a free `validate-input` call on the tick's first input before any run, and, for channels that search at least 24 hours, a rule that fails the tick when every run came back empty. A read-only script exports the hourly data before the retention sweep deletes it.

**Tech Stack:** NestJS, TypeScript strict (nodenext), Vitest, `apify-client` 2.25.0, the repo's `@xjobs/database` raw SQL client.

**Spec:** `docs/superpowers/specs/2026-12-09-job-board-new-search-design.md`

## Global Constraints

- harvestapi input: `postedLimit: '24h'`, no `experienceLevel`, no `sortBy`.
- Schedule for `LINKEDIN_JOB_BOARD` and `INDEED`: `{ pattern: '0 10,14,18 * * 1-5', timezone: 'Africa/Casablanca' }`.
- Job board window: `{ initialHours: 24, overlapMinutes: 0, maximumHours: 24 }`, `resumeHours: 24`. It never widens past 24 hours.
- Indeed keeps its window (`initialHours: 24, overlapMinutes: 0, maximumHours: 72`, `resumeHours: 24`) and `COLLECTION_DAILY_BUDGET_USD_INDEED` (default 1).
- `COLLECTION_DAILY_BUDGET_USD` default: `9`.
- Trial channels (`LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY`) keep today's config exactly: `schedule: { pattern: '0 9-21 * * 1-5', timezone: 'Africa/Casablanca' }`, `window: { initialHours: 1, overlapMinutes: 0, maximumHours: 1 }`, `resumeHours: 1`.
- The all-empty rule covers `LINKEDIN_JOB_BOARD` and `INDEED` only, never `LINKEDIN_POSTS`.
- A tick failed by either check never calls `rememberSplits` or `pruneSplits`.
- The status message of a stored 0-row run goes in `search_segment_runs.error`. A stored run already sets `error` for `incomplete` (`collection.service.ts`, `run.error = result.incomplete`), so a non-null `error` on a `succeeded` run is an existing pattern. `incomplete` wins when both are set.
- Error texts, exactly:
  - form check: `` `Input rejected by ${actor}'s input form: ${reason}` ``
  - all empty: `` `Every run of this tick returned 0 rows; the actor may have rejected the input. Status: ${statusMessage ?? 'none'}` ``
- The worktree has no `node_modules`: run `pnpm install` at the repo root of the worktree before the first test.

## Review Focus

1. **A tick with some runs empty and some with rows** must leave every run `succeeded`: quiet Morocco searches are normal (Task 5 test `keeps a tick with any rows`).
2. **A tick where every planned segment was skipped (budget, pause, shutdown) or failed** must not trip the all-empty rule. Nothing was stored, so the existing all-failed throw or a quiet skip applies (Task 5 test `ignores skipped and failed segments`).
3. **The form-check call itself fails** (network, 5xx, 429): the tick must still run (Task 4 test `runs the tick when the check cannot run`).
4. **A halved search** (a full run split into halves within one tick) counts every stored half as a run for the all-empty rule (Task 5 test `counts halves as runs`).
5. **A channel with nothing to run** (no builders) makes no validate-input call and doesn't throw (Task 4 test `skips the check with no segments`).

---

### Task 1: harvestapi input on the new search

**Files:**

- Modify: `apps/xjobs/src/modules/collectors/providers/mappers/linkedin-job-board.mapper.ts` (`HarvestJobSearchInput`, `toHarvestJobSearchInput`, remove `mergedExperienceLevel`)
- Modify: `apps/xjobs/src/modules/collectors/providers/linkedin-job-board.collector.ts` (drop the `experienceLevel` override in `input`, fix the "last hour" and "newest first" comments)
- Modify: `apps/xjobs/src/scripts/split-check/logic.ts` (drop its `mergedExperienceLevel` use, near line 95)
- Test: the mapper's and collector's existing spec files beside them (find with `ls apps/xjobs/src/modules/collectors/providers/**/*.spec.ts`), and `split-check`'s spec

**Interfaces:**

- Produces: `HarvestJobSearchInput = { jobTitles: string[]; geoIds: string[]; workplaceType?: string[]; postedLimit: '24h'; maxItems: number }`. `toHarvestJobSearchInput(keyword, params, maxItems)` keeps its signature and ignores `params.experienceLevel`. `harvestGroupKey` and `linkedinGroupKey` are unchanged (`linkedinGroupKey` stays: the trial channels and `actor-compare` use it).

- [ ] **Step 1: Write the failing tests**

```ts
it('asks the new search for the past 24 hours, with no level and no sort', () => {
  const input = toHarvestJobSearchInput('engineer', { geoId: '100506914', experienceLevel: '3,4', workType: '2' }, 1000);
  expect(input).toEqual({
    jobTitles: ['engineer'],
    geoIds: ['100506914'],
    workplaceType: ['remote'],
    postedLimit: '24h',
    maxItems: 1000,
  });
});
```

In the collector spec, assert that the input passed to `actor.run` for a segment whose members have `experienceLevel: '3'` and `'4'` has no `experienceLevel` and no `sortBy` key, and `postedLimit: '24h'`. Update the existing assertions that expect `'1h'`, `sortBy` or a merged level. Remove the `mergedExperienceLevel` tests.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx nx test xjobs -- linkedin-job-board split-check`
Expected: FAIL on `postedLimit` (`'1h'`) and the extra keys.

- [ ] **Step 3: Implement**

Change the interface and mapper as above. Delete `mergedExperienceLevel` and the `EXPERIENCE`-to-input mapping in `toHarvestJobSearchInput`. Keep `EXPERIENCE`, which `groupKey(…, true)` still uses. In `split-check/logic.ts`, stop passing a level. Comments: the collector asks for the past 24 hours, and `rank` is dataset order (the new search has no sort).

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx nx test xjobs -- linkedin-job-board split-check` and `npx nx typecheck xjobs`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git commit -am "fix(collectors): harvestapi input for LinkedIn's new job search"
```

### Task 2: Schedule, window and budget

**Files:**

- Modify: `apps/xjobs/src/infrastructure/jobs/steps/collect/config.ts`
- Modify: `apps/xjobs/src/config/environment.validation.ts:158` (`COLLECTION_DAILY_BUDGET_USD` default)
- Modify: `apps/xjobs/src/infrastructure/jobs/steps/collect/collection.service.ts` (the tick-length warning and its `LINKEDIN_JOB_BOARD_TICK_LIMIT_MS`)
- Modify: `.env.example` if it lists `COLLECTION_DAILY_BUDGET_USD`
- Test: `apps/xjobs/src/infrastructure/jobs/tests/collection.service.spec.ts` (`describe('channelJobsConfig')`, `describe('LinkedIn job board tick length')`)

**Interfaces:**

- Produces: `ChannelJobConfig` gains `failWhenAllEmpty: boolean` (Task 5 reads it). `true` for `LINKEDIN_JOB_BOARD` and `INDEED`, `false` for every other channel (set it in `hourly` as `false`).

- [ ] **Step 1: Write the failing tests**

```ts
it('collects LinkedIn jobs at 10, 14 and 18 Morocco time over the past 24 hours', () => {
  expect(channelJobsConfig[Channel.LINKEDIN_JOB_BOARD]).toMatchObject({
    schedule: { pattern: '0 10,14,18 * * 1-5', timezone: 'Africa/Casablanca' },
    window: { initialHours: 24, overlapMinutes: 0, maximumHours: 24 },
    resumeHours: 24,
    failWhenAllEmpty: true,
  });
});
it('collects Indeed at the same ticks, widening to 72 hours after a gap', () => {
  expect(channelJobsConfig[Channel.INDEED]).toMatchObject({
    schedule: { pattern: '0 10,14,18 * * 1-5', timezone: 'Africa/Casablanca' },
    window: { initialHours: 24, overlapMinutes: 0, maximumHours: 72 },
    resumeHours: 24,
    failWhenAllEmpty: true,
  });
});
it('keeps the trial channels on their hourly one-hour config', () => {
  for (const channel of [Channel.LINKEDIN_JOB_BOARD_CHEAP, Channel.LINKEDIN_JOB_BOARD_BEBITY])
    expect(channelJobsConfig[channel]).toMatchObject({
      schedule: { pattern: '0 9-21 * * 1-5', timezone: 'Africa/Casablanca' },
      window: { initialHours: 1, overlapMinutes: 0, maximumHours: 1 },
      resumeHours: 1,
      failWhenAllEmpty: false,
    });
});
it('leaves posts out of the all-empty rule', () => {
  expect(channelJobsConfig[Channel.LINKEDIN_POSTS].failWhenAllEmpty).toBe(false);
});
```

Add a budget default test wherever the environment validation is tested: parsing an env without `COLLECTION_DAILY_BUDGET_USD` gives `9`. Replace the old `'collects LinkedIn jobs hourly 09-21…'` test.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx nx test xjobs -- collection.service environment`
Expected: FAIL on the patterns, the window and the default.

- [ ] **Step 3: Implement**

- Add `linkedinJobBoardTrial` (today's `linkedinJobBoard` values) for the two trial channels, with a comment saying they build old-search URLs and are broken on the new search.
- Make `linkedinJobBoard` the new schedule, window and `resumeHours`, with `failWhenAllEmpty: true`.
- Give `indeed` the new pattern and `failWhenAllEmpty: true`, and update its comment.
- Set the default to 9.
- **The tick-length warning:** a 24-hour search loses nothing when a tick runs long, so delete it and its constant and test.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx nx test xjobs -- collection.service environment` and `npx nx typecheck xjobs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(collect): job board and Indeed at 10, 14 and 18 on a 24-hour window, \$9 budget"
```

### Task 3: Store the actor's status message on empty runs

**Files:**

- Modify: `apps/xjobs/src/modules/collectors/providers/apify/apify.provider.ts` (`ApifyRunResult`, `run`)
- Modify: `apps/xjobs/src/modules/collectors/types/collector.ts` (`SegmentResult`)
- Modify: `linkedin-job-board.collector.ts`, `linkedin-posts.collector.ts`, `indeed.collector.ts`, and the two trial collectors (pass it through)
- Modify: `collection.service.ts` (where a stored run is built, next to `run.error = result.incomplete`)
- Test: `apify.provider.spec.ts`, `collection.service.spec.ts`

**Interfaces:**

- Produces: `ApifyRunResult.statusMessage: string | null` (from `run.statusMessage`, null when absent or empty). `SegmentResult.statusMessage?: string | null`.

- [ ] **Step 1: Write the failing tests**

- Provider: `run` returns `statusMessage: 'Finished! Total 0 results'` when the finished run has that `statusMessage`, and `null` when it has none.
- Service: `it('stores the status message of an empty run as its error')`. A job board segment whose collector returns `fetched: 0, statusMessage: 'Input not supported'` is recorded `succeeded` with `error: 'Input not supported'`. A run with rows keeps `error: null`. A run with `incomplete` set keeps the `incomplete` text.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx nx test xjobs -- apify.provider collection.service`
Expected: FAIL.

- [ ] **Step 3: Implement**

Read `run.statusMessage` in `run`. Each collector copies `statusMessage` from the actor result into its `SegmentResult`. In the service, a stored run with `result.fetched === 0` and no `incomplete` sets `run.error = result.statusMessage ?? null`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx nx test xjobs -- apify.provider collection.service linkedin indeed`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(collect): keep the actor's status message on empty runs"
```

### Task 4: Check the tick's input against the actor's form

**Files:**

- Modify: `apify.provider.ts` (add `validateInput`)
- Modify: `linkedin-job-board.collector.ts`, `linkedin-posts.collector.ts`, `indeed.collector.ts` (add a public `inputFor`, used by `collect` too, so the checked input is the one sent)
- Modify: `collection.service.ts` (`collect`, a private `inputFor` switch beside `fetch`)
- Test: `apify.provider.spec.ts`, `collection.service.spec.ts` (new `describe('CollectionService input form check')`)

**Interfaces:**

- Produces:
  - `ApifyActorProvider.validateInput(actor: string, input: Record<string, unknown>): Promise<InputCheck>`, where `type InputCheck = { valid: true } | { valid: false; reason: string }`. A `400` `ApifyApiError` from `POST …/validate-input` becomes `{ valid: false, reason: error.message }`. A `false` answer becomes `{ valid: false, reason: 'the input does not fit the input form' }`. Any other error is thrown.
  - On each of the three collectors: `inputFor(segment: SegmentSearch): { actor: string; input: Record<string, unknown> }`. The posts collector's version doesn't need `maxChargeUsd`.
  - In the service: `private inputFor(segment: SegmentSearch): { actor: string; input: Record<string, unknown> } | null`, which returns null for Greenhouse, Ashby and the trial channels (no check).

- [ ] **Step 1: Write the failing tests**

- Provider: a mocked client whose `actor().validateInput` resolves `true` gives `{ valid: true }`. One that rejects with an `ApifyApiError` of status 400 and message `"postedLimit" "1h" is not supported` gives `{ valid: false, reason: <that message> }`. One that rejects with status 503 throws.
- Service:
  - `it('records every planned segment as failed at no cost when the form rejects the input')`: `apify.validateInput` resolves `{ valid: false, reason: 'postedLimit 1h is not supported' }`. `collect(LINKEDIN_JOB_BOARD)` rejects. The collector's `collect` is never called. Each planned segment is recorded `failed` with `costMicroUsd: 0` and `error: "Input rejected by harvestapi/linkedin-job-search's input form: postedLimit 1h is not supported"`. `splits` is untouched.
  - `it('runs the tick when the check cannot run')`: `validateInput` rejects with `new Error('network')`. The segments run as usual, and a warning is logged.
  - `it('checks once per tick')`: with three segments, `validateInput` is called once, with the first segment's input.
  - `it('skips the check with no segments')`: no builders means no call and no throw.
  - Extend the test harness's `apify` fake with `validateInput: vi.fn(async () => ({ valid: true }))` so the existing tests pass unchanged.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx nx test xjobs -- apify.provider collection.service`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `collect`, after planning, when `segments.length > 0` and `inputFor` gives an input for `buildSearch(channel, segments[0], { since: until − window.initialHours, until }, <the run cap>)`, call `validateInput` once.

- **Invalid:** record every planned segment through the same path a failed run takes (`recordFailure` with `costMicroUsd: 0`, no claim needed), and throw `` `${channel} input rejected: ${reason}` `` before the loop and before any split call.
- **Thrown:** warn `` `${channel} input form check could not run: ${message}` `` and go on.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx nx test xjobs -- apify.provider collection.service linkedin indeed`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(collect): check each tick's input against the actor's input form"
```

### Task 5: Fail a tick whose every run came back empty

**Files:**

- Modify: `apps/xjobs/src/modules/segments/repositories/segments.repository.ts` (abstract method and Postgres implementation)
- Modify: `apps/xjobs/src/modules/segments/testing/fakes.ts`
- Modify: `collection.service.ts` (`collect`, `collectSegment`, `runSegment`'s outcome)
- Test: `collection.service.spec.ts` (new `describe('CollectionService all-empty ticks')`), `segments.postgres.spec.ts`

**Interfaces:**

- Consumes: `ChannelJobConfig.failWhenAllEmpty` (Task 2), `SegmentResult.statusMessage` (Task 3).
- Produces: `SearchSegmentsRepository.markRunsFailed(runIds: string[], error: string): Promise<void>`, which sets `status = 'failed'` and `error` on those runs only, and changes nothing else (batches and cursors stay). `runSegment`'s outcome gains `runId: string` and `statusMessage: string | null`.

- [ ] **Step 1: Write the failing tests**

- `it('fails every run of a job board tick that returned 0 rows')`: two segments, both stored with `fetched: 0`, the first with `statusMessage: 'unsupported'`. `collect` rejects. `markRunsFailed` is called with both run ids and `'Every run of this tick returned 0 rows; the actor may have rejected the input. Status: unsupported'`. `rememberSplits` and `pruneSplits` are not called (spy on `splits`).
- `it('keeps a tick with any rows')`: one run with 0 rows and one with 5. Nothing is marked, and `collect` resolves.
- `it('ignores skipped and failed segments')`: one stored empty run and one budget-deferred segment means the rule fires on the one stored run. Only deferred or failed segments means no `markRunsFailed`, and today's behaviour stays.
- `it('counts halves as runs')`: a full run halved into two empty halves means three stored runs, all marked.
- `it('leaves posts out')`: the same all-empty tick on `LINKEDIN_POSTS` resolves, with nothing marked.
- Postgres: `markRunsFailed` flips status and error on the given ids only.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx nx test xjobs -- collection.service segments`
Expected: FAIL.

- [ ] **Step 3: Implement**

`collectSegment` pushes each stored outcome's `{ runId, fetched, statusMessage }` into a per-tick list that `collect` owns, passed in the same way `group` and `budget` are. After the loop, before the split calls:

```
if config.failWhenAllEmpty and list not empty and every fetched === 0:
  markRunsFailed(ids, text with list[0].statusMessage)
  throw new Error(`${channel} tick failed: every run returned 0 rows`)
```

The Postgres version updates by id in one statement.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx nx test xjobs -- collection.service segments`. The Postgres spec needs the local stack: `npx nx test xjobs -- segments.postgres`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(collect): fail a job board or Indeed tick whose every run is empty"
```

### Task 6: `db:hourly-export`

**Files:**

- Create: `apps/xjobs/src/scripts/hourly-export.ts`
- Create: `apps/xjobs/src/scripts/hourly-export-sql.ts` (the queries and a pure `toExport(rows)` shaper)
- Create: `apps/xjobs/src/scripts/hourly-export-sql.spec.ts`
- Modify: `apps/xjobs/package.json` (script `db:hourly-export`, the same `tsx` command as `db:post-sample`)
- Check: `tmp/` is git-ignored (`git check-ignore tmp/hourly-export/x`)

**Interfaces:**

- Produces: the command `pnpm --filter @xjobs/xjobs db:hourly-export -- [--from 2026-11-16] [--to 2026-12-05] [--out tmp/hourly-export]`. It writes four JSON files under `--out`:
  - `runs.json`: `search_segment_runs` where `channel = 'LINKEDIN_JOB_BOARD'` and `startedAt` is in `[from, to)`, all columns.
  - `batches.json`: their `collection_batches`.
  - `sightings.json`: `raw_item_sightings` of those batches (`batchId, rawItemId, queryId, rank, observedAt`).
  - `jobs.json`: one row per sighted raw item: `rawItemId, sourceKey, rawFirstSeenAt, jobId, jobFirstSeenAt, postedAt` (from `normalized_jobs`, else the latest raw payload's `postedDate`), and `bestOutcome`: `'qualified' | 'review' | null`, the best `job_matches.outcome` across profiles, with qualified above review.
- The script runs SELECTs only. It follows `post-sample.ts`: `captureRemoteOptIn` before loading env, then `assertLocalDatabase`, which refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1`.

- [ ] **Step 1: Write the failing test**

`toExport` picks `bestOutcome: 'qualified'` when a job has both qualified and review matches, `'review'` when only review, `null` when none. It takes `postedAt` from the normalized job when present, else from the payload.

- [ ] **Step 2: Run it and see it fail**

Run: `npx nx test xjobs -- hourly-export`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement**

First check the payload field name for the posted time: `SELECT jsonb_object_keys(payload) FROM raw_item_versions v JOIN raw_items i ON i."latestVersionId" = v.id WHERE i.channel = 'LINKEDIN_JOB_BOARD' LIMIT 40`. Use the field the normalizer reads for `postedAt` (grep `postedAt` in the job board normalizer) and name it in a comment. Log each file's row count.

- [ ] **Step 4: Run it locally**

Run: `npx nx test xjobs -- hourly-export`, then `pnpm --filter @xjobs/xjobs db:hourly-export` against the local stack.
Expected: PASS, and four files (possibly empty locally).

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/scripts/hourly-export*.ts apps/xjobs/package.json
git commit -m "feat(scripts): db:hourly-export of the job board's hourly runs"
```

### Task 7: Docs

**Files:**

- Modify: `CLAUDE.md`:
  - the `worker-<channel>` line: `linkedin-job-board` runs at 10:00, 14:00 and 18:00 Morocco time on weekdays over the past 24 hours, under `COLLECTION_DAILY_BUDGET_USD` (default $9); `indeed` runs at the same ticks; the trial channels are broken on LinkedIn's new search.
  - a new `db:hourly-export` line: read-only, run once before retention's first run, remote needs `XJOBS_ALLOW_REMOTE_DB=1`.
- Modify: `apps/xjobs/src/modules/collectors/README.md`: harvestapi's input, the form check, the all-empty rule (job board and Indeed), and the status message in `error`.
- Modify: `deploy/engine/README.md`, only if it states the job board's schedule or budget (grep `9-21` and `COLLECTION_DAILY_BUDGET_USD`).
- Modify: `docs/roadmap/phase-8-run-control/01-job-board-new-search.md` (status `Building (PR #…)`), and the slice table in `docs/roadmap/phase-8-run-control/README.md`.

- [ ] **Step 1: Make the edits.** Also grep for leftover `9-21` and `'1h'` mentions of the job board: `git grep -n "9-21\|postedLimit" -- '*.md' apps/xjobs/src`.
- [ ] **Step 2: Run what CI runs**

Run: `npx nx affected -t lint test build typecheck --base=origin/main`
Expected: all green.

- [ ] **Step 3: Commit**

```bash
git commit -am "docs: job board on LinkedIn's new search"
```

## Rollout (after merge; from the spec)

1. The engine deploys on merge.
2. Run `XJOBS_ALLOW_REMOTE_DB=1 pnpm --filter @xjobs/xjobs db:hourly-export` against dev, and keep `tmp/hourly-export/`.
3. Owner: the hosted `.env` doesn't pin `COLLECTION_DAILY_BUDGET_USD` to 3.
4. After the first 10:00 tick: runs `succeeded` with rows, no form-check failure, and Europe remote's rows, cap and `searchTotals`.
5. End of the first day: spend against $9, all three ticks ran, the remote share in remote searches, and harvestapi's status message on an empty run.
