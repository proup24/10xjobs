# Data Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A daily engine sweep, and a `db:retention` command, that delete jobs unseen for 30 days (unless held by an application or email in the last 180 days) and every row and batch file older than 30 days that a kept job doesn't need.

**Architecture:** A new `modules/retention` module: a config, one `RetentionRepository` (raw SQL, one method pair per step) and a `RetentionService` that runs the steps in foreign-key order in small transactions under a time budget. A `retention` BullMQ queue on the match worker runs it daily; a script runs it by hand.

**Tech Stack:** NestJS, BullMQ, the project's raw-SQL database client (`db.raw.sql`), Vitest (unit specs and `*.postgres.spec.ts` against `PROCESSOR_TEST_DATABASE_URL`).

**Spec:** `docs/superpowers/specs/2026-12-08-data-retention-design.md`

## Global Constraints

- `windowDays: 30`, `appliedHoldDays: 180`, `batchSize: 500`, `budgetMs: 600_000` (10 minutes), schedule `30 4 * * *` in `UTC`, `enabled: false`.
- No schema migration. Nothing in the Prisma contract changes except the `mergedIntoId` comment.
- The schedule registers only with `XJOBS_RUN_SCHEDULES=1` and `enabled: true`.
- The command refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1` (`captureRemoteOptIn` then `assertLocalDatabase`, as `scripts/archive-actor-jobs.ts`).
- One unit of jobs is deleted in one transaction; no other transaction deletes more than `batchSize` rows.
- Webhook retention, users' own settings, companies and vocabulary tables are not touched.

## Review Focus

1. **A unit with one held member** (a merged copy emailed 3 months ago, a role applied to while its post went unseen): the whole unit stays. Test in Task 2.
2. **A merge chain plus post roles in one unit** (role → post → merged into another post): deleting it must not hit a `RESTRICT` error. Test in Task 2.
3. **A kept job's current state**: its latest raw version, the version its source points at, its current extraction and the extraction its match or facts point at all survive the history steps, even when older than 30 days. Test in Task 1.
4. **The sweep runs out of time mid-step**: it stops cleanly, reports `budgetHit: true`, and the next run finishes the work. Test in Task 4.
5. **A batch row a kept version still points at**: the row stays; its file is deleted; the segment run stays. Test in Task 3.

## File Structure

- `apps/xjobs/src/modules/retention/config/retention.config.ts`: the numbers above.
- `apps/xjobs/src/modules/retention/retention.types.ts`: step names, cutoffs, report types.
- `apps/xjobs/src/modules/retention/retention.repository.ts`: abstract class and `PrismaRetentionRepository` (all SQL).
- `apps/xjobs/src/modules/retention/retention.service.ts`: order, loops, budget, files, report.
- `apps/xjobs/src/modules/retention/retention.module.ts`, `index.ts`.
- `apps/xjobs/src/infrastructure/jobs/steps/retention/` (`queue.service.ts`, `processor.ts`, `index.ts`): the queue, like `steps/rates/`.
- `apps/xjobs/src/infrastructure/worker/scheduler.ts`, `match.service.ts`: the daily schedule.
- `apps/xjobs/src/scripts/retention.ts`: the command.

---

### Task 1: Config, types and the history steps

**Files:**

- Create: `apps/xjobs/src/modules/retention/config/retention.config.ts`, `retention.types.ts`, `retention.repository.ts`
- Test: `apps/xjobs/src/modules/retention/retention.postgres.spec.ts`

**Interfaces:**

- Produces:

  ```ts
  export const RETENTION = { windowDays: 30, appliedHoldDays: 180, batchSize: 500, budgetMs: 600_000, fileCatchUpDays: 14, schedule: { pattern: '30 4 * * *', timezone: 'UTC' }, enabled: false } as const;
  export type RetentionStep = 'sightings' | 'rawVersions' | 'normalizedVersions' | 'extractions' | 'attempts' | 'units' | 'orphanRawItems' | 'batches' | 'segmentRuns';
  export interface RetentionCutoffs {
    window: Date;
    hold: Date;
  } // now − 30 d, now − 180 d
  export function retentionCutoffs(now: Date): RetentionCutoffs;
  export abstract class RetentionRepository {
    /** Rows the step would delete now (for `units`: jobs). */
    abstract count(step: RetentionStep, c: RetentionCutoffs): Promise<number>;
    /** Deletes at most `limit` rows (for `units`: at most `limit` units, each in its own transaction); returns rows (jobs) deleted. */
    abstract deleteSome(step: RetentionStep, c: RetentionCutoffs, limit: number): Promise<number>;
  }
  ```

  `PrismaRetentionRepository` takes `DatabaseService`. This task implements the five history steps; the others throw `Error('not implemented')` until Tasks 2 and 3.

- [ ] **Step 1: Write the failing Postgres spec** (seed rows like `processor/repositories/archive.postgres.spec.ts`; `now = 2026-12-08T00:00Z`, old = 40 days before, recent = 5 days before). One `it` per rule:
  - `sightings`: deletes sightings whose batch's `observedAt` is old; keeps recent ones. `count` equals what `deleteSome` then deletes.
  - `rawVersions`: deletes an old version that is not `latestVersionId` and no source reaches; keeps an old version that is `latestVersionId`; keeps an old version a `normalized_job_sources` row reaches through its normalized version.
  - `normalizedVersions`: deletes an old one no source points at; keeps an old one a source points at; keeps a recent unreferenced one.
  - `extractions`: deletes an old non-current extraction nothing points at; keeps the current one, one a match points at, one `job_facts` points at, one a `job_fact_conflicts` row points at, and a recent one.
  - `attempts`: deletes old rows (eval and not), keeps recent ones.
  - `deleteSome(step, c, 2)` deletes at most 2 rows.

- [ ] **Step 2: Run it and see it fail**

Run: `PROCESSOR_TEST_DATABASE_URL=… npx nx test xjobs -- retention.postgres`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement the config, types and the five steps.** Each `deleteSome` is `DELETE … WHERE id IN (SELECT id … LIMIT $limit) RETURNING id`; `count` shares the same `WHERE`. Sightings select through `collection_batches."observedAt"` so the `(batchId, …)` unique index is used.

- [ ] **Step 4: Run the spec and see it pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit** `feat(retention): config and history steps`

---

### Task 2: Units of jobs

**Files:**

- Modify: `apps/xjobs/src/modules/retention/retention.repository.ts`
- Test: `apps/xjobs/src/modules/retention/retention.postgres.spec.ts`

**Interfaces:**

- Consumes: Task 1's repository.
- Produces: the `units` step of `count` and `deleteSome`.

A unit is every job whose root is the same, where `root(j)` follows `parentJobId` and `mergedIntoId` until neither is set:

```sql
WITH RECURSIVE up(id, root, depth) AS (
  SELECT id, id, 0 FROM normalized_jobs
  UNION ALL
  SELECT up.id, COALESCE(j."parentJobId", j."mergedIntoId"), up.depth + 1
  FROM up JOIN normalized_jobs j ON j.id = up.root
  WHERE COALESCE(j."parentJobId", j."mergedIntoId") IS NOT NULL)
