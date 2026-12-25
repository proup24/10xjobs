# Match Requests Worker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The hosted match worker takes its work from `match_requests` instead of the 60 s sweep, never loses a decision, and checks itself every hour.

**Architecture:** An in-process poller claims lines every 5 s and hands each to a runner, which calls `matchJob`, expands a `profile` or `all` line into `job` lines, or syncs one profile's searches. Saving facts or a decision first checks that its inputs are still current, so runs may overlap. Two scheduled checks reuse the read-only check behind `db:match-check`, store their result and request what they find.

**Tech Stack:** NestJS engine in the Nx monorepo, Prisma ORM 8 contract and migrations (`@prisma/orm-postgres`), raw SQL on Postgres, BullMQ, Vitest.

**Spec:** `.ledger/work/match-requests-worker/spec.md` (this PR), over `docs/superpowers/specs/2026-12-24-match-requests-design.md` (the design).

## Global Constraints

- Work in this worktree, on `slice/match-requests-worker`. One PR (#294). Never merge.
- Only an engine with `XJOBS_RUN_SCHEDULES=1` and without `MATCH_SWEEP_FALLBACK=1` reads, claims or deletes lines. Call this **reading the table**.
- Read every 5 s. 5 attempts, then `failedAt`. A run restarts at most 3 times. Priority 0 is a fresh change, 1 an expanded line.
- Stale check hourly; recompute check on 500 jobs at 03:30 UTC. At most 50 examples per run: ids and field names only, never an error text or a posting.
- `MATCHER_VERSION` and `FACTS_VERSION` do not change. The sweep's code, interval and limit do not change.
- New tables are engine-only: RLS on, no policies. SQL functions: `SECURITY DEFINER SET search_path TO ''`, `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated`.
- Lock order everywhere: a post before its roles, jobs before lines, several of either in id order. A transaction that touches lines runs in `inRetriedTransaction`. Never lock a profile `FOR UPDATE` and then change something that requests a match.
- Local database commands take the prefix `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres` (written `<local>` below). Never write to the remote database.
- `*.postgres.spec.ts` need `PROCESSOR_TEST_DATABASE_URL` and `INGEST_TEST_DATABASE_URL` (recipe: `apps/xjobs/src/modules/processor/README.md`), migrated first. CI skips them.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Decisions the spec left to the builder

| Question                 | Decision                                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting the 5 s read     | An in-process timer, not a BullMQ job: nothing to store or lose, and the lease covers a crash                                                       |
| Runs at once             | 3 lines, beside the 4 Redis runs: the pool has 10 connections, and a check holds one                                                                |
| Lease                    | 5 minutes                                                                                                                                           |
| Retry delays             | 30 s, 2 min, 10 min, 30 min after attempts 1 to 4                                                                                                   |
| Most recently seen first | `match_requests."position"`: 0 on a fresh line, the row number by `lastSeenAt` on an expanded one. Claim order: `priority`, `position`, `createdAt` |
| Stale check time         | Minute 45 of each hour: away from the collection ticks, and it gives a new deploy time to empty the table                                           |
| Lines a check requests   | Priority 1, so a large find never delays new jobs                                                                                                   |
| Autovacuum               | `autovacuum_vacuum_scale_factor = 0`, `autovacuum_vacuum_threshold = 1000` on `match_requests`                                                      |

The spec says a save locks the job row and then the post row. Every other writer (`upsertRoleJob`, ingest's merges) locks the post first, so this plan does too.

## Review Focus

1. **A profile edit is expanded while a worker is deciding one of its jobs on the old profile.** Expansion raises that line's `seq`, so the job runs again on the new profile (Task 3).
2. **The Redis message and the poller run the same job at the same moment.** One row per profile, the newest inputs win, the line is gone, one email row (Task 6).
3. **The database is unreachable during a tick.** The poller logs it and reads again 5 s later; the worker does not exit (Task 6).
4. **A profile is unpublished or deleted while its line runs.** The line goes; nothing fails or retries (Tasks 3 and 6).
5. **The worker dies between saving a forced decision and deleting its line.** The second run creates no second email row or webhook delivery (Task 10).

## File Structure

Paths are under `apps/xjobs/src/` unless they start with `libs/` or `apps/`.

| File                                                                         | Responsibility                                                                           |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `libs/database/src/contract/contract.prisma` and a new migration             | `position`, `match_rules`, `match_check_runs`, the city index, one-time fix              |
| `modules/matcher/requests/match-requests.repository.ts` (new)                | every read and write of `match_requests` and `match_rules`                               |
| `modules/matcher/requests/requests.config.ts` (new)                          | the numbers above                                                                        |
| `infrastructure/jobs/steps/match/run-request.ts` (new)                       | what one claimed line does                                                               |
| `infrastructure/jobs/steps/match/hand-on.ts` (new)                           | webhook and email ids to their queues, moved out of `processor.ts`                       |
| `infrastructure/worker/match-requests.poller.ts` (new)                       | the timer, the slots, the drain on shutdown                                              |
| `modules/facts/repositories/new-city-jobs.ts` (new)                          | `bumpNewCityJobs`                                                                        |
| `modules/matcher/check/run-check.ts` (new)                                   | `createMatcher`, `createMatchCheck`, `checkMatches`, moved from `scripts/match-check.ts` |
| `modules/matcher/check/check-runs.repository.ts`, `scheduled-check.ts` (new) | store a run, act on it                                                                   |
| `infrastructure/jobs/steps/match-check/` (new)                               | queue name, job names, `processMatchCheckJob`                                            |

---

### Task 1: Schema

**Files:**

- Modify: `libs/database/src/contract/contract.prisma`, `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`, `libs/database/src/migrations-step/plan-steps.spec.ts:162-166`, `apps/db-tests/src/engine-tables.db.spec.ts`
- Create: `libs/database/src/migrations/app/<timestamp>_match_requests_worker/`
- Test: `apps/db-tests/src/match-requests.db.spec.ts`

**Interfaces (produces):**

- `MatchRequest.position Int @default(0)`; index `match_requests_queue` becomes `[priority, position, createdAt]`, still `WHERE "failedAt" IS NULL`.
- `MatchRules` → `match_rules`: `id Int @id @default(1)` with check `id = 1`, `matcherVersion Int`, `factsVersion Int`, `+Timestamps`, `@@rls`.
- `MatchCheckRun` → `match_check_runs`: `id Uuid`, `kind String` (check: `'stale' | 'recompute'`), `startedAt`, `finishedAt?` (`TimestamptzJsDate(3)`), `clean Boolean?`, `counts Jsonb?`, `examples Jsonb?`, `error String?`, `@@index([startedAt])`, `@@rls`.
- `NormalizedJob`: `@@index([countryCode, city], where: sql`kind = 'job' AND city IS NOT NULL`, name: "normalized_jobs_country_city")`.
- `request_match(...)`: same signature. It inserts `position` 0, and on conflict also sets `"position" = LEAST(r."position", excluded."position")`.

- [ ] **Step 1: Write the failing tests** in `match-requests.db.spec.ts`:
  - `asking again moves an expanded line to the front`: a line with priority 1, position 40; `request_match('job', id, 'x', 0, false)` gives priority 0, position 0, `seq` +1.
  - `asking again leaves a running claim alone`: `claimedUntil` is unchanged.
  - Fixture rows for `match_rules` (`{ id: 1, matcherVersion: 1, factsVersion: 1 }`) and `match_check_runs` in `engine-tables.db.spec.ts`.
- [ ] **Step 2: Run** `<local> npx nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static -- match-requests engine-tables` → FAIL: column `position` and both tables do not exist.
- [ ] **Step 3: Change the contract and plan the migration** with `pnpm --filter @xjobs/database db:migration:plan`, named `match_requests_worker`. Add one `rawSql` operation, invariant `match-requests-worker`, with in order: the new `request_match`; the autovacuum settings; the one-time city fix below. In `refs/db.json`, set `hash` to the migration's `to`, and keep every earlier invariant plus the new one. In `plan-steps.spec.ts`, 125 becomes 126 in both places. If `main` gained a migration first, start from its hash and count.

  The one-time fix. SQL cannot call `foldPlaceName`, so it repeats it (`apps/xjobs/src/modules/facts/places/fold.ts`: NFD, no marks, lower case, hyphens and spaces to one space, trimmed). It covers Latin marks only, and a comment must say so:

  ```sql
  WITH fresh AS (
    SELECT "countryCode", btrim(regexp_replace(lower(regexp_replace(
             normalize(name, NFD), '[\u0300-\u036f]', '', 'g')), '[\s-]+', ' ', 'g')) AS folded
      FROM public.cities WHERE "firstSeenAt" >= now() - interval '7 days'
  ), affected AS MATERIALIZED (
    SELECT j.id FROM public.normalized_jobs j
     WHERE j.kind = 'job' AND j.city IS NOT NULL AND public.job_in_match_set(j)
       AND EXISTS (SELECT 1 FROM fresh f WHERE f."countryCode" = j."countryCode"
         AND f.folded = btrim(regexp_replace(lower(regexp_replace(
               normalize(j.city, NFD), '[\u0300-\u036f]', '', 'g')), '[\s-]+', ' ', 'g')))
     ORDER BY j.id FOR NO KEY UPDATE OF j
  )
  UPDATE public.normalized_jobs n SET "factsInputVersion" = n."factsInputVersion" + 1
    FROM affected a WHERE n.id = a.id;
  ```

- [ ] **Step 4: Check the folding** with `psql` on the local stack: the expression turns `Saint-Étienne`, `SÃO  PAULO`, `Fès` and `Winston-Salem` into `saint etienne`, `sao paulo`, `fes` and `winston salem`.
- [ ] **Step 5: Migrate and regenerate types**: `<local> pnpm db:migrate`, then `<local> pnpm db:types`. Confirm that the column exists; "Already up to date" means `refs/db.json` was not advanced. Migrate `processor_test` and `ingest_test` too.
- [ ] **Step 6: Run** the command of Step 2 and `npx nx test @xjobs/database` → PASS.
- [ ] **Step 7: Commit** `feat(database): schema for the match requests worker`.

---

### Task 2: An older run never overwrites a newer one

**Files:**

- Modify: `modules/facts/repositories/facts.repository.ts`, `modules/facts/services/facts.service.ts`, `modules/matcher/repositories/matcher.repository.ts`, `modules/matcher/services/matcher.service.ts`, both memory repositories in `testing/`, `modules/matcher/controllers/matcher.controller.ts` (its API description names `unreadable`)
- Test: `facts.service.spec.ts`, `facts.postgres.spec.ts`, `matcher.service.spec.ts`, `matcher.postgres.spec.ts`

**Interfaces (produces):**

- `FactsRepository.save(row: SavedFacts): Promise<boolean>`: false, and nothing written, when the job is gone or its `factsInputVersion` or `currentExtractionId` differs from `row.inputVersion` / `row.extractionId`.
- `BuildResult` gains `{ status: 'outdated' }`; `built` gains `inputVersion: number`.
- `CandidatePost` gains `postId: string` and `extractionId: string | null` (the post's current extraction).
- `interface DecisionInputs { inputVersion: number; extractionId: string; post: { postId: string; extractionId: string | null; authorKeys: string[] } | null }` (`authorKeys` sorted).
- `MatcherRepository.upsertMatches(jobId: string, rows: StoredMatch[], read: DecisionInputs): Promise<{ status: 'saved'; deliveryIds: string[]; emailIds: string[] } | { status: 'outdated' }>`.
- `MatchOutcome` gains `{ status: 'unreadable' }`: a matchable job whose stored extraction does not parse (facts skipped with `invalid_document`). Other skips stay `not_matchable`.
- `matchJob` starts again on `outdated`, at most `MAX_RESTARTS = 3` times, reloading the candidate, the facts and the profiles. After that it throws `Error('inputs changed during every run')`.

**How `upsertMatches` saves**, in one `inRetriedTransaction`:

1. For a role, lock the post `FOR SHARE`. Then lock the job `FOR NO KEY UPDATE` (today `FOR SHARE`), so two matcher saves of one job run one after the other. This is what makes the version check in step 4 safe.
2. Job merged or archived: `saved` with no ids and no rows, as today.
3. Job's `factsInputVersion` or `currentExtractionId`, or the post's `currentExtractionId` or author keys, differ from `read`: `outdated`. Read the author keys with `postAuthors`, the function that read them the first time.
4. Any stored row has a higher `profileVersion` or `eligibilityVersion` than the row to save: `outdated`, before any write. The restart reads the newer profile.
5. Otherwise save as today.

- [ ] **Step 1: Write the failing tests.**

  Postgres, for facts: `save refuses facts read before an input changed` (change `city` between `loadInputs` and `save`: false, stored row unchanged); `save refuses facts of an older extraction`; `save returns false for a deleted job`. Change the existing `a change between load and save leaves the facts stale` to expect the refusal.

  Postgres, for decisions, each expecting `{ status: 'outdated' }` and an unchanged stored row: `a run that read the job before it changed`; `a run that read an older extraction`; `a role run that read the post's old verdict` (new `currentExtractionId` on the post); `a role run that read the post's old authors`; `a run on an older profile version`; `a run on an older eligibility version`. And `new like counts on the post do not refuse the save`. And with two clients: `the older of two overlapping saves loses` (the newer holds its transaction open while the older waits; the stored row ends on the newer `profileVersion`).

  Unit: `matchJob starts again when a save is outdated` (outdated twice, then saved: `matched`, three candidate loads); `matchJob gives up after 3 restarts` (rejects, 4 candidate loads); `matchJob reports an unreadable extraction`.

- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/facts src/modules/matcher` with the test database set → the new tests FAIL.
- [ ] **Step 3: Implement.** Existing specs that call `upsertMatches(rows)` go through one helper that reads the job's current inputs.
- [ ] **Step 4: Run** the same command → PASS, the existing merge race and deadlock tests included.
- [ ] **Step 5: Commit** `feat(matcher): refuse to save facts and decisions made on old inputs`.

---

### Task 3: The requests repository

**Files:**

- Create: `modules/matcher/requests/match-requests.repository.ts`, `modules/matcher/requests/requests.config.ts`, `modules/matcher/requests/match-requests.postgres.spec.ts`
- Modify: `modules/matcher/matcher.module.ts`, `modules/matcher/index.ts` (provide and export it)

**Interfaces:**

- Consumes: `matchable`, `notExpired`, `STALE_FACTS`, `STALE_ROW`, `OUT_OF_DATE` from `staleness.sql.ts`; the schema of Task 1.
- Produces:

  ```ts
  export const MATCH_REQUESTS = {
    everyMs: 5_000,
    concurrency: 3,
    leaseMs: 5 * 60_000,
    maxAttempts: 5,
    retryDelaysMs: [30_000, 120_000, 600_000, 1_800_000],
  };

  export type RequestKind = 'job' | 'profile' | 'searches' | 'all';
  export interface ClaimedRequest {
    id: string;
    kind: RequestKind;
    jobId: string | null;
    profileId: string | null;
    force: boolean;
    seq: number;
    attempts: number;
    claimedUntil: Date;
  }
  export abstract class MatchRequestsRepository {
    abstract claim(): Promise<ClaimedRequest | null>;
    /** Deletes the line if `seq` is unchanged, else ends the lease. True when deleted. */
    abstract finish(line: ClaimedRequest): Promise<boolean>;
    abstract fail(line: ClaimedRequest, error: string): Promise<'retry' | 'failed' | 'requested_again'>;
    /** Inserts the job lines and finishes the line, in one transaction. Returns how many lines. */
    abstract expand(line: ClaimedRequest): Promise<number>;
    /** The job's line, without claiming it: for a run started by Redis. */
    abstract peek(jobId: string): Promise<{ id: string; seq: number; force: boolean } | null>;
    abstract deleteIfUnchanged(id: string, seq: number): Promise<boolean>;
    abstract requestJobs(jobIds: string[], opts: { reason: string; force: boolean; priority: number; skipFailed?: boolean }): Promise<number>;
    abstract requestSearches(profileIds: string[], reason: string): Promise<number>;
    /** Writes the `all` line when the code's rules are newer than the last requested. */
    abstract requestNewRules(): Promise<'requested' | 'rolled_back' | 'current'>;
  }
  ```

**`claim`** counts the attempt when it claims, so a lease that runs out has already counted. It runs two statements:

```sql
UPDATE match_requests SET "failedAt" = now(), "claimedUntil" = NULL,
       "lastError" = COALESCE("lastError", 'the lease ran out')
 WHERE "failedAt" IS NULL AND attempts >= $maxAttempts AND "claimedUntil" <= now();  -- log each as an error

UPDATE match_requests r SET attempts = r.attempts + 1, "claimedUntil" = now() + $lease
 WHERE r.id = (
   SELECT q.id FROM match_requests q
    WHERE q."failedAt" IS NULL AND (q."notBefore" IS NULL OR q."notBefore" <= now())
      AND (q."claimedUntil" IS NULL OR q."claimedUntil" <= now())
      AND NOT EXISTS (SELECT 1 FROM normalized_jobs j JOIN normalized_jobs p ON p.id = j."parentJobId"
                       WHERE j.id = q."jobId" AND p."processingStatus" = 'processing')
    ORDER BY q.priority, q."position", q."createdAt" LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
RETURNING …;
```

`claimedUntil` is also the claim's token. `finish` and `fail` change a line they do not delete only while `claimedUntil` still equals the one claimed, so a worker whose lease ran out never ends another's. When `seq` moved, both end the lease and set `updatedAt = now()`: a new request already reset `attempts`. `fail` sets `lastError` (at most 500 characters), `notBefore`, and `failedAt` on the fifth attempt.

**`expand`** inserts and only then deletes its own line. Do not lock that line first: a user's profile edit would wait for the whole expansion.

- `profile`: published profile, jobs that are `matchable` and `notExpired` with `STALE_FACTS OR (f.closed IS NOT TRUE AND STALE_ROW)` for that profile. `all`: the same set with `OUT_OF_DATE`.
- `position` is `row_number() OVER (ORDER BY j."lastSeenAt" DESC, j.id)`, priority 1, `force` false, the reason of the expanded line. Insert `ORDER BY j.id`.
- `ON CONFLICT` does what `request_match` does: `seq` +1, `LEAST` priority and position, keep `force`, clear the failure columns, leave `claimedUntil`. `DO NOTHING` would lose the change when that job is being decided right now.

**`requestJobs`** calls `request_match` for the ids that exist, in id order; `skipFailed` leaves out jobs with a failed line. **`requestNewRules`** locks the `match_rules` row, compares `MATCHER_VERSION` and `FACTS_VERSION`: no row or either higher writes `request_match('all', NULL, 'new_rules', 0, false)` and saves both; otherwise either lower saves both.

- [ ] **Step 1: Write the failing Postgres tests**:
  - claim: `takes priority, then position, then age`; `two workers never take the same line` (two clients, 20 lines, each line once); `leaves a line whose notBefore is ahead, a leased one and a failed one`; `takes a line whose lease ran out, and counts the attempt`; `a lease that runs out on the fifth attempt fails the line`; `a role waits while its post is processing, and is taken when it is processed`.
  - finish and fail: `deletes an unchanged line`; `keeps a line asked for again and ends its lease`; `a worker that lost its lease does not end the other's`; `sets the delays 30 s, 2 min, 10 min, 30 min, then fails` (`toBeCloseTo` on `notBefore`); `a request during a failing run is not marked failed`; `asking for a failed line makes it ready again`.
  - expand: `a profile line becomes one line per job without a current decision, last seen first`; `leaves out a job already decided, an expired one and one unseen for 8 days`; `raises seq on a line that is running` (Review Focus 1); `keeps priority 0 and force on an existing line`; `an unpublished profile expands to nothing and its line goes`; `a deleted profile's line is gone and finish does nothing`; `all covers stale facts and any profile's missing decision`; `a profile edited during the expansion keeps its line`.
  - rules: `first start requests all`, `a higher matcher version`, `a higher facts version`, `a rollback saves and requests nothing`, `coming back requests again`, `the same versions do nothing`.
  - `requestJobs ignores an unknown id and, with skipFailed, a failed line`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher/requests` → FAIL, module not found.
- [ ] **Step 3: Implement** the repository.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Check the empty claim is cheap**: `EXPLAIN (ANALYZE, BUFFERS)` on `processor_test` with no ready line uses `match_requests_queue` and reads fewer than 10 buffers. Put the plan in the PR.
- [ ] **Step 6: Commit** `feat(matcher): claim, finish and expand match requests`.

---

### Task 4: New cities, and fresh technology tags

**Files:**

- Create: `modules/facts/repositories/new-city-jobs.ts`
- Modify: `modules/processor/repositories/vocab.repository.ts` (`upsertCities`), `modules/matcher/repositories/matcher.repository.ts`, `modules/matcher/services/matcher.service.ts`, the memory matcher repository
- Test: `processor.postgres.spec.ts` (beside the `upsertCities` tests), `matcher.service.spec.ts`, `matcher.postgres.spec.ts`

**Interfaces (produces):**

- `bumpNewCityJobs(tx: Pick<DatabaseTransaction, 'raw' | 'query'>, countryCode: string, names: readonly string[]): Promise<number>`.
- `MatcherRepository.tagsSignature(): Promise<string>`: an md5 over `(code, implies, isLanguage)` of approved `tech_tags` in code order, `''` for none, written like `citiesSignature`.

`bumpNewCityJobs` reads the distinct `city` values of the country's listings (index-only on `normalized_jobs_country_city`), compares them in TypeScript with `foldPlaceName`, then raises `factsInputVersion` on the listings with a matching spelling that are in `job_in_match_set`, locked in id order. Comparing in code keeps one definition of "the same name". `upsertCities` calls it once per country with the names it created, in the same transaction. A city that already existed calls nothing.

- [ ] **Step 1: Write the failing tests.** Postgres: `a new city raises an earlier listing under another spelling and writes its line` (listing `SAINT-ETIENNE` in FR, new city `Saint-Étienne`: counter +1, one `job_changed` line); `another country's city of that name and another city stay`; `a listing outside the matched set stays`; `a city seen again raises nothing`; `a listing that names the city only in places stays` (the accepted limit). Unit: `a changed technology tag is read at once` (tags signature changes within 10 minutes: `contextLoads` is 2). Postgres: `the tags signature moves with an approval, implies and isLanguage, not with occurrences`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor/repositories src/modules/matcher` → the new tests FAIL.
- [ ] **Step 3: Implement.** `MatcherService.loadContext` keeps its context only while both signatures are unchanged. Await the two queries one after the other: the check runs on one transaction.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(matcher): decide earlier listings again when their city is added`.

---

### Task 5: Sync one profile's searches

**Files:**

- Modify: `modules/users/services/profile-search-sync.ts`, `modules/users/repositories/profiles.repository.ts`, `modules/users/testing/fakes.ts`
- Test: `modules/users/services/profile-search-sync.spec.ts`

**Interfaces (produces):**

- `ProfilesRepository.findPublished(profileId: string): Promise<ProfileWithSkills | null>` (the row before its skills, as `listSearchesBehind` does).
- `ProfileSearchSync.applyOne(profileId: string): Promise<'applied' | 'current' | 'not_published' | 'skipped'>`; it throws what the swap throws. `applyPending` keeps its behaviour and shares the private swap.

- [ ] **Step 1: Write the failing tests**: `applyOne swaps a profile that is behind` (`searchesVersion` equals `matchVersion`); `a current profile is left alone` (`replace` not called); `an unpublished or missing profile returns not_published`; `a skipped swap returns skipped`; `a failure is thrown`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/users` → FAIL, `applyOne` is not a function.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command → PASS, the `applyPending` tests unchanged.
- [ ] **Step 5: Commit** `feat(users): sync the searches of one profile`.

---

### Task 6: Run lines, and the poller

**Files:**

- Create: `infrastructure/jobs/steps/match/hand-on.ts`, `infrastructure/jobs/steps/match/run-request.ts`, `infrastructure/worker/match-requests.poller.ts`, specs beside the last two (`infrastructure/worker/tests/match-requests.poller.spec.ts`)
- Modify: `infrastructure/jobs/steps/match/processor.ts`, `processor.spec.ts`, `index.ts`

**Interfaces:**

- Consumes: `MatchRequestsRepository` (Task 3), `applyOne` (Task 5), `matchJob` outcomes (Task 2).
- Produces:
  - `handOn(outcome: MatchOutcome, deps: { webhooks: WebhookEnqueuer; emails: EmailEnqueuer }): Promise<void>`: today's two loops, unchanged.
  - `runRequest(line: ClaimedRequest, deps: RunRequestDeps): Promise<'done' | 'requested_again' | 'retry' | 'failed'>` with `RunRequestDeps { requests; service; searches; webhooks; emails }`. It never throws for a failing line, only when the repository itself fails.
  - `MatchJobDeps` gains `requests: Pick<MatchRequestsRepository, 'peek' | 'deleteIfUnchanged'> | null`; null when this engine does not read the table.
  - `class MatchRequestsPoller { constructor(deps: { claim(): Promise<ClaimedRequest | null>; run(line: ClaimedRequest): Promise<unknown> }); start(): void; stop(): Promise<void> }`.

| Line             | `runRequest`                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `job`            | `matchJob(jobId, { force })`, `handOn`, `finish`. `not_matchable` and `closed` finish. `unreadable` fails with `the stored extraction cannot be read` |
| `profile`, `all` | `expand` (it finishes the line)                                                                                                                       |
| `searches`       | `applyOne`; `skipped` fails with `the search swap was skipped`, so it is retried; every other result finishes                                         |

A throw becomes `fail(line, message)`. Log a retry as a warning and a failed line as an error, with kind, target and `describeError(error)` only.

`processMatchJob` on `MATCH_JOB` with `requests` set: `peek` first, run with `force: payload.force || line?.force`, hand on, then `deleteIfUnchanged(line.id, line.seq)`. No line, `unreadable` or a throw: delete nothing. `peek` must come before `matchJob`: a change after it raises `seq`, and the line stays.

The poller: each tick claims one line; with none, it waits 5 s. With one, `concurrency` slots each run and claim until nothing is ready. A tick never overlaps the last one. A failing claim or `run` is logged and ends the tick, not the timer. `stop()` claims nothing more and resolves when the running lines end.

- [ ] **Step 1: Write the failing unit tests.**
  - `run-request.spec.ts`: one per cell of the table above; `passes force`; `a throw is a failure with its message, and the log has no message text`; `a failed enqueue does not fail the line`.
  - `processor.spec.ts`: `applies the line's force and deletes it`; `peeks before it matches` (call order); `keeps the line when the match throws or is unreadable`; `without requests it touches no line`. Add `requests: null` to the shared `deps()`.
  - Poller, fake timers: `reads every 5 s`; `keeps going until nothing is ready`; `runs at most 3 at once`; `a failing claim is logged and read again 5 s later` (Review Focus 3); `stop waits for the running lines and claims no more`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/infrastructure` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Add the Postgres test** to `match-requests.postgres.spec.ts`: `a Redis run and a claimed run of one job at once leave one row per profile, one email row and no line` (Review Focus 2), with a role that qualifies and has a contact email.
- [ ] **Step 5: Run** the command of Step 2 and Task 3's → PASS.
- [ ] **Step 6: Commit** `feat(match): run match requests`.

---

### Task 7: The check knows failed lines, waiting lines and new cities

**Files:**

- Create: `modules/matcher/check/run-check.ts` (move the three functions from `scripts/match-check.ts`; the script imports them)
- Modify: `modules/matcher/check/{compare,match-check.repository,match-check.service}.ts`, `modules/facts/places/place-vocabulary.repository.ts`, `scripts/match-check.ts`
- Test: the check's three specs, `scripts/match-check.spec.ts`

**Interfaces (produces):**

- `Difference.kind`: `'facts' | 'decision' | 'rates' | 'new_city'`. `isClean` ignores `rates` and `new_city`.
- `StoredJob.factsSavedAt: Date` (`job_facts."updatedAt"`).
- `CheckReport.waiting: { kind: string; target: string }[]`; `MatchCheckRepository.listWaiting()`. Any waiting line makes the check not clean.
- `PlaceVocabularyRepository.load(opts?: { citiesSeenBy?: Date })` leaves out cities first seen later. `createMatcher(database, now, citiesSeenBy?)`, and `MatchCheckService`'s factory becomes `(opts?: { citiesSeenBy: Date }) => Matcher`.

Rules:

- **Explained** now includes failed lines: drop `"failedAt" IS NULL` from `UNEXPLAINED`, the profile test in `listStale` and `listSearchesBehind`. The failed line itself is reported once.
- **Recompute sample**: `COMPARABLE` leaves out a job with a `force` line of any age, or a failed line. Such a stored decision is known to be waiting. This replaces the 5-minute rule.
- **Waiting**: `priority = 0`, not failed, `GREATEST("updatedAt", "notBefore", "claimedUntil") < now() - interval '15 minutes'`, and its post, for a role, is not `processing`.
- **New city**: when a job's differences include `factsHash`, preview it again with `citiesSeenBy: stored.factsSavedAt` and compare with the stored job. The facts equal: report one `new_city` difference (fields `factsHash`), plus whatever still differs in that second comparison under its own kind. Otherwise keep the first differences.

- [ ] **Step 1: Write the failing tests.** Postgres: `is quiet for a stale job with a failed line, and reports the line once` (replaces `is not quiet when the line failed`); the same for a failed `profile` line and a failed `searches` line; `the sample leaves out a role with a waiting force line` and `a job with a failed line`; `reports a line ready for 16 minutes, not one at 14, at priority 1, leased, or a role whose post is processing`; `a city added after the facts were saved is a new city, and clean` (insert the city by hand); `a wrong decision on such a job is still reported` (also change its stored outcome); `a facts difference no new city explains stays a facts difference`. Unit: `isClean` with only `new_city` is true, with one waiting line false. Script: the summary prints `N waiting lines` and `N more from new cities only`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher/check src/scripts/match-check` → the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(match-check): waiting lines, failed lines and new cities`.

---

### Task 8: The scheduled checks

**Files:**

- Create: `modules/matcher/check/check-runs.repository.ts`, `modules/matcher/check/scheduled-check.ts`, `modules/matcher/check/scheduled-check.postgres.spec.ts`, `infrastructure/jobs/steps/match-check/{config,queue.service,processor,index,processor.spec}.ts`
- Modify: `modules/matcher/matcher.module.ts`, `modules/matcher/index.ts`

**Interfaces:**

- Consumes: `checkMatches`, `isClean` (Task 7), `request_match` (Task 1).
- Produces:
  - `MATCH_CHECK_QUEUE = 'match-check'`; job names `STALE_CHECK_JOB = 'stale'`, `RECOMPUTE_CHECK_JOB = 'recompute'`; `MATCH_CHECKS = { timezone: 'UTC', stale: '45 * * * *', recompute: '30 3 * * *', recomputeJobs: 500, examples: 50 }`.
  - `ScheduledMatchCheck.run(kind: 'stale' | 'recompute'): Promise<{ clean: boolean; counts: CheckCounts }>`; `processMatchCheckJob(job, { check })`, which throws `UnrecoverableError` on another name.
  - `CheckCounts`: `stale, searchesBehind, failed, waiting, asked, sampled, recomputed, dropped, notComputed, differences, rates, newCity, requestedJobs, requestedSearches, deletedMatches`.

`run` inserts the `match_check_runs` row first, so a crash leaves one with no `finishedAt`. Then `checkMatches` in its own read-only transaction. Then one write transaction acts on the report and stores the result, so nothing is repaired without a record. An exception stores `finishedAt`, `clean = false` and `describeError(error)`, then is thrown.

| Found                                        | Written                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| `stale`, except `leftover_matches`           | `job` line, reason `check_stale`, priority 1, no force, `skipFailed`            |
| `facts`, `decision` or `new_city` difference | `job` line, reason `check_difference`, priority 1, `force`, `skipFailed`        |
| `searchesBehind`                             | `searches` line, reason `check_searches`                                        |
| `leftover_matches`                           | those jobs' matches deleted, if the job is still `INACTIVE` in that transaction |
| `rates`, failed and waiting lines            | nothing                                                                         |

Examples, worst first: stale, differences, searches behind, failed, waiting, new city. Each is `{ found, jobId?, profileId?, test?, fields?, kind?, target? }`.

- [ ] **Step 1: Write the failing tests.** Postgres: `records a planted stale job and requests it`; `records a changed outcome and requests it with force`; `lists a new city apart, stays clean, and requests the job`; `deletes leftover matches, but not of a job active again`; `does not request a job whose line failed`; `an exchange-rate difference requests nothing`; `keeps 50 examples and the full count` (51 stale jobs); `a check that throws is stored with its error and is not clean`; `no example or error holds a posting's text`. Unit: the processor picks the kind and refuses another name.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher/check src/infrastructure/jobs/steps/match-check` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(match-check): scheduled checks that record and request misses`.

---

### Task 9: Wire the worker, and the way back

**Files:**

- Modify: `config/environment.validation.ts`, `infrastructure/worker/{match.service,scheduler,worker.module,worker.service}.ts`, `.env.example`
- Test: `config/validation.spec.ts`, `infrastructure/worker/tests/{match-worker,scheduler,all-worker,all-worker-schedules-off}.spec.ts`

**Interfaces (produces):**

- `MATCH_SWEEP_FALLBACK: booleanFlag.default(false)` in the worker environment; Nest token `MATCH_SWEEP_FALLBACK` in `scheduler.ts`, beside `RUN_SCHEDULES`.
- `syncMatchCheckSchedulers(queue, run): Promise<'scheduled' | 'removed'>` (both jobs).
- `MatchWorkerService.stop(): Promise<void>`.

| Engine                           | Sweep     | Poller, `requests` in `processMatchJob`, `requestNewRules` | Check schedules |
| -------------------------------- | --------- | ---------------------------------------------------------- | --------------- |
| schedules on                     | removed   | on                                                         | registered      |
| schedules on, fallback on        | scheduled | off                                                        | removed         |
| schedules off (fallback ignored) | removed   | off                                                        | removed         |

Start order: rates, `requestNewRules`, the Redis worker, the poller. A failing `requestNewRules` is logged as an error and does not stop the start: the hourly check finds what it missed. The check queue's worker runs one job at a time and logs `Match check: {json}` with kind, clean and counts. `beforeApplicationShutdown` awaits `match.stop()` before `runtime.close()`, because a running line still uses the queues.

- [ ] **Step 1: Write the failing tests**: one per row of the table (scheduler calls, poller started, `requests` passed or null); `new rules are requested before the poller starts`; `a failing rules request does not stop the worker`; `shutdown stops the poller before the queues close`; `MATCH_SWEEP_FALLBACK is off unless truthy, and rejects "maybe"`. Update the queue and scheduler lists in both `all-worker` specs (`match-check`, `match-check:stale`, `match-check:recompute`; `match:sweep` moves to removed).
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/infrastructure/worker src/config` → FAIL.
- [ ] **Step 3: Implement.** In `.env.example`: `# MATCH_SWEEP_FALLBACK=1  # hosted engine only: brings the 60 s match sweep back and stops reading match_requests`.
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(match): the hosted worker reads match_requests; the sweep is a fallback`.

---

### Task 10: `db:rematch`, every reason end to end, and the lock test

**Files:**

- Modify: `scripts/rematch-jobs.ts`, `scripts/rematch-jobs.spec.ts`
- Create: `modules/matcher/requests/reasons.postgres.spec.ts`, `apps/db-tests/src/match-request-locks.db.spec.ts`

**Interfaces:** consumes `requestJobs`, `claim`, `runRequest`. Produces `rematch(jobIds: string[], deps: { requests: Pick<MatchRequestsRepository, 'requestJobs'>; queue: Pick<MatchQueue, 'enqueue'> }): Promise<number>`: all lines first (reason `rematch`, `force`, priority 1), then the Redis messages. The script snapshots `captureRemoteOptIn(process.env)` before any env file loads, then calls `assertLocalDatabase`, as `match-check.ts` does.

- [ ] **Step 1: Write the failing tests.**
  - `rematch-jobs.spec.ts`: `writes the lines before the messages`; `refuses a remote database without the opt-in`.
  - `reasons.postgres.spec.ts`, sweep off, each making the change and then running `claim` and `runRequest` until nothing is ready, asserting the new stored decision and an empty table: a job processed; a changed location; a job back after 8 days; a post's new verdict; a post's new author who is blocked; a profile edit; a publish; a changed residence; a block and an unblock; a city alias through `VocabRepository.aliasCity`; a new city; a higher `MATCHER_VERSION` in `match_rules` terms (store a lower one).
  - Same file: `two quick edits end on the newest version`; `a stop halfway through an expanded profile finishes after the restart` (run half the lines, expire the rest's leases, continue); `a crash between a forced save and the delete creates no second email or webhook` (run `matchJob` with force, skip `finish`, expire the lease, run again: one email row, one delivery; Review Focus 5); `an engine without schedules leaves every line alone` (`processMatchJob` with `requests: null`).
  - `match-request-locks.db.spec.ts`, on real clients signed in as the user, with no line present: `blocking an author, then saving skills` holds the block's transaction open, starts `replace_profile_skills`, commits, and both succeed; `saving skills, then blocking an author` is the reverse; `20 rounds of both at once` ends with no `40P01` and one `profile` and one `searches` line.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/scripts/rematch src/modules/matcher/requests` and `<local> npx nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static -- match-request-locks`. The `rematch` tests FAIL. The others test finished code: a failure there is a bug to fix in its own task's file, with superpowers:systematic-debugging.
- [ ] **Step 3: Implement** `rematch`.
- [ ] **Step 4: Run** both commands → PASS.
- [ ] **Step 5: Commit** `feat(match): db:rematch writes match requests; end-to-end tests per reason`.

---

### Task 11: Documents and the full run

**Files:**

- Modify: `modules/matcher/README.md`, `modules/processor/README.md` (facts, cities and `Approving terms`), `deploy/engine/README.md`, `CLAUDE.md`, code comments that say nothing reads or deletes lines (`grep -rn "sweep" apps/xjobs/src --include=*.ts`)

- [ ] **Step 1: Matcher README.** Rewrite "When it runs", "Staleness", "The `match_requests` table" and "The check": who reads the table, claim order, leases, retries, what each kind does, the two checks and `match_check_runs`, how to read a failed line and ask for it again (`db:rematch -- --job <id>`), and the limits the spec accepts (a city named only in `places` or location text). State the profile lock rule. In "Rematching", the `all` line now follows a version bump by itself; exchange rates and `region_countries` still need `db:rematch`. There is no facts README: facts are described in these two.
- [ ] **Step 2: `deploy/engine/README.md`.** A section "Match requests": what the worker logs, `MATCH_SWEEP_FALLBACK=1` in `.env` then `$C up -d worker`, what stops and what keeps collecting, and that `db:match-check` run during a fallback counts every waiting line.
- [ ] **Step 3: `CLAUDE.md`.** Update `worker-all`, `worker-match`, `db:rematch` (writes lines, remote guard) and `db:match-check` (waiting lines, new cities, lines are deleted now).
- [ ] **Step 4: Run everything**: `npx nx affected -t lint test build typecheck`; all `*.postgres.spec.ts` with both test databases; `<local> npx nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static`; `pnpm wag check`. Expected: all green. Put the Postgres spec counts in the PR, since CI does not run them.
- [ ] **Step 5: Write the PR body**: what changes, the Postgres results, the claim's `EXPLAIN`, and the rollout below. Commit `docs(match): the match requests worker`.

---

## Rollout (after the owner lands it)

Not part of the build. Each remote read needs the owner's OK.

1. Just before landing, outside 10:00, 14:00 and 18:00 Morocco time: save the `pg_stat_statements` rows of `listStaleJobs`, the sweep's `DELETE` and the match-check queries.
2. Within an hour of the deploy: `match_requests` holds no old line and none failed; `match_check_runs` has its first `stale` run (at minute 45), clean. If that run came while the old lines were still being worked off, it counts them as waiting: read the next one; the log has no `Match sweep`.
3. After one full weekday: shared blocks read by the claim, expansion and check queries are at most 3M.
4. By the owner: edit a profile, publish one, change residence, block and unblock an author. Each reaches its new decisions within a few minutes.
5. The crash test (stop the worker halfway through a profile re-match, start it) and two profile edits within a few seconds.
6. If anything is wrong: `MATCH_SWEEP_FALLBACK=1`, restart.
