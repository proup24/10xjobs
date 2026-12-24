# Match Requests PR 1 (Notice the Changes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every change that matters to a match decision writes a line in `match_requests`, and a read-only command proves that no stored decision is wrong. The old sweep still does the matching.

**Architecture:** A database trigger raises a counter on `normalized_jobs` when a field that facts read changes, and `job_facts` records the counter it was built from. A second set of triggers writes `match_requests` lines. Merged and archived jobs lose their matches in the same transaction. `db:match-check` looks for unexplained stale jobs and recomputes a random sample.

**Tech Stack:** Prisma ORM 8 contract and migrations (`@prisma/orm-postgres`), Postgres triggers in plpgsql, NestJS engine, Vitest, Supabase local stack.

**Spec:** `docs/superpowers/specs/2026-12-24-match-requests-design.md`

**Scope:** PR 1 of the spec's three. PR 2 (the worker reads the table, the `all` line and rules-version row, the vocabulary version, the role wait while its post is processing, `db:rematch` lines and its remote guard, scheduled checks, the fallback setting) and PR 3 (removing the sweep) each get their own plan, written after the PR before it is live and checked.

## Global Constraints

- Branch `feat/match-requests` from `origin/main`, in its own worktree, after docs PR #277 has merged. Push only as `git push -u origin feat/match-requests`. Never merge.
- The matched set: `status = 'active'`, `kind` `job` or `post_role`, `processingStatus = 'processed'`, not `closed`, `currentExtractionId` set, `expiresAt` null or in the future, `lastSeenAt` in the last **7 days**.
- An ordinary sighting, a new `expiresAt` that stays in the future, and a new applicant count write no line and raise no counter.
- `match_requests` is engine-only: RLS on, no policies.
- Trigger functions are `SECURITY DEFINER SET search_path TO ''`, with `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated`.
- `MATCHER_VERSION` and `FACTS_VERSION` do not change: no rule changes.
- The 60 s sweep keeps its interval, limit and `deleteInactive` in this PR.
- Local database commands need the prefix `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres`. Never run a write against the remote database.
- `*.postgres.spec.ts` files are skipped in CI. Run them locally with `PROCESSOR_TEST_DATABASE_URL` and `INGEST_TEST_DATABASE_URL` pointing at the disposable databases (recipe in `apps/xjobs/src/modules/processor/README.md`), after applying the new migration there.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **The matcher saves a decision while ingest merges the same job.** No match may be left on the merged job (Task 4).
2. **An expired listing is extended.** Its facts still say closed, so the counter must rise and the job must get a line (Task 1).
3. **A folded job's `places` is rewritten with only new dates or links.** No counter, no line (Task 1).
4. **One transaction updates a job several times (ingest does).** One line, and the transaction does not fail (Task 1).
5. **A user edits a profile through the web app.** The user can't touch `match_requests`, but the save must succeed and write the line (Task 2).

## File Structure

| File                                                           | Responsibility                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `libs/database/src/contract/contract.prisma`                   | `MatchRequest`, `NormalizedJob.factsInputVersion`, `JobFacts.inputVersion`                 |
| `libs/database/src/migrations/app/<ts>_match_requests/`        | the columns, the table, functions, triggers, backfill                                      |
| `libs/database/src/matches/match-inputs.ts`                    | `MATCH_WINDOW_DAYS`, `JOB_FACT_INPUT_COLUMNS`, shared by the engine and the database tests |
| `apps/db-tests/src/match-requests.db.spec.ts`                  | the triggers, run in CI                                                                    |
| `apps/xjobs/src/modules/matcher/repositories/staleness.sql.ts` | the SQL tests for "in the set" and "out of date", moved out of `matcher.repository.ts`     |
| `apps/xjobs/src/database/job-matches.ts`                       | `deleteJobMatches`                                                                         |
| `apps/xjobs/src/modules/facts/repositories/country-jobs.ts`    | `bumpCountryJobs`                                                                          |
| `apps/xjobs/src/modules/matcher/check/`                        | the check's repository, comparison and service                                             |
| `apps/xjobs/src/scripts/match-check.ts`                        | the command                                                                                |