-- keep the row with the greatest depth per id: (id, root, depth)
```

A unit is held when any member has `lastSeenAt >= c.window`, an `applied` `job_decisions` row with `decidedAt >= c.hold`, or an `email_sends` row (as `jobId` or `postJobId`, any status) with `createdAt >= c.hold`. Deleting one unit, in one transaction: delete its `processing_attempts`, `job_facts`, `job_fact_conflicts`, `job_matches`; set `currentExtractionId = NULL`; delete its `job_extractions` and `normalized_job_sources`; then delete its jobs by depth, deepest first, one `DELETE` per depth (the job keys are `RESTRICT`).

- [ ] **Step 1: Add failing specs:**
  - A single job last seen 40 days ago with a dismissed decision, a match, facts, an extraction and an attempt: `deleteSome('units', c, 10)` returns 1; all of those rows are gone.
  - Last seen 5 days ago: kept.
  - Applied 100 days ago, last seen 40 days ago: kept. Applied 200 days ago: deleted.
  - An `email_sends` row with status `failed`, created 100 days ago, on the post (as `postJobId`): the post and its roles are kept.
  - A role last seen 40 days ago whose post was seen 5 days ago: kept.
  - Job A merged into B, B's role R merged into A's role: all last seen 40 days ago except one held member → nothing deleted; with no held member → all deleted with no error; `count('units')` before equals the jobs deleted.
  - `deleteSome('units', c, 1)` with two deletable units deletes only one unit.

- [ ] **Step 2: Run and see them fail.** Expected: FAIL (`not implemented`).

- [ ] **Step 3: Implement the `units` step** as above.

- [ ] **Step 4: Run and see them pass.**

- [ ] **Step 5: Commit** `feat(retention): delete unseen units of jobs`

---

### Task 3: Raw items, batches, segment runs and batch files

**Files:**

- Modify: `apps/xjobs/src/modules/retention/retention.repository.ts`, `retention.types.ts`
- Test: `apps/xjobs/src/modules/retention/retention.postgres.spec.ts`

**Interfaces:**

- Produces:
  ```ts
  /** (channel, UTC day) folders of batches observed in [from, c.window); `from` null means no lower bound. */
  abstract batchFileFolders(c: RetentionCutoffs, from: Date | null): Promise<{ channel: string; day: string }[]>;
  ```
  The folder prefix is `${channel}/${day}`, matching `batchStorageKey` in `modules/ingest/utils/batch-file.ts`.

Rules: `orphanRawItems` deletes raw items no `normalized_job_sources` row points at with `lastSeenAt < c.window`. `batches` deletes batch rows with `observedAt < c.window` that no sighting and no version (`firstBatchId`) points at. `segmentRuns` deletes runs with `startedAt < c.window` that no batch points at.

- [ ] **Step 1: Add failing specs:**
  - An old raw item with no source is deleted (its versions and sightings go with it); an old one with a source stays; a recent one with no source stays.
  - An old batch nothing points at is deleted, then its segment run; an old batch a kept version's `firstBatchId` points at stays, and so does its segment run.
  - `batchFileFolders(c, from)` returns each `(channel, day)` once, only for batches in the range; with `from = null` it returns all old ones.

- [ ] **Step 2: Run and see them fail.**

- [ ] **Step 3: Implement the three steps and `batchFileFolders`.**

- [ ] **Step 4: Run and see them pass.**

- [ ] **Step 5: Commit** `feat(retention): raw items, batches and segment runs`

---

### Task 4: The service

**Files:**

- Create: `apps/xjobs/src/modules/retention/retention.service.ts`, `retention.module.ts`, `index.ts`
- Test: `apps/xjobs/src/modules/retention/retention.service.spec.ts`

**Interfaces:**

- Consumes: `RetentionRepository` (Tasks 1–3), `StorageService.deletePrefix`, `ingestConfig.bucket` (`'collection-batches'`).
- Produces:
  ```ts
  export const RETENTION_ORDER: RetentionStep[] = ['sightings', 'rawVersions', 'normalizedVersions', 'extractions', 'attempts', 'units', 'orphanRawItems', 'batches', 'segmentRuns'];
  export interface RetentionStepReport {
    step: RetentionStep | 'batchFiles';
    deleted: number;
    ms: number;
  }
  export interface RetentionReport {
    dryRun: boolean;
    steps: RetentionStepReport[];
    budgetHit: boolean;
  }
  export interface RetentionRunOptions {
    now: Date;
    dryRun: boolean;
    budgetMs: number | null;
    fileCatchUpDays: number | null;
  }
  class RetentionService {
    run(o: RetentionRunOptions): Promise<RetentionReport>;
  }
  ```
  `RetentionModule` imports `DatabaseModule` and the storage module, provides the service and `{ provide: RetentionRepository, useClass: PrismaRetentionRepository }`, exports the service.

Order: the history and `units` steps, then the batch files (`batchFileFolders` with `from = window − fileCatchUpDays` days, or `null`; one `deletePrefix` per folder; `deleted` counts folders), then `orphanRawItems`, `batches`, `segmentRuns`. Each step loops `deleteSome(step, c, RETENTION.batchSize)` until it returns less than `batchSize` or the budget is spent. A dry run calls `count` per step and `batchFileFolders` and deletes nothing.

- [ ] **Step 1: Write failing unit specs** with a fake repository (`vi.fn`) and a fake storage:
  - Runs the steps in `RETENTION_ORDER` with the batch files between `units` and `orphanRawItems`; the report lists them in that order.
  - Loops a step while it returns 500 and stops at the first smaller result.
  - With `budgetMs: 1000` and a clock that passes 1000 ms during `extractions`: stops, `budgetHit: true`, later steps not called.
  - Dry run: only `count` and `batchFileFolders` are called; `deleteSome` and `deletePrefix` never.
  - `fileCatchUpDays: 14` passes `from = window − 14 d`; `null` passes `null`.
  - Calls `deletePrefix('collection-batches', 'linkedin-job-board/2026-10-20')` for that folder.

- [ ] **Step 2: Run them and see them fail.** Run: `npx nx test xjobs -- retention.service`. Expected: FAIL.

- [ ] **Step 3: Implement the service and module.** Take the clock through an injectable `now: () => number` (default `Date.now`) so the budget test needs no timers.

- [ ] **Step 4: Run them and see them pass.**

- [ ] **Step 5: Commit** `feat(retention): the sweep service`

---

### Task 5: The `db:retention` command

**Files:**

- Create: `apps/xjobs/src/scripts/retention.ts`, `apps/xjobs/src/scripts/retention.spec.ts`
- Modify: `apps/xjobs/package.json` (`"db:retention": "tsx --conditions=@xjobs/source --tsconfig tsconfig.app.json src/scripts/retention.ts"`)
- Modify: `apps/xjobs/src/modules/retention/retention.repository.ts` (`sizes`)

**Interfaces:**

- Produces:
  ```ts
  export function parseRetentionArgs(argv: string[]): { sizes: boolean; dryRun: boolean };
  // repository:
  abstract sizes(): Promise<{ table: string; rows: number; bytes: number }[]>; // biggest first
  ```

`--sizes`: rows (`count(*)`) and `pg_total_relation_size` of `raw_item_versions`, `raw_item_sightings`, `raw_items`, `normalized_versions`, `normalized_jobs`, `normalized_job_sources`, `job_extractions`, `processing_attempts`, `job_matches`, `collection_batches`, `search_segment_runs`, plus the batch file count (one per `collection_batches` row; storage has no list call, so no file size — my call). `--dry-run`: `run({ dryRun: true, … })`. No flag: `run({ dryRun: false, budgetMs: null, fileCatchUpDays: null, … })`, ignoring `enabled`, for the first cloud run. Prints one line per step.

- [ ] **Step 1: Failing spec for `parseRetentionArgs`:** `[]` → both false; `['--', '--sizes']` → sizes; `['--dry-run']` → dryRun; `['--sizes', '--dry-run']` throws; `['--x']` throws `Unknown argument --x`.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement the parser, `sizes()` and `main()`** (build the service outside Nest like `archive-actor-jobs.ts` builds its client; the storage service as the ingest scripts build it).
- [ ] **Step 4: Run it and see it pass; then on the local stack run `pnpm --filter @xjobs/xjobs db:retention -- --sizes` and `-- --dry-run`.** Expected: the tables listed biggest first; one line per step; no row count changes.
- [ ] **Step 5: Commit** `feat(retention): db:retention command`

---

### Task 6: The daily schedule

**Files:**

- Create: `apps/xjobs/src/infrastructure/jobs/steps/retention/{queue.service.ts,processor.ts,index.ts,processor.spec.ts}`
- Modify: `apps/xjobs/src/infrastructure/worker/scheduler.ts`, `apps/xjobs/src/infrastructure/worker/match.service.ts` (and its module imports `RetentionModule`)
- Test: the scheduler spec next to `scheduler.ts`

**Interfaces:**

- Produces: `RETENTION_QUEUE = 'retention'`, `RETENTION_SWEEP_JOB = 'sweep'`, `processRetentionJob(job, { service }): Promise<RetentionReport>`, `syncRetentionScheduler(queue, run: boolean): Promise<'scheduled' | 'removed'>`.

The scheduled run is `run({ now: new Date(), dryRun: false, budgetMs: RETENTION.budgetMs, fileCatchUpDays: RETENTION.fileCatchUpDays })`. The match worker calls `syncRetentionScheduler(queue, this.runSchedules && RETENTION.enabled)` and logs `Retention sweep: ${JSON.stringify(report)}`, as it does for rates.

- [ ] **Step 1: Failing specs:** `processRetentionJob` runs the sweep for `sweep` and throws `UnrecoverableError` for any other name (as `steps/rates/processor.spec.ts`); `syncRetentionScheduler(queue, true)` upserts `{ pattern: '30 4 * * *', tz: 'UTC' }`, `false` removes it.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement and wire into `match.service.ts`.**
- [ ] **Step 4: Run them and `npx nx affected -t lint test build typecheck`.** Expected: all green.
- [ ] **Step 5: Commit** `feat(retention): daily sweep on the match worker`

---

### Task 7: Docs

**Files:**

- Modify: `CLAUDE.md` (Commands: `db:retention -- [--sizes | --dry-run]`, what each does, the remote guard, that a bare run sweeps everything with no time limit)
- Modify: `deploy/engine/README.md` (§8: the daily sweep at 04:30 UTC, `RETENTION.enabled`, its log line, and the rollout: sizes, dry run, one hand run on the cloud, then `enabled: true`)
- Modify: the header comments of `scripts/actor-compare.ts`, `scripts/place-coverage.ts`, `modules/processor/repositories/auto-silence.repository.ts`, `modules/processor/repositories/archive.repository.ts`: they see only 30 days of sightings
- Modify: `scripts/actor-compare` `--since` default: the later of the first trial batch and now − 30 days
- Modify: `libs/database/src/contract/contract.prisma` comment on `mergedIntoId`: merged jobs are deleted with their unit (no schema change; `db:migration:plan` must plan nothing)
- Modify: `docs/roadmap/platform/06-data-retention.md` and `README.md` status: Plan written, then Built (PR #…)

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Run `pnpm --filter @xjobs/database db:migration:plan`.** Expected: no new migration.
- [ ] **Step 3: Run `npx prettier --check` on the changed docs.** Expected: clean.
- [ ] **Step 4: Commit** `docs(retention): command, sweep and 30-day history`

---

## After merge (owner, by hand)

1. `db:retention -- --sizes` and `-- --dry-run` on dev and on the cloud; paste the numbers in the PR.
2. `XJOBS_ALLOW_REMOTE_DB=1 pnpm --filter @xjobs/xjobs db:retention` on the cloud once.
3. Set `enabled: true` in a small follow-up PR.
