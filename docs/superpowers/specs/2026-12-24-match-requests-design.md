# Match requests: replace the match sweep with a to-do table

Date: 2026-12-24. Phase 3 slice 28 ([brief](../../roadmap/phase-3-find-quality/28-match-sweep-disk-io.md)). Status: draft, waiting for the owner's approval.

"Production" here means the hosted engine and its `10xjobs-dev` database, the only hosted environment today.

Marks: **(owner)** is a decision the owner made; **(my call)** is one the owner can still change.

## Why

Supabase warned on 2026-12-24 that `10xjobs-dev` is using up its Disk IO budget. The match sweep's `listStaleJobs` is 79% of all pages read from outside shared buffers in the statistics kept since 2026-11-05. All of that comes from the query's current version, first run on 2026-12-14: 14,045 runs, 9.1 s and about 29,000 pages read on average.

Every 60 s the sweep tests about 27,000 jobs against every published profile to find the few decisions that are out of date, usually none. The cost grows with jobs × profiles, so it gets worse with every new user.

It was meant as a safety net, but it is the only trigger for most re-matches. That also hides missing triggers, because the sweep repairs them silently.

## Goals

- Every change that matters to a decision asks for the re-match itself. Nothing scans all jobs to find work.
- Changes that don't matter to a decision cause no work.
- No decision is lost through a crash, a lost Redis message or an edit made during a re-match.
- The database reads caused by finding match work fall by at least 95%.
- The rollout proves this on the hosted engine before the old sweep is deleted.

## Non-goals

- The email sweep (`email_sweep_enqueue`, about 7% of reads). It is a separate follow-up **(my call)**.
- A covering index on `job_matches`, shrinking its rows, or a compute upgrade.
- Re-matching on daily exchange rates or technology list changes. As today, run `db:rematch` for those.
- Sending a listing back to Claude when its description changes. As today, that does not happen.
- Matching rules and what the lists show do not change.

## Anti-goals

- A right job hidden, or a wrong one sent, because its trigger was missed.
- A check that repairs misses without reporting them.

## Approaches

| Approach                                                                 | Trade-off                                                                                                                                                                               |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. To-do table in Postgres (picked by the owner)**                     | The request is saved in the same transaction as the change, so neither exists without the other. Costs a table, triggers and a small query every few seconds.                           |
| B. Messages straight to Redis                                            | No table and no polling. But a message is lost if Redis is down or the engine stops just after the save, and the web app's direct database writes would each need a call to the engine. |
| C. Keep the sweep, but test only changed jobs, with an hourly full check | The smallest change. The owner rejected it: a sweep is not a good safety net, and it should go completely.                                                                              |

## What gets matched

An open, active job (`job` or `post_role`) that Claude has processed, not past its `expiresAt`, and **last seen in the last 7 days (owner)**, down from 30. `MATCH_BACKFILL_DAYS` becomes 7. The match lists already show only 7 days (`match_list_keys`), so nothing visible changes. On 2026-12-24 this was 10,868 jobs instead of 27,017.

- Non-engineering jobs stay in **(my call)**: they are 8% of the set, and 471 of their decisions are in `review`.
- Decisions of jobs older than 7 days stay stored as they are and may be out of date. A job that comes back is matched again.
- `db:rematch --days` accepts 1–7.

## The four reasons to re-match (owner)

| Reason                                                   | What is matched                                 | Lines written            |
| -------------------------------------------------------- | ----------------------------------------------- | ------------------------ |
| **1. Claude finished reading a job or post**             | That job, or the post's roles, for all profiles | `job`                    |
| **2. A field we match on changed, or the job came back** | That job, for all profiles                      | `job`                    |
| **3. A profile changed or was published**                | That profile, over the jobs above               | `profile` and `searches` |
| **4. We shipped new rules**                              | Every job above, for all profiles               | `all`                    |

`db:rematch` stays as the manual fifth way: it writes `job` lines with `force`.

All profiles are checked in 1 and 2 because a change such as "now remote" can make a job right for a profile it was wrong for. No Claude call is made.

### What does not need a line

- **An ordinary sighting.** Today each one rebuilds the job's facts, about 3,700 jobs a day. Of about 10,800 listings seen in the 7 days to 2026-12-24, only 240 had a change in a matched field other than the description, and 505 with it.
- **Expiry.** It changes no decision, and `match_list_keys` and `match_details` already hide a job by `expiresAt`.
- **A post turning 30 days old.** With a 7-day window it can't happen while the role is in the set: of 9,158 roles, the oldest was 13.7 days old when last seen. The rule itself stays and still rejects an older post when it is matched. **If we show more than 7 days or collect older posts, this reason must come back.** A comment beside `MATCH_BACKFILL_DAYS` says so.
- **Merged and archived jobs.** Their matches are deleted in the same save (below).