---

### Task 1: The counter, the table and the job triggers

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (models `NormalizedJob`, `JobFacts`; new `MatchRequest` after `JobMatch`)
- Create: `libs/database/src/migrations/app/<timestamp>_match_requests/`, `libs/database/src/matches/match-inputs.ts`
- Modify: `libs/database/src/matches/index.ts`, `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`, `libs/database/src/migrations-step/plan-steps.spec.ts:162-166`, `apps/db-tests/src/engine-tables.db.spec.ts` (add `match_requests`)
- Test: `apps/db-tests/src/match-requests.db.spec.ts`

**Interfaces:**

- Produces, in SQL:
  - `normalized_jobs."factsInputVersion" int NOT NULL DEFAULT 0`, `job_facts."inputVersion" int NOT NULL DEFAULT 0`.
  - `public.job_in_match_set(j public.normalized_jobs) RETURNS boolean` (STABLE).
  - `public.request_match(p_kind text, p_target uuid, p_reason text, p_priority int, p_force boolean) RETURNS void`.
- Produces, in `@xjobs/database/matches`:
  - `export const MATCH_WINDOW_DAYS = 7;`
  - `export const JOB_FACT_INPUT_COLUMNS = ['workplaceType','countryCode','regionCode','city','geoId','location','salaryMin','salaryMax','salaryCurrency','salaryPeriod','salaryProvidedByEmployer','experienceLevel','contractType','descriptionText'] as const;`
- Table `match_requests` (model `MatchRequest`, `@@rls`, `+Timestamps`): `id Uuid`, `kind String`, `target String` (the id as text, or `'all'`), `jobId Uuid?` and `profileId Uuid?` (both cascade), `reason String`, `priority SmallInt @default(0)`, `force Boolean @default(false)`, `seq Int @default(1)`, `attempts Int @default(0)`, `lastError String?`, `notBefore`, `failedAt`, `claimedUntil` (`TimestamptzJsDate(3)?`).
  - `@@unique([kind, target])`; check `kind IN ('job','profile','searches','all')`; check that `jobId` is set exactly for `job`, and `profileId` exactly for `profile` and `searches`; index `[priority, createdAt]` where `"failedAt" IS NULL`; index `[profileId]`.
  - Lower `priority` runs first: 0 is a fresh change. PR 2 uses 1 for expanded lines.

- [ ] **Step 1: Write the failing tests** in `match-requests.db.spec.ts`. Seed with the `support/fixtures.js` helpers, write as the catalog role through `withCatalog`, and read `seq`, `reason` and `force` by target.

  | Test                                                                    | Assertion                                                                                                                                                                                            |
  | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `raises the counter for %s` (`it.each(JOB_FACT_INPUT_COLUMNS)`)         | changing that column on a job in the set gives counter +1 and one `job` line, reason `job_changed`                                                                                                   |
  | `an ordinary sighting writes nothing`                                   | updating `lastSeenAt`, `updatedAt`, `applicantCount`, `postedAt`, `expiresAt` (future to later future) leaves the counter and writes no line                                                         |
  | `new dates and links in places write nothing; a new place does`         | changed `postedAt`, `firstSeenAt`, `applyUrl`, `postingUrl` in an entry: no change; changed `countryCode`, `closed`, or an added entry: +1 and a line                                                |
  | `an expired listing extended raises the counter and writes a line`      | `expiresAt` from yesterday to tomorrow, and from yesterday to null                                                                                                                                   |
  | `a new extraction writes a line without raising the counter`            | `currentExtractionId` changed                                                                                                                                                                        |
  | `a job that comes back writes a line` (`it.each`)                       | from last seen 8 days ago, `closed`, `merged`, `archived`, and `pending`, back into the set                                                                                                          |
  | `a job outside the set writes no line`                                  | location changed on a `pending` job and on one last seen 8 days ago: counter +1, no line                                                                                                             |
  | `several updates in one transaction leave one line`                     | three location changes in one `BEGIN…COMMIT`: one line, `seq` 3                                                                                                                                      |
  | `asking again clears a failure and keeps force and the urgent priority` | on a line with `force`, priority 0, `failedAt` and `attempts` 5: `request_match('job', id, 'x', 1, false)` gives `seq` +1, `force` true, priority 0, `failedAt` null, `attempts` 0, `notBefore` null |
  | `deleting the job deletes its line`                                     | no line left                                                                                                                                                                                         |
  | `a user can neither read nor write the table`                           | covered by the `engine-tables` fixture row                                                                                                                                                           |
  | `the window matches MATCH_WINDOW_DAYS`                                  | `job_in_match_set` is true for last seen 6 days 23 h ago and false for 7 days 1 h                                                                                                                    |

