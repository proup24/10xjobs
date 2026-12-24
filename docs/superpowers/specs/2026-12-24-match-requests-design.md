# Match requests: replace the match sweep with a to-do table

Date: 2026-12-24. Phase 3 slice 28 ([brief](../../roadmap/phase-3-find-quality/28-match-sweep-disk-io.md)). Status: draft, waiting for the owner's approval.

"Production" here means the hosted engine and its `10xjobs-dev` database, the only hosted environment today.

Marks: **(owner)** is a decision the owner made; **(my call)** is one the owner can still change.

## Why

Supabase warned on 2026-12-24 that `10xjobs-dev` is using up its Disk IO budget. The match sweep's `listStaleJobs` is 79% of all pages read from outside shared buffers in the statistics kept since 2026-11-05. All of that comes from the query's current version, first run on 2026-12-14: 14,045 runs, 9.1 s and about 29,000 pages read on average.

Every 60 s the sweep tests about 27,000 jobs against every published profile to find the few decisions that are out of date, usually none. The cost grows with jobs × profiles, so it gets worse with every new user.

It was meant as a safety net, but it is the only trigger for most re-matches. That also hides missing triggers, because the sweep repairs them silently.

## Goals

- Every change that can alter a decision asks for the re-match itself. Nothing scans all jobs to find work.
- No decision is lost through a crash, a lost Redis message or an edit made during a re-match.
- The database reads caused by finding match work fall by at least 95%.
- The rollout proves this on the hosted engine before the old sweep is deleted.

## Non-goals

- The email sweep (`email_sweep_enqueue`, about 7% of reads). It is a separate follow-up **(my call)**.
- A covering index on `job_matches`, shrinking its rows, or a compute upgrade.
- Re-matching on daily exchange rates or technology list changes. As today, run `db:rematch` for those.
- Matching rules, facts, and what the lists show do not change.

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

An open, active job (`job` or `post_role`) that Claude has processed, **last seen in the last 7 days (owner)**, down from 30. `MATCH_BACKFILL_DAYS` becomes 7. The match lists already show only 7 days (`match_list_keys`), so nothing visible changes. On 2026-12-24 this was 10,868 jobs instead of 27,017.

- Non-engineering jobs stay in **(my call)**: they are 8% of the set, and 471 of their decisions are in `review`.
- Decisions of jobs older than 7 days stay stored as they are and may be out of date. A job seen again gets a request.
- If the lists ever show more than 7 days, this window must grow first. A comment beside the constant says so.
- `db:rematch --days` accepts 1–7.

## The table

`match_requests`: engine-only, RLS on with no policies.

- **kind**: `job`, `profile`, `searches` or `all`.
- **target**: the job or profile, deleted with it (cascade). None for `all`.
- **slot**: `now`, `expiry` or `post_age`. A job can have one line per slot.
- **reason**: which case asked, for example `job_changed` or `profile_edited`.
- **dueAt**, **priority**, **force** (decide every profile, even on a current row) and **refresh** (reload the vocabulary first).
- **seq**: raised each time the same line is requested again.
- **attempts**, **lastError**, **failedAt**, and a lease (**claimedUntil**).

One line per (kind, target, slot). Asking again updates that line: it raises `seq`, keeps the earlier `dueAt` for `now` lines and the more urgent priority, keeps `force` and `refresh` once set, and clears the failure columns.

**Lost-update rule.** The worker remembers the `seq` it claimed and deletes the line only if `seq` is still the same. If the target changed meanwhile, the line stays and runs again.

## Who writes a line

Triggers live in the database wherever the change is a row write, so they cover the web app, the engine, scripts and SQL alike.