## How a change is noticed

**A counter on the job, like `profiles.matchVersion`.** `normalized_jobs` gets a counter that a database trigger raises when a field that facts read changes. `job_facts` records the counter it was built from. Facts are stale when the two differ. This replaces the `updatedAt > builtAt` test, which every sighting sets off. A counter is used, not a time, because two overlapping transactions can write times out of order.

The fields are the listing columns `FactsRepository.loadInputs` reads: workplace type, country, region, city, geo id, location, the salary columns, experience level, contract type, the description, and `places`. Inside `places` only each entry's source, location fields and closed flag count, not its dates or links. A test fails when `loadInputs` reads a column the trigger does not watch.

The trigger on `normalized_jobs` writes a `job` line when the job is in the matched set by its own columns and:

- the counter rose, or `currentExtractionId` changed; or
- it came back: last seen more than 7 days earlier, or it was closed, expired, merged, archived or not processed before this save.

**City fixes** use the same path **(owner)**: `db:vocab cities` raises the counter of the affected jobs (today's `markStale` selection), in the same transaction as the city change.

**Post roles read their post.** A role's decision also uses the post's hiring verdict and authors, but the processor saves the roles before it finishes the post. So:

- A role's line waits while its post is `processing`. Otherwise it could be decided on a missing or old verdict.
- When a post finishes, or a new share adds an author, a trigger writes a line with `force` for each of its roles. A blocked author who shares a post then removes its roles, which today's sweep misses. Including that is **my call**; it applies the existing blocked-author rule.

**Profiles.** Triggers write the lines when, on a published profile:

- `matchVersion` rises (preferences, skills, residence, sponsorship, work authorization): `profile` and `searches`.
- `state` becomes `published`, which does not raise `matchVersion`: `profile` and `searches`.
- the user's `eligibilityVersion` rises (blocked authors): `profile`, for each of the user's published profiles.
- `searchesVersion` ends empty or below `matchVersion`, for example after an edit during `db:regenerate`: `searches`.

**New rules.** A one-row table keeps the `MATCHER_VERSION` and `FACTS_VERSION` last requested. At startup the hosted worker compares them with the code. If either is higher, it writes the `all` line and saves the new versions in one transaction. After a rollback it saves the lower versions and requests nothing, so going forward again does request a full re-match.

## Merged and archived jobs

The code that merges or archives a job deletes its matches in the same transaction **(owner)**, as `db:archive-actor` already does. The places are `leaveJob`, `archivePostRoleJobs` and `archiveRoleJobs`. In `leaveJob` the delete comes after the user's decisions and views have moved.

The matcher may be deciding the same job at that moment. So saving a decision first locks the job row and skips the save if the job is no longer active or is archived. A job that becomes active again gets a line, as above.

The migration deletes any matches such jobs still have.

## The table

`match_requests`: engine-only, RLS on with no policies.

- **kind**: `job`, `profile`, `searches` or `all`, and its **target**, deleted with it (none for `all`).
- **reason**, **priority**, and **force** (decide every profile, even on a current row).
- **seq**: raised each time the same line is requested again.
- **attempts**, **lastError**, **notBefore** (the next try), **failedAt**, and a lease.

One line per target. Asking again raises `seq`, keeps the more urgent priority, keeps `force` once set, and clears the failure columns.

**Lost-update rule.** The worker remembers the `seq` it claimed and deletes the line only if `seq` is still the same. If the target changed meanwhile, the line stays and runs again.

## How the worker runs lines

Every 5 s **(my call)** the match worker claims lines that are ready, by priority and then age, using `FOR UPDATE SKIP LOCKED` and a lease. It keeps going until nothing is ready. An index makes an empty check a few page reads. After a crash the lease runs out and the line is claimed again.

- **`job`** calls `matchJob`, which already decides only the profiles whose decision is out of date, and hands the webhook and email ids on as today. If the job is no longer in the matched set, the line is removed and its decisions stay.
- **`profile`** and **`all`** are expanded. One transaction inserts a `job` line for every job in the set that has no current decision for that profile (`all`: for any profile, or whose facts are stale) and deletes the expanded line under the `seq` rule. These lines have lower priority than fresh changes and run newest first. So new jobs never wait behind a profile edit, and a crash halfway loses nothing.
- **`searches`** brings that profile's searches to its current version (today's `ProfileSearchSync`). It has its own line, so its failure does not block matching. A skipped swap is retried.

**City list.** Facts and matcher each keep the vocabulary for 10 minutes, and `db:vocab` runs in another process. A stored vocabulary version, raised by every `db:vocab` change, tells the worker to reload before it matches. Without this, a city fix would be rebuilt from the old list and then look current.