- [ ] **Step 2: Run** `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npx nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static -- match-requests` → FAIL, relation `match_requests` does not exist.

- [ ] **Step 3: Change the contract and plan the migration** with `pnpm --filter @xjobs/database db:migration:plan`, naming it `match_requests`. Add one `rawSql` operation with the invariant `match-requests` holding the SQL below. In `refs/db.json`, set `hash` to the new migration's `to`, and keep every earlier invariant plus `match-requests`. In `plan-steps.spec.ts`, change `122` to `123` in both places. If another migration reached `main` first, start from its hash and count.

  The functions, as they must behave:

  ```sql
  CREATE FUNCTION public.job_in_match_set(j public.normalized_jobs) RETURNS boolean
  LANGUAGE sql STABLE SET search_path TO '' AS $f$
    SELECT COALESCE(j.status = 'active' AND j.kind IN ('job', 'post_role')
      AND j."processingStatus" = 'processed' AND NOT j.closed
      AND j."currentExtractionId" IS NOT NULL
      AND (j."expiresAt" IS NULL OR j."expiresAt" > now())
      AND j."lastSeenAt" >= now() - interval '7 days', false)
  $f$;

  -- The parts of `places` that facts read: not its dates or links.
  CREATE FUNCTION public.job_places_key(p_places jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path TO '' AS $f$
    SELECT CASE WHEN jsonb_typeof(p_places) = 'array' THEN (
      SELECT jsonb_agg(e.v - ARRAY['channel','applyUrl','postingUrl','postedAt','firstSeenAt'] ORDER BY e.n)
        FROM jsonb_array_elements(p_places) WITH ORDINALITY e(v, n)) END
  $f$;

  -- BEFORE UPDATE. A statement that raises the counter itself (bumpCountryJobs) is left as it is.
  CREATE FUNCTION public.normalized_jobs_input_version() RETURNS trigger … AS $f$
  BEGIN
    IF NEW."factsInputVersion" = OLD."factsInputVersion" AND (
      (NEW."workplaceType", NEW."countryCode", …every JOB_FACT_INPUT_COLUMNS entry…)
        IS DISTINCT FROM (OLD."workplaceType", OLD."countryCode", …)
      OR (NEW.places IS DISTINCT FROM OLD.places
          AND public.job_places_key(NEW.places) IS DISTINCT FROM public.job_places_key(OLD.places))
      OR (OLD."expiresAt" <= now() AND (NEW."expiresAt" IS NULL OR NEW."expiresAt" > now()))
    ) THEN
      NEW."factsInputVersion" := OLD."factsInputVersion" + 1;
    END IF;
    RETURN NEW;
  END $f$;

  -- AFTER INSERT OR UPDATE. OLD is only read on an update.
  CREATE FUNCTION public.normalized_jobs_request_match() RETURNS trigger … AS $f$
  BEGIN
    IF public.job_in_match_set(NEW) THEN
      IF TG_OP = 'INSERT' THEN
        PERFORM public.request_match('job', NEW.id, 'job_ready', 0, false);
      ELSIF NOT public.job_in_match_set(OLD)
         OR NEW."currentExtractionId" IS DISTINCT FROM OLD."currentExtractionId" THEN
        PERFORM public.request_match('job', NEW.id, 'job_ready', 0, false);
      ELSIF NEW."factsInputVersion" <> OLD."factsInputVersion" THEN
        PERFORM public.request_match('job', NEW.id, 'job_changed', 0, false);
      END IF;
    END IF;
    RETURN NULL;
  END $f$;
  ```

  `request_match` inserts, and on conflict on `(kind, target)`: `seq = seq + 1`, `priority = LEAST(old, new)`, `force = old OR new`, `reason` and `updatedAt` new, and `attempts = 0`, `lastError`, `notBefore`, `failedAt` null. `claimedUntil` is left alone, so a running claim is not taken over; the `seq` rule covers it.

  Backfill, in the same operation: `UPDATE job_facts f SET "inputVersion" = -1 FROM normalized_jobs j WHERE j.id = f."jobId" AND j."updatedAt" > f."builtAt"`, so jobs that are stale at the deploy stay stale.