| Case                                                                                    | Line                                                                                        | Written by                                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| New or re-read extraction; listing changed; job seen again; reopened; post role written | `job` / now                                                                                 | trigger on `normalized_jobs`                                                           |
| Job merged or archived                                                                  | `job` / now                                                                                 | the same trigger                                                                       |
| Listing expires                                                                         | `job` / expiry, due at `expiresAt`                                                          | the same trigger; moved when `expiresAt` changes, removed when it is cleared           |
| Post turns 30 days old                                                                  | `job` / post_age, due at `postedAt` + `POST_MAX_AGE_DAYS` + `POST_AGE_STALE_MARGIN_MINUTES` | the same trigger, `post_role` only                                                     |
| Post finished processing, or its set of authors changed (a new share)                   | `job` / now with `force`, for each of its roles                                             | trigger on `normalized_jobs`, `post` rows                                              |
| Profile edited, skills changed, residence, sponsorship or work authorization changed    | `searches` and `profile`                                                                    | trigger when `profiles.matchVersion` rises on a published profile                      |
| Profile published                                                                       | `searches` and `profile`                                                                    | trigger when `state` becomes `published` (`matchVersion` does not rise then)           |
| Searches behind the profile for any other reason                                        | `searches`                                                                                  | trigger when a published profile's `searchesVersion` ends null or below `matchVersion` |
| Blocked author added or removed                                                         | `profile`, for each published profile of the user                                           | trigger when `users.eligibilityVersion` rises                                          |
| City approved, rejected or aliased                                                      | `job` / now with `refresh`, for each affected job                                           | `markStale`, in the same transaction                                                   |
| `MATCHER_VERSION` or `FACTS_VERSION` raised                                             | `all`                                                                                       | the hosted worker at startup                                                           |
| `db:rematch`                                                                            | `job` / now with `force` and `refresh`                                                      | the script                                                                             |

**The `normalized_jobs` trigger must follow the staleness rule exactly.** Facts are stale when `j."updatedAt" > f."builtAt"`. So it writes a line on an insert, and on any update that moves `updatedAt`, `currentExtractionId`, `status`, `processingStatus` or `closed`, when the job is now matchable by its own columns, or has just become merged or archived. A narrower test would leave jobs stale with no request. Ordinary sightings already move `updatedAt`, and that is about 3,700 jobs a day. `db:role-links` changes `postedAt` without moving `updatedAt`, so the trigger also watches `postedAt` and `expiresAt` for the dated lines.

**Post roles read their post.** A role's decision uses the post's hiring verdict and authors, but the processor saves the roles before it finishes the post, and no staleness test looks at the post. So:

- While its post is `processing`, a role's line waits (its `dueAt` moves a little later). Otherwise the 5 s poll could decide it on a missing or old verdict.
- When the post finishes, its roles are decided again with `force`.
- The same happens when a share adds an author, so a blocked author who shares a post now removes its roles. Today's sweep misses this case. Including it is **my call**; it applies the existing blocked-author rule. Only a change in the set of authors counts, not likes or other counts.

**Dated lines** are written only for future dates. When the date has already passed, the `now` line decides the job on its current age.

**Version bumps.** A one-row table keeps the matcher and facts versions last requested. At startup the worker, only with `XJOBS_RUN_SCHEDULES=1`, compares them with the code. If either is higher, it writes the `all` line and saves the new versions in one transaction. After a rollback it saves the lower versions and requests nothing, so going forward again does request a full re-match.

## How the worker runs lines

Every 5 s **(my call)** the match worker claims lines that are due, not failed and not leased, by priority and then due time, using `FOR UPDATE SKIP LOCKED` and a lease. It keeps going until nothing is due. An index makes an empty check a few page reads. After a crash the lease runs out and the line is claimed again.

- **`searches`** brings that profile's searches to its current version (today's `ProfileSearchSync`). It has its own line, so its failure does not block matching. If the swap is skipped because a switch moved, it retries.
- **`profile`** and **`all`** are expanded. One transaction inserts a `job` / now line for every matchable job that has no current decision for that profile (`all`: every matchable job that is stale for any profile, or whose facts are stale) and deletes the expanded line under the `seq` rule. These job lines have lower priority than fresh changes and run newest first. So new jobs never wait behind a profile edit, and a crash halfway loses nothing.
- **`job`** calls `matchJob`, which already decides only the profiles whose decision is out of date, and hands the webhook and email ids on as today. If the job is merged or archived, its matches are deleted instead. A job that is no longer matchable for another reason keeps its decisions, and the line is removed.

Matches of a merged or archived job are deleted by the worker seconds later, not inside the merge's own transaction **(my call, a change from what we discussed)**. Deleting there would mix match, review, webhook and email locks into ingest. The lists already hide those jobs at once.

**Vocabulary.** Facts and matcher each cache the vocabulary for 10 minutes, and `db:vocab` runs in another process. Before running a `refresh` line, the worker reloads both caches unless they were loaded after the line was requested. Without this, a city fix would be rebuilt from the old list and then look current.

