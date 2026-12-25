# Ingest writes only what changed, PR A, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A job seen again writes only the job columns that changed (none of the large values on a seen-times-only sighting), slice 28's input trigger runs only when an input column is named, and a company save with no change writes nothing.

**Architecture:** `remerge` is split into a pure merge (`mergeJob`) and a write that sends only the columns `changedColumns` finds different from the row read at the start of `remerge`. A trigger-only migration adds an `UPDATE OF` column list to `normalized_jobs_input_version`. `upsertCompany` gains a `WHERE` on its `DO UPDATE` and a fallback read of the id.

**Tech Stack:** TypeScript (strict, nodenext), Prisma Next ORM and raw SQL (`tx.raw.sql`), PostgreSQL 17 (Supabase), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-ingest-writes-only-changes-design.md` (PR A section).

## Global Constraints

- Start only once slice 28 PR 1 (`feat/match-requests`) is merged and live on dev. Branch `feat/ingest-writes-only-changes` from `main` in a new worktree (`.worktrees/ingest-writes`); never stack on slice 28's branch. Paths and line numbers below are from `feat/match-requests` at `3cd13353`; re-check them on `main`.
- No change in what is decided, shown or sent. When in doubt, a column counts as changed.
- No new lock in `remerge` (spec: concurrency, author's call).
- `remerge` compares against the row read at the start of `remerge` itself.
- `updatedAt` still moves on any write (ORM `@onUpdate`).
- The `companies` seen-time window is one day: write when `EXCLUDED."lastSeenAt" > companies."lastSeenAt" + interval '1 day'` or `EXCLUDED."firstSeenAt" < companies."firstSeenAt" - interval '1 day'`.
- Input trigger column list: `JOB_FACT_INPUT_COLUMNS` (`libs/database/src/matches/match-inputs.ts`) plus `places`, `expiresAt`, `factsInputVersion`.
- Migrations: create with `pnpm --filter @xjobs/database exec prisma migration new --name <slug>`, edit only the `operations` getter, self-emit with `node <dir>/migration.ts`. Same-hash raw-SQL shape as `libs/database/src/migrations/app/20261217T0744_one_week_list/migration.ts`. Add the new invariant to `libs/database/src/migrations/app/refs/db.json`, keeping every existing one, and bump the invariant count in `libs/database/src/migrations-step/plan-steps.spec.ts` ("real history from empty"). Run `pnpm db:types` and confirm `database.types.ts` does not change.
- Ingest Postgres specs need `INGEST_TEST_DATABASE_URL` (an `ingest_test` database, recipe in `apps/xjobs/src/modules/processor/README.md`, migrated to the new migration). They skip without it, and CI never runs them: run them locally. `apps/db-tests` runs with `pnpm db:test` against the local stack (`pnpm db:reset` first).

## Review Focus

1. **jsonb key order:** `fieldSources`, `places` or `postSources` read back from Postgres with keys in a different order than the merge built them must count as unchanged, or every sighting still rewrites (Task 1 `jsonb values with different key order are unchanged`).
2. **`undefined` inside JSON:** a merge object with an `undefined` property (dropped by `JSON.stringify` when stored) must equal the stored value without that key (Task 1 `an undefined object property equals a missing key`).
3. **Two remerges in one transaction** (stray trial twins call `remerge` twice): the second must see the first's write and send nothing (Task 2 `a second remerge in the same transaction writes nothing`).
4. **A rebuilt or revived job:** after `db:renormalize`, a link move or a revive from `merged`, the stored row must equal a full merge, or a skipped column leaves stale data (Task 2 `after <scenario> the row equals its merge`, added to four existing tests).
5. **A company inserted concurrently** by another transaction, then skipped by the `WHERE`: `upsertCompany` must still return its id, not throw (Task 4 `returns the id when the save writes nothing`).

---

### Task 1: `changedColumns`, the comparison helper

**Files:**

- Create: `apps/xjobs/src/modules/ingest/repositories/changed-columns.ts`
- Test: `apps/xjobs/src/modules/ingest/repositories/changed-columns.spec.ts`

**Interfaces:**

- Produces:
  - `export function changedColumns<T extends Record<string, unknown>>(stored: T, next: Partial<T>, jsonColumns: ReadonlySet<string>): Partial<T>`: the entries of `next` whose value differs from `stored`'s. A key whose `next` value is `undefined` is not sent (as the ORM does today).
  - `export const JOB_JSON_COLUMNS: ReadonlySet<string>` = `fieldSources`, `postSources`, `places`.

Comparison rules, by the `next` value:

- `Date`: equal only to a `Date` with the same `getTime()`.
- `null`: equal only to `null`.
- A key in `jsonColumns`: compare the canonical JSON of both sides. Canonical means `JSON.parse(JSON.stringify(v))`, then objects with keys sorted recursively, array order kept.
- string, number, boolean: `===`.
- Arrays outside `jsonColumns`: same length, and each element equal by these rules.
- Anything else: changed.

- [ ] **Step 1: Write the failing tests** (`describe('changedColumns')`):
  - `it('returns nothing when every value is equal')`: strings, ints, booleans, `null`s, `Date`s with equal times. Expect `{}`.
  - `it('returns only lastSeenAt when only the seen time moved')`: `stored.lastSeenAt = t1`, `next.lastSeenAt = t2`, everything else equal. Expect `{ lastSeenAt: t2 }`.
  - `it('compares dates by time, not identity')`: `new Date(t1.getTime())` vs `t1` is unchanged.
  - `it('null and empty string differ')`: `descriptionText: ''` vs `null` gives `{ descriptionText: '' }`.
  - `it('jsonb values with different key order are unchanged')`: `{ a: 1, b: { c: 2, d: 3 } }` vs `{ b: { d: 3, c: 2 }, a: 1 }` under `JOB_JSON_COLUMNS`. Expect `{}`.
  - `it('an undefined object property equals a missing key')`: `places: [{ city: 'Rabat', state: undefined }]` vs `[{ city: 'Rabat' }]`. Expect `{}`.
  - `it('array order in jsonb matters')`: `places` `[A, B]` vs `[B, A]` is changed.
  - `it('a key whose next value is undefined is not sent')`.
  - `it('an unknown value type counts as changed')`: e.g. a `Buffer`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs -- changed-columns`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `changedColumns` and `JOB_JSON_COLUMNS` in `changed-columns.ts`**