- [ ] **Step 4: Apply and regenerate types**: with the local prefix run `pnpm db:migrate`, then `pnpm db:types`. Check that `\d match_requests` shows the table; a forgotten ref hash reports "Already up to date".
- [ ] **Step 5: Run** the Step 2 command, then `npx nx test @xjobs/database` → PASS.
- [ ] **Step 6: Commit** `feat(database): match requests and the job input counter`.

### Task 2: Profile, user and post triggers

**Files:**

- Modify: the Task 1 migration (not yet merged, so extend its SQL; re-create the local database with `pnpm db:reset`, after checking that no other session is using the local stack)
- Test: `apps/db-tests/src/match-requests.db.spec.ts`

**Interfaces:**

- Consumes: `request_match`, `job_in_match_set`, and the existing `public.post_author_keys(jsonb)` (lowercased keys).
- Produces: lines `('profile', profileId)`, `('searches', profileId)`, and `('job', roleId)` with `force`.

- [ ] **Step 1: Write the failing tests.** Make every profile and user change through the signed-in user's client (`createTestUser`), not the catalog role.

  | Test                                                                                 | Assertion                                                                                                                          |
  | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
  | `a user's own edit of a published profile writes profile and searches`               | update `yearsOfExperience`: no error, both lines, reason `profile_changed`                                                         |
  | `a skill change, residence, sponsorship and a work authorization do too` (`it.each`) | both lines, for every published profile of the user                                                                                |
  | `a draft edit writes nothing`                                                        | no lines                                                                                                                           |
  | `publishing writes both`                                                             | `publishProfile` (fixture): both lines, reason `profile_published`                                                                 |
  | `blocking and unblocking an author writes profile only`                              | `profile` line, reason `eligibility_changed`; no `searches` line                                                                   |
  | `another user's profile gets nothing`                                                | no lines                                                                                                                           |
  | `searches falling behind writes searches`                                            | `searchesVersion` set below `matchVersion`, and to null: a `searches` line, reason `searches_behind`                               |
  | `searches catching up, and a switch change on a current profile, write nothing`      | no lines                                                                                                                           |
  | `a post finishing forces its roles`                                                  | post `processing` → `processed`: a line with `force` and reason `post_changed` for each role in the set, none for an archived role |
  | `a new author on a post forces its roles; new like counts do not`                    | `postSources` with one more author; then the same authors with other counts                                                        |

- [ ] **Step 2: Run** the db-test command → FAIL, no lines.
- [ ] **Step 3: Implement three `AFTER` row triggers.**
  - `profiles`, on insert or update, when `NEW.state = 'published'`. If it was just published or `matchVersion` rose: `profile` and `searches`. Otherwise, if `searchesVersion` or `matchVersion` changed and `searchesVersion` is null or below `matchVersion`: `searches`.
  - `users`, on update of `eligibilityVersion`, when it rose: `profile` for each published profile of the user. When `matchVersion` rose in the same transaction, both triggers ask and the line is shared; the reason is then whichever asked last, so the residence tests assert the lines, not the reason.
  - `normalized_jobs_request_match`, for `kind = 'post'` on an update: when the post becomes `processed`, or is `processed` and either its `currentExtractionId` changed or the sorted distinct `post_author_keys` differ. Call the key function only when `postSources` changed. It asks for each role with `"parentJobId" = NEW.id` that is in the set.