**Failures.** A failed line keeps its error and retries with growing delays. After 5 attempts it is marked failed, logged as an error and not retried until something requests it again. Failed lines appear in the check's report.

**The direct Redis nudge from the processor stays**, so a new job matches at once and a local engine without schedules still matches what it processes. The nudged run deletes the line under the same `seq` rule. Only engines with `XJOBS_RUN_SCHEDULES=1` poll the table, so a local engine pointed at the shared database never takes its work. `db:rematch` writes its lines and also sends the nudge, so it keeps working locally. It now refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1`, like the other scripts.

## The check

`pnpm --filter @xjobs/xjobs db:match-check` is read-only. It runs today's staleness test over the 7-day set and lists each job that is out of date, or merged or archived with matches left, and that **has no open line explaining it**: its own line, a `profile` or `all` line that covers it, or a change in the last 5 minutes. For each it prints which test failed. It also lists published profiles whose searches are behind with no open line, failed lines and lines overdue by more than 15 minutes. It exits 1 when it finds anything. It stays after the rollout, to be run by hand.

## Rollout

Three PRs, each merged before the next one is opened.

**PR 1: the table and triggers.** The migration also inserts the dated lines for existing jobs. The window becomes 7 days, which already removes about 60% of the jobs the sweep tests. The sweep still does the work and nothing reads the table yet. Its size stays bounded, because a target has at most one line per slot. Check on production that each case writes its line and that ingest is not slower.

**PR 2: the worker reads the table.** The 60 s sweep stops. In its place the hosted worker runs the check **every hour, for the rollout only**. Each run stores its time, the number of misses and up to 50 examples with their failed test in a small table, so results can be read without server access. It then requests the missed jobs, so a missing trigger costs a user about an hour at most, and it is always reported. One setting returns to the old 60 s sweep without a code change.

**PR 3: remove the old sweep.** Deletes the sweep, the hourly check, its results table and the fallback setting. It keeps `db:match-check`. Opened only when all of these hold:

1. Five weekdays in a row of hourly checks with zero misses. A miss is investigated and fixed, and the count starts again.
2. The check cannot see a decision made on an old post verdict, author list or vocabulary, so these are verified by comparing decisions, not by a clean check. Every case in the table above has happened on production and is recorded with its result. New, changed, expired, 30-day and merged jobs happen by themselves. The owner does these by hand: edit a profile, publish one, change residence, block and unblock an author. A version bump is made on purpose if none is due. A city change is made with `db:vocab`, and the decision itself is compared before and after, not only that the line ran.
3. A crash test: the worker is stopped halfway through a profile re-match and finishes it after the restart.
4. Two profile edits within a few seconds end with every decision on the newest version.
5. No failed lines, and nothing overdue by more than 15 minutes while the worker is running.
6. The reads below reached their target.

**Measuring.** Save `pg_stat_statements` counters before PR 1 and compare full weekdays after PR 1, PR 2 and PR 3. After PR 2, the hourly check plus the polling, claiming and expanding queries together must read at least 95% fewer pages a day than `listStaleJobs` and the sweep's `DELETE` do now. The owner checks that the Disk IO Balance chart stays well above zero across a weekday.

**If it goes wrong.** Before PR 3, turn the 60 s sweep back on with the setting. It finds stale decisions by itself, so nothing needs repair. After PR 3, `db:match-check` finds the problem and `db:rematch` repairs it.

## Tests

- Database tests: every row of "Who writes a line", through each path that makes the change, including the web user's own writes under RLS. Also the `seq` rule, moved and cleared dates, and that a user can't read the table.
- Postgres tests for the worker: claiming, leases, expansion, priorities, retries, a change during a run, and a crash between the match and the delete.
- A role is not decided while its post is processing, and is decided again when the post finishes or gains an author.
- A city fix right after the caches were loaded; an edit during `db:regenerate`; a rollback and return to a newer version.
- One end-to-end test per case, from the change to the new decision, with the sweep off.
- `db:match-check`: finds a job made stale behind the triggers' back, and stays quiet for a job with an open line.

## Left to the builder

Column types and names, the exact indexes, lease length and retry delays, batch and concurrency sizes, how the existing BullMQ worker hosts the 5 s poll, lock order between ingest and the worker, and autovacuum settings for the new table.

The matcher README's trigger and sweep sections, and the commands in `CLAUDE.md`, are updated in the PR that changes each.