- [ ] **Step 4: Run them and see them pass**

Run: `npx nx test xjobs -- changed-columns`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/ingest/repositories/changed-columns.ts apps/xjobs/src/modules/ingest/repositories/changed-columns.spec.ts
git commit -m "feat(ingest): compare merged job columns with the stored row"
```

### Task 2: `remerge` sends only changed columns

**Files:**

- Modify: `apps/xjobs/src/modules/ingest/repositories/jobs.writer.ts:175-236` (`remerge`)
- Test: `apps/xjobs/src/modules/ingest/repositories/raw.postgres.spec.ts` (inside `describe('normalized jobs')`)
- Test: `apps/xjobs/src/modules/ingest/repositories/fold.postgres.spec.ts` (one fold test, Review Focus 4)

**Interfaces:**

- Consumes: `changedColumns`, `JOB_JSON_COLUMNS` (Task 1).
- Produces:
  - `export async function mergeJob(tx: DatabaseTransaction, jobId: string): Promise<MergedJob | null>`.
    - `MergedJob = { columns: JobPatch; company: { details: NormalizedCompany; seenAt: Date } | null }`.
    - `columns` is everything `remerge` writes today except `companyId`.
    - It returns `null` when the job has no links, and it writes nothing.
  - `remerge(tx, jobId): Promise<void>` keeps its signature. It:
    1. reads the stored row (`NormalizedJob.where({ id: jobId }).first()`) first;
    2. calls `mergeJob`;
    3. upserts the company as today;
    4. computes `changedColumns(stored, { ...columns, companyId }, JOB_JSON_COLUMNS)`;
    5. calls `updateAll` only when that result is non-empty.
  - Test-only helper in the spec file: `expectRowMerged(jobId)`. It runs `mergeJob` in a transaction and expects `changedColumns(storedRow, columns, JOB_JSON_COLUMNS)` to equal `{}` (`companyId` left out).

- [ ] **Step 1: Write the failing tests** (new `describe('writes only what changed')` in `normalized jobs`; reuse `save`, `liJob`, `jobs`):

  Shared setup:
  - A payload whose `descriptionHtml` is about 20 KB of random base64 (`randomBytes(15000).toString('base64')`). Random text doesn't compress, so Postgres stores it out of line and the chunk id below exists.
  - A helper `stored(jobId)` that reads `xmin::text`, `pg_column_toast_chunk_id("descriptionHtml")::text`, `pg_column_toast_chunk_id("descriptionText")::text`, `"factsInputVersion"`, `"lastSeenAt"`.

  Tests:
  - `it('a sighting with the same content stores no description again')`:
    - `save(p, t1)`, read `stored`, then `save(p, t2)` in a new batch.
    - Expect both chunk ids unchanged, `lastSeenAt` equal to `t2`, and `factsInputVersion` unchanged.
  - `it('a sighting that moves nothing writes no row version')`:
    - `save(p, t2)`, then the same payload at `t2` again from a new batch with `q2`.
    - Expect `xmin` unchanged.
  - `it('a changed description is written and raises the input counter')`:
    - Save at `t1`, then save at `t2` with a different random description.
    - Expect a new `descriptionHtml` chunk id and `factsInputVersion` raised by 1.
  - `it('a second remerge in the same transaction writes nothing')`:
    - In one `db.transaction`, call `remerge(tx, id)` twice after a seen-time change.
    - Read `xmin` between the two calls and after the second. Expect them equal.
  - Add `await expectRowMerged(<job id>)` at the end of each of these existing tests:
    - `'re-merges the old job when a moved item leaves other sources behind'`
    - `'splits a job whose sources now name different apply links'`
    - one `RenormalizeService` test in the same file
    - one test in `fold.postgres.spec.ts` that revives a folded copy

- [ ] **Step 2: Run them and see them fail**

Run: `INGEST_TEST_DATABASE_URL=postgresql://supabase_admin:postgres@127.0.0.1:54399/ingest_test npx nx test xjobs -- raw.postgres fold.postgres`
Expected: the first two new tests FAIL (the chunk ids and `xmin` change). `mergeJob` is not exported yet.