- [ ] **Step 4: Run** → PASS. Also run the whole db-test suite: the paused-search, eligibility and profile-edit specs must stay green.
- [ ] **Step 5: Commit** `feat(database): profile, user and post changes request a re-match`.

### Task 3: Facts and the sweep use the counter and the 7-day window

**Files:**

- Create: `apps/xjobs/src/modules/matcher/repositories/staleness.sql.ts`
- Modify: `matcher.repository.ts:153-235,521-560`, `matcher/config/matcher.config.ts:12-19`, `facts/repositories/facts.repository.ts`, `facts/services/facts.service.ts:84-98`, `facts/testing/memory-facts.repository.ts`, `scripts/rematch-args.ts`
- Test: `matcher.postgres.spec.ts`, `facts.postgres.spec.ts`, `facts.service.spec.ts`, `rematch-jobs.spec.ts`, `ingest/repositories/fold.postgres.spec.ts`

**Interfaces:**

- Consumes: `MATCH_WINDOW_DAYS`, `JOB_FACT_INPUT_COLUMNS`, the two counter columns.
- Produces:
  - `staleness.sql.ts`: `matchable(raw)`, `notExpired(raw)`, `STALE_FACTS(raw)`, `STALE_ROW(raw)`, `ON_CURRENT_PROFILE(raw)`, with the same aliases (`j`, `e`, `f`, `p`, `m`, `u`) as today.
  - `FactsInputs.inputVersion: number` and `SavedFacts.inputVersion: number`. `builtAt` stays as information only.
  - `MATCH_BACKFILL_DAYS = MATCH_WINDOW_DAYS`.

- [ ] **Step 1: Write the failing tests.**
  - matcher postgres: `a sighting that only moves updatedAt is not stale`; `a changed location is stale until its facts are built again`; `a job last seen 8 days ago is not listed`; `an expired job is not listed` (replaces `lists an open job past its expiry…`); `an expired job extended is listed again`.
  - facts postgres: `loads and saves the input version`; `a change between load and save leaves the facts stale`.
  - facts service: `saves the input version it loaded, also on an unchanged rebuild`.
  - rematch: `refuses --days 8`; `parses --days 7`.
  - Type check in `facts.repository.ts`, so a new listing field fails the build: `type Watched = (typeof JOB_FACT_INPUT_COLUMNS)[number] | 'places' | 'expiresAt'`, with an assertion that `keyof ListingRow | 'descriptionText'` equals `Watched`.
- [ ] **Step 2: Run** `npx nx test xjobs -- matcher facts rematch` with the test database URLs → FAIL.
- [ ] **Step 3: Implement.**
  - `STALE_FACTS` becomes: missing, another extraction, an older `FACTS_VERSION`, or `f."inputVersion" <> j."factsInputVersion"`. The `updatedAt` and `expiresAt` tests go.
  - `listStaleJobs` and `listMatchableJobs` add `notExpired(raw)`. `loadCandidate` does not, so a hand-run match of an expired job still returns `closed`.
  - Remove `ON_CURRENT_AGE`, `POST_AGE_STALE_MARGIN_MINUTES` and their tests. `POST_MAX_AGE_DAYS` and `checkPostAge` stay. Comment beside `MATCH_BACKFILL_DAYS`: "Showing more than 7 days, or collecting older posts, needs the re-match at `POST_MAX_AGE_DAYS` back (spec 2026-12-24-match-requests-design)."
  - `--days` accepts 1–7, with the error `--days needs a whole number from 1 to 7`.