**Failures.** A failed line keeps its error and retries with growing delays. After 5 attempts **(my call)** it is marked failed, logged as an error and not retried until something requests it again.

**The direct Redis nudge from the processor stays**, so a new job matches at once and a local engine without schedules still matches what it processes. The nudged run deletes the line under the same `seq` rule. Only engines with `XJOBS_RUN_SCHEDULES=1` read the table or write the `all` line, so a local engine pointed at the shared database never takes its work. `db:rematch` writes its lines and also sends the nudge, so it keeps working locally. It now refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1`, like the other scripts.

## The check

`pnpm --filter @xjobs/xjobs db:match-check` is read-only and stays after the rollout, to be run by hand. It exits 1 when it finds anything.

- **Stale check:** each job in the set that is out of date, and each merged or archived job with matches left, that **has no open line explaining it** and did not change in the last 5 minutes. It also lists published profiles whose searches are behind with no line, failed lines, and lines waiting more than 15 minutes.
- **Recompute check** (`--recompute <n>`): takes n random jobs, builds their facts and decisions again in memory with a fresh vocabulary, and compares them with the stored ones, saving nothing. The stale check trusts the counters, so it can't see a field the trigger forgot. This one can. Differences caused only by exchange rates are listed apart, because they are expected.

## Rollout

Three PRs, each merged before the next one is opened.

**PR 1: notice the changes.** The counter, the table, the triggers, deleting matches in the same save, the 7-day window, and `db:match-check`. The old sweep still does the work every 60 s, on 60% fewer jobs and with the new staleness test. Nothing reads the table yet; its size is bounded, because a target has at most one line. Check on production that each reason writes its line, that ordinary sightings don't, that ingest is not slower, and that the recompute check is clean.

**PR 2: the worker reads the table.** The 60 s sweep stops. In its place, **for the rollout only**, the hosted worker runs the stale check every hour and the recompute check on 500 jobs once a day. Each run stores its time, counts and up to 50 examples in a small table, so results can be read without server access. Missed jobs are then requested, so a missing trigger the stale check can see costs a user about an hour at most, and it is always reported. One setting returns to the old 60 s sweep without a code change.

**PR 3: remove the old sweep.** Deletes the sweep, the scheduled checks, their results table and the fallback setting. Opened only when all of these hold:

1. Five weekdays in a row with zero misses in both checks. A miss is investigated and fixed, and the count starts again.
2. Each reason has happened on production, and the decision itself was compared before and after. Claude reading a job, a changed field, a job coming back, and a merged job happen by themselves. The owner does these by hand: edit a profile, publish one, change residence, block and unblock an author. A city fix is made with `db:vocab`. A version bump is made on purpose if none is due.
3. A crash test: the worker is stopped halfway through a profile re-match and finishes it after the restart.
4. Two profile edits within a few seconds end with every decision on the newest version.
5. No failed lines, and nothing waiting more than 15 minutes at normal priority while the worker is running.
6. The reads below reached their target.

**Measuring.** Save `pg_stat_statements` counters before PR 1 and compare full weekdays after each PR. After PR 2, the checks plus the reading, claiming and expanding queries together must read at least 95% fewer pages a day than `listStaleJobs` and the sweep's `DELETE` do now. The owner checks that the Disk IO Balance chart stays well above zero across a weekday.

**If it goes wrong.** Before PR 3, turn the 60 s sweep back on with the setting. It finds stale decisions by itself. A field missing from the trigger is fixed in the trigger and repaired with `db:rematch`, because the old sweep now uses the same counter. After PR 3, `db:match-check` finds the problem and `db:rematch` repairs it.

## Tests

- Database tests: each reason writes its line through every path that makes the change, including the web user's own writes under RLS. An ordinary sighting, a new expiry date and a new applicant count write none. A user can't read the table.
- Every path that merges or archives a job leaves no matches, also when the matcher saves a decision at the same moment. The user's decisions still move.
- Postgres tests for the worker: claiming, leases, expansion, priorities, retries, a change during a run, and a crash between the match and the delete.
- A role is not decided while its post is processing, and is decided again when the post finishes or gains an author.
- A city fix right after the vocabulary was loaded; an edit during `db:regenerate`; a rollback and return to a newer version.
- One end-to-end test per reason, from the change to the new decision, with the sweep off.
- `db:match-check` finds a job made stale behind the triggers' back, finds a wrong stored decision with `--recompute`, and stays quiet for a job with an open line.

## Left to the builder

Column names and types, how existing rows get their first counter, the exact indexes, lease length and retry delays, batch and concurrency sizes, how the existing BullMQ worker hosts the 5 s read, lock order between ingest and the worker, and autovacuum settings for the new table.

The matcher and facts READMEs, and the commands in `CLAUDE.md`, are updated in the PR that changes each.