- [ ] **Step 3: Split `remerge` into `mergeJob` and the changed-columns write in `jobs.writer.ts`**

- [ ] **Step 4: Run the ingest specs, all of them, and see them pass**

Run: `INGEST_TEST_DATABASE_URL=postgresql://supabase_admin:postgres@127.0.0.1:54399/ingest_test npx nx test xjobs -- modules/ingest`
Expected: PASS, with no skipped Postgres files. If the variable is missing, they skip: that doesn't count as a pass.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/ingest/repositories/jobs.writer.ts apps/xjobs/src/modules/ingest/repositories/raw.postgres.spec.ts apps/xjobs/src/modules/ingest/repositories/fold.postgres.spec.ts
git commit -m "feat(ingest): remerge writes only the job columns that changed"
```

### Task 3: the input trigger runs only for named input columns

**Files:**

- Create: `libs/database/src/migrations/app/<timestamp>_input_trigger_columns/` (via `prisma migration new --name input_trigger_columns`)
- Modify: `libs/database/src/migrations/app/refs/db.json` (adds the invariant `input-trigger-columns`)
- Modify: `libs/database/src/migrations-step/plan-steps.spec.ts` (invariant count + 1)
- Modify: `libs/database/src/matches/match-inputs.ts` (comment: the trigger's `UPDATE OF` list repeats these columns too)
- Test: `apps/db-tests/src/match-requests.db.spec.ts`

**Interfaces:**

- Consumes: `JOB_FACT_INPUT_COLUMNS` from `@xjobs/database/matches`.
- Produces: the trigger `normalized_jobs_input_version`, `BEFORE UPDATE OF <list> ON public.normalized_jobs FOR EACH ROW EXECUTE FUNCTION public.normalized_jobs_input_version()`. The function is unchanged.

- [ ] **Step 1: Write the failing tests** (in `describe('the job input counter and its match request')`):
  - `it('the input trigger lists every input column and only those')`:
    - Read the trigger's columns: `SELECT a.attname FROM pg_trigger t JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr) WHERE t.tgname = 'normalized_jobs_input_version'`.
    - Expect, as a sorted set, `[...JOB_FACT_INPUT_COLUMNS, 'places', 'expiresAt', 'factsInputVersion']`.
  - `it('an update naming an input with the same value leaves the counter')`: `set(job, { city: <its current city> })`, then the counter is unchanged.
  - The existing tests stay as they are and must still pass, notably:
    - `'an ordinary sighting writes nothing'`
    - the `'a job that comes back writes a line'` group
    - `'new dates and links in places write nothing; a new place does'`

- [ ] **Step 2: Run them and see the first fail**

Run: `pnpm db:test -- match-requests`
Expected: `the input trigger lists every input column and only those` FAILS (`tgattr` is empty today).

- [ ] **Step 3: Write the migration.** It has one `rawSql` op:
  - id `triggers.normalized_jobs_input_version_columns`
  - `invariantId: 'input-trigger-columns'`
  - `operationClass: 'data'`
  - label `normalized_jobs_input_version runs only when an input column is named`
  - SQL: `DROP TRIGGER IF EXISTS normalized_jobs_input_version ON public.normalized_jobs;`, then `CREATE TRIGGER` with the column list. Spell the column names with quotes as in slice 28's function.

  Then emit the migration, add the invariant to `refs/db.json` (same hash), bump `plan-steps.spec.ts`, and run `pnpm db:reset`.

  Check that `SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'normalized_jobs_input_version'` shows `UPDATE OF`.

  Migrate the `ingest_test` and `processor_test` databases too.

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm db:test -- match-requests && pnpm --filter @xjobs/database test -- plan-steps && pnpm db:types && git diff --exit-code libs/database/src/supabase/database.types.ts`
Expected: PASS, and no diff in the types.