- [ ] **Step 4: Run** → PASS, then `npx nx typecheck xjobs`.
- [ ] **Step 5: Commit** `feat(matcher): facts are stale by input version, over 7 days`.

### Task 4: Merged and archived jobs lose their matches in the same save

**Files:**

- Create: `apps/xjobs/src/database/job-matches.ts`
- Modify: `ingest/repositories/jobs.writer.ts:640-690` (`leaveJob`), `database/role-jobs.ts`, `processor/repositories/processor.repository.ts:746-759` (`archiveRoleJobs`), `processor/repositories/archive.repository.ts:90-97`, `matcher.repository.ts` (`upsertMatches`), the Task 1 migration
- Test: `fold.postgres.spec.ts`, `processor.postgres.spec.ts`, `archive.postgres.spec.ts`, `matcher.postgres.spec.ts`

**Interfaces:**

- Produces: `deleteJobMatches(tx: Pick<DatabaseTransaction, 'raw' | 'query'>, jobIds: readonly string[]): Promise<number>`; returns 0 without a query for an empty list.

- [ ] **Step 1: Write the failing tests.**
  - `a job merged by leaveJob has no matches, and its user's decision and view are on the target`.
  - `a dropped post's roles have no matches`; `a role its post no longer lists has no matches`; `an archived actor's post roles have no matches`.
  - matcher: `upsertMatches saves nothing for a merged or archived job` → `{ deliveryIds: [], emailIds: [] }` and no rows.
  - matcher: `a merge that commits while the matcher waits leaves no matches`. Transaction A updates the job to `merged` and holds; `upsertMatches` starts; A deletes the matches and commits; `upsertMatches` resolves; the job has 0 matches.