- [ ] **Step 5: Commit**

```bash
git add libs/database/src/migrations/app libs/database/src/migrations-step/plan-steps.spec.ts libs/database/src/matches/match-inputs.ts apps/db-tests/src/match-requests.db.spec.ts
git commit -m "feat(database): the input trigger runs only when an input column is named"
```

### Task 4: a company save with no change writes nothing

**Files:**

- Modify: `apps/xjobs/src/modules/ingest/repositories/companies.writer.ts` (`upsertCompany`)
- Test: `apps/xjobs/src/modules/ingest/repositories/raw.postgres.spec.ts` (`describe('harvestapi LinkedIn jobs')`)

**Interfaces:**

- Produces: `upsertCompany(tx, company, seenAt): Promise<string>`, same signature.
  - The `DO UPDATE` gets a `WHERE`. It writes only when one of these holds:
    - the observation is at least as recent (`EXCLUDED."lastSeenAt" >= companies."lastSeenAt"`) and the details tuple differs (`universalName`, `name`, `linkedinUrl`, `website`, `employeeCount`, `employeeCountMin`, `employeeCountMax`, `industries`, `specialities`, `description`, `headquartersCountryCode`, compared `IS DISTINCT FROM` the `EXCLUDED` tuple);
    - or the seen window widens by more than a day (Global Constraints).
  - An older observation with different details doesn't write. It would change nothing but the seen times, and those are inside the day.
  - When the statement returns no row, a second statement reads `SELECT id FROM companies WHERE "linkedinId" = $1`. A new snapshot sees a row that a concurrent transaction committed. If that returns nothing too, it throws as today.