- [ ] **Step 2: Run** the four specs → FAIL.
- [ ] **Step 3: Implement.**
  - `leaveJob` calls `deleteJobMatches` after `moveViews`.
  - `archivePostRoleJobs` deletes for the ids it archived. `archiveRoleJobs` does the same, now inside one transaction. `archive.repository.ts` uses the helper with the ids it selects.
  - `upsertMatches` first locks each distinct job with `SELECT id FROM normalized_jobs WHERE id = … AND status = 'active' AND "processingStatus" IS DISTINCT FROM 'archived' FOR SHARE`, in id order, and skips rows whose job is not returned. It must be `FOR SHARE`: `FOR KEY SHARE` does not wait for a status update.
  - Run `upsertMatches` through `inRetriedTransaction`, because the new lock can meet ingest's in the other order. Reset the collected ids at the start of each try.
  - Migration: delete the `job_matches` of jobs that are not `active` or are `archived`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(matcher): merged and archived jobs lose their matches at once`.

### Task 5: A city fix raises the counter

**Files:**

- Create: `apps/xjobs/src/modules/facts/repositories/country-jobs.ts`
- Modify: `processor/repositories/vocab.repository.ts:55-72,380-421`, `scripts/vocab-cities.ts`, `scripts/vocab.ts:50-75`, `facts/repositories/facts.repository.ts` and `facts/testing/memory-facts.repository.ts` (remove `markStale`)
- Test: `vocab-cities.spec.ts`, `facts.postgres.spec.ts` (move the four `markStale` tests), `processor.postgres.spec.ts`

**Interfaces:**

- Produces: `bumpCountryJobs(tx: Pick<DatabaseTransaction, 'raw' | 'query'>, countryCode: string): Promise<number>`; `interface CityChangeResult { changed: boolean; affectedJobs: number }`, returned by `approveCity`, `rejectCity`, `aliasCity` and `changeCity`.

- [ ] **Step 1: Write the failing tests.** The four moved tests assert that the counter rose for the same jobs as before (listing country, `places`, openings, hiring scope and company places) and for no others. New: `approving a city raises its country's jobs in the same transaction` (a failure in the bump leaves the city `proposed`); `an alias that adds nothing touches no job`; `a job in the set gets a line`.
- [ ] **Step 2: Run** `npx nx test xjobs -- vocab facts processor.postgres` → FAIL.
- [ ] **Step 3: Implement** `bumpCountryJobs` with the `WHERE` of today's `markStale`, but updating `normalized_jobs` with `"factsInputVersion" = "factsInputVersion" + 1` and leaving `updatedAt` alone. Call it inside each city transaction with the locked row's `countryCode`. `rejectCity` reads the country before the delete. The command prints `…; <n> jobs will be matched again`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(vocab): a city fix marks its jobs as changed`.

### Task 6: Compute facts and decisions without saving them

**Files:**

- Modify: `facts/services/facts.service.ts`, `matcher/services/matcher.service.ts`
- Test: `facts.service.spec.ts`, `matcher.service.spec.ts`

**Interfaces:**

- Produces:
  - `FactsService.compute(jobId: string): Promise<ComputeResult>`: `{ status: 'computed'; row: SavedFacts }` or today's `skipped` results. `build` becomes `compute`, then `current` and `save`.
  - `MatcherService.preview(jobId: string): Promise<{ factsHash: string; rows: StoredMatch[] } | null>`: decides every published profile and writes nothing; null when the job is not matchable or is closed. `matchJob` and `preview` share one private method that turns a candidate, facts and profiles into rows.

- [ ] **Step 1: Write the failing tests**: `compute saves nothing`; `build saves exactly what compute returns`; `preview saves nothing and returns one row per published profile, also when the stored rows are current`; `preview equals what a forced matchJob stores`; `preview is null for a closed job`.
- [ ] **Step 2: Run** `npx nx test xjobs -- facts.service matcher.service` → FAIL.
- [ ] **Step 3: Implement** the split. No behaviour of `build` or `matchJob` changes.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `refactor(matcher): compute facts and decisions without saving`.

### Task 7: `db:match-check`

**Files:**

- Create: `apps/xjobs/src/modules/matcher/check/match-check.repository.ts`, `compare.ts`, `match-check.service.ts`, `apps/xjobs/src/scripts/match-check.ts`, `match-check-args.ts`
- Modify: `apps/xjobs/package.json` (`"db:match-check": "tsx --conditions=@xjobs/source --tsconfig tsconfig.app.json src/scripts/match-check.ts"`)
- Test: `matcher/check/compare.spec.ts`, `match-check.service.spec.ts`, `match-check.postgres.spec.ts`, `scripts/match-check-args.spec.ts`

**Interfaces:**

- Consumes: `staleness.sql.ts`, `MatcherService.preview`, `MatcherRepository.matchesForJob`.
- Produces:

  ```ts
  type StaleTest =
    | 'facts_missing' | 'facts_extraction' | 'facts_version' | 'facts_inputs'
    | 'decision' | 'leftover_matches';
  interface StaleMiss { jobId: string; test: StaleTest }
  interface Difference {
    jobId: string;
    profileId: string | null; // null: the facts differ
    kind: 'facts' | 'decision' | 'rates';
    fields: string[]; // e.g. ['outcome', 'rule:location']
  }
  interface CheckReport {
    stale: StaleMiss[];
    searchesBehind: string[];
    failed: { kind: string; target: string; lastError: string | null }[];
    recomputed: number;
    differences: Difference[];
  }
  compareDecision(stored: StoredMatch, fresh: StoredMatch): Difference | null
  MatchCheckService.run(opts: { recompute: number }): Promise<CheckReport>
  isClean(report: CheckReport): boolean // 'rates' differences do not count
  ```

- [ ] **Step 1: Write the failing tests.**
  - compare: equal rows → null; compares `outcome`, `unverified`, `review`, `locationTier`, `locationRank`, `stackMissing` and each rule's outcome; ignores reasons, `decidedAt` and place times, which move with the clock; only the salary rule and what follows from it differ, with the same `factsHash` → `rates`; the same with another `factsHash` → `decision`.
  - postgres: `reports a job made stale behind the triggers' back` (triggers disabled for one update, `updatedAt` 10 minutes ago) → `facts_inputs`; `is quiet for the same job with an open line`; `is quiet for a change in the last 5 minutes`; `is quiet when an open profile line covers the stale decision`; `reports leftover matches`, `searches behind` and `failed lines`; `the sample leaves out stale jobs`; `writes nothing` (row counts and `max("updatedAt")` of `job_matches`, `job_facts` and `match_requests` unchanged).
  - postgres recompute: a stored `outcome` changed by hand → one `decision` difference; a stored `factsHash` changed by hand together with its row's → one `facts` difference.
  - args: `--recompute 500` → 500; none → 0; `--recompute 0`, `abc` and unknown flags are refused.
- [ ] **Step 2: Run** `npx nx test xjobs -- match-check compare` → FAIL.
- [ ] **Step 3: Implement.** The sample is random jobs in the set that are not stale. Build services by hand as `publish-drafts.ts` does, with `captureRemoteOptIn` and `assertLocalDatabase`, so a remote run needs `XJOBS_ALLOW_REMOTE_DB=1`. Set `default_transaction_read_only` for the command's connections. Print one line per finding, ids and field names only, then a summary. Exit 1 unless `isClean`.
  - Leave out the spec's "waiting more than 15 minutes" test: nothing removes lines until PR 2, so every line would fail it. PR 2 adds it.
- [ ] **Step 4: Run** → PASS. Then run it on the local stack: `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm --filter @xjobs/xjobs db:match-check -- --recompute 20` prints a summary.
- [ ] **Step 5: Commit** `feat(scripts): db:match-check`.

### Task 8: Docs, verification and the PR

**Files:** `apps/xjobs/src/modules/matcher/README.md`, `CLAUDE.md`, `docs/roadmap/phase-3-find-quality/README.md`

- [ ] **Step 1: Update the docs.** Matcher README: the window, staleness by counter, expiry, the 30-day note, merged and archived jobs, the table (written, not read yet) and the check. `CLAUDE.md`: add `db:match-check -- [--recompute <n>]`, and note that `db:rematch --days` takes 1–7. Roadmap row 28: "PR 1 building".
- [ ] **Step 2: Run** `npx nx affected -t lint test build typecheck`, the full db-test suite, and every `*.postgres.spec.ts` in `matcher`, `facts`, `ingest`, `processor`, `email`, `webhooks`, `retention` and `activity` → all green. Compare any failure with `origin/main` before calling it old.
- [ ] **Step 3: Commit** `docs(matcher): match requests, PR 1`, push, and open the PR to `main` with the rollout below in its body.

## Rollout on production (after the owner merges)

- [ ] **Before the merge:** save `calls`, `total_exec_time`, `shared_blks_read` and `shared_blks_hit` of `listStaleJobs`, the sweep's `DELETE`, `email_sweep_enqueue` and the ingest `UPDATE normalized_jobs`, with the time, in the PR thread.
- [ ] **Migration:** `match_requests` exists, all triggers are listed, and `factsInputVersion` and `inputVersion` exist.
- [ ] **After one full weekday:**
  - Lines by reason: `job_ready`, `job_changed` and `post_changed` are all present. `job_changed` is in the hundreds a day at most, not thousands. If it is thousands, find the noisy column before PR 2.
  - The sweep's log shows `deleted: 0`: merged and archived jobs were cleaned in their own save.
  - The ingest `UPDATE`'s mean time is within 20% of before.
  - Ingest and match logs show no deadlock that ran out of retries.
  - `db:match-check -- --recompute 500`, with the owner's approval for the remote run. Every difference is explained. Roles decided on an old post verdict or author list are expected here, because the sweep never re-matched them; PR 2 fixes them. A `facts` difference on a listing is a missed field and must be fixed before PR 2.
- [ ] **By the owner:** edit a profile, and block then unblock an author. Each writes its lines.
- [ ] **Reads:** pages read a day by `listStaleJobs`, before and after.
- [ ] Record the results in the PR thread, then write the PR 2 plan.