- [ ] **Step 1: Write the failing tests:**
  - `it('a company seen again within a day with the same details writes nothing')`:
    - `save(harvest(), t1)` and read the company's `xmin`.
    - `save` the same job at `t3`, in a new batch.
    - Expect `xmin` unchanged, the company's `lastSeenAt` still `t1`, and the job's `companyId` unchanged.
  - `it('a company seen more than a day later moves its seen time')`:
    - Save at `t1`, then save again at `at(2)`.
    - Expect `lastSeenAt` equal to `at(2)`.
  - `it('changed details are written at once')`:
    - Save at `t2` with `company: { ...remoteCompany, employeeCount: 4242 }` on the same job.
    - Expect `employeeCount` 4242 and `lastSeenAt` equal to `t2`.
  - `it('an older observation with other details writes nothing')`:
    - Save at `t2`, then save a different job id with changed details at `t1`.
    - Expect the company's `xmin` unchanged.
  - `it('returns the id when the save writes nothing')`:
    - Call `upsertCompany` directly twice, with the same details and the same `seenAt`.
    - Expect both calls to return the same id.
  - The existing `'keeps the newer company data when an older job is rebuilt'` and `'writes the company row from the fixture'` must still pass.

- [ ] **Step 2: Run them and see them fail**

Run: `INGEST_TEST_DATABASE_URL=… npx nx test xjobs -- raw.postgres`
Expected: the first and fourth new tests FAIL (`xmin` moves).

- [ ] **Step 3: Add the `WHERE` and the fallback read to `upsertCompany`. Update its doc comment** to say that seen times are kept to within a day.

- [ ] **Step 4: Run all the ingest specs and see them pass**

Run: `INGEST_TEST_DATABASE_URL=… npx nx test xjobs -- modules/ingest`
Expected: PASS, with no skipped Postgres files.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/ingest/repositories/companies.writer.ts apps/xjobs/src/modules/ingest/repositories/raw.postgres.spec.ts
git commit -m "feat(ingest): a company save with no change writes nothing"
```

### Task 5: roadmap, checks and PR

**Files:**

- Modify: `docs/roadmap/data-optimization/01-ingest-writes-only-changes.md` (status: PR A building, with the PR number)
- Modify: `docs/roadmap/data-optimization/README.md` (the slice's status line, if the README lists statuses)

- [ ] **Step 1: Run what CI runs.** `npx nx affected -t lint test build typecheck`, `pnpm db:test`, plus the ingest Postgres specs from Task 4. Expected: all pass.
- [ ] **Step 2: Update the roadmap slice.** Commit with `docs(roadmap): data optimization 01, PR A building`.
- [ ] **Step 3: Push and open the PR.** `git push -u origin feat/ingest-writes-only-changes`, then `gh pr create` to `main`. The PR body has two parts.

  **Rollout checks (dev):**
  1. **Before merging,** save a baseline by running this query and pasting its output into the PR:

     ```sql
     SELECT now(), calls, total_exec_time, shared_blks_dirtied, shared_blks_written, wal_bytes, left(query, 80)
     FROM extensions.pg_stat_statements
     WHERE query ILIKE 'UPDATE "public"."normalized_jobs" SET%'
        OR query ILIKE 'WITH c AS (SELECT%INSERT INTO companies%';
     ```

     Also record `n_tup_upd` from `pg_stat_user_tables` for `normalized_jobs` and `companies`.

  2. **After one full weekday,** run the same queries. Compare the deltas per call against slice 28 PR 1's weekdays:
     - the remerge `UPDATE`s' `wal_bytes` per call falls clearly (a seen-times update is a few hundred bytes);
     - their mean time is no worse;
     - `companies` updates per day are a small share of sightings.
  3. `pnpm --filter @xjobs/xjobs db:match-check` (remote, `XJOBS_ALLOW_REMOTE_DB=1`) exits 0.
  4. Slice 28's own check still holds: an ordinary sighting writes no `match_requests` line, and a job that comes back writes one.

  **Notes:**
  - It changes no decision, view or send.
  - PR B (facts and matches guards) comes after slice 28 PR 2.
