# The match worker reads `match_requests`

Date: 2026-12-25. Slice `match-requests-worker`. Status: draft, waiting for the owner's approval.

This is PR 2 of the approved [match requests design](../../../docs/superpowers/specs/2026-12-24-match-requests-design.md) ("the design"). The design still holds. This document says what PR 2 contains, settles what the design left open, and lists where it departs from it.

Marks: **(owner)** is a decision the owner made; **(my call)** is one the owner can still change.

## Why

The 60 s match sweep tests every recent job to find the few that need a new decision. Since PR 1 it still reads about 55M pages a day from outside shared buffers on dev, and its `DELETE` about 5M. That is the main cause of Supabase's Disk IO warning. PR 1 already records every change in `match_requests`, and its weekday check on 2026-12-25 was clean. Nothing reads the table yet.

## Goals

- The hosted worker matches from `match_requests`; the 60 s sweep no longer runs.
- No decision is lost through a crash, a lost Redis message or an edit made during a match.
- A missed job is found within about an hour, recorded, and matched.
- The new queries and both checks together read at most 3M pages a day on dev, 95% less than the 60M above.
- One setting brings the old sweep back without a code change.

## Non-goals

- Deleting the old sweep (`remove-match-sweep`) or changing the email sweep (`email-sweep`).
- Changing a matching rule, or what the lists show.
- Matching again after a daily exchange-rate or technology-list change. `db:rematch` stays the way to do that.

## Anti-goals

- A right job hidden, or a wrong one sent, because its request was lost.
- A check that repairs a miss without recording it.
- A local engine that takes work from the shared database.

## Approaches

The design chose the to-do table over Redis messages and over a smaller sweep. One choice was left for this slice: a listing whose city is not known yet counts as being anywhere in its country, so an onsite job there passes for a profile that wants another city. When a later job adds the city, the earlier listing stays wrong.

| Approach                                    | Trade-off                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Fix them when the city is added (owner)** | The listings are right within seconds. Costs a small index and a query per new city, about 44 a day. |
| Leave them and list them separately         | No new code in the processor. A wrong onsite match can stay for up to 7 days.                        |

## Reading the table

Only an engine with `XJOBS_RUN_SCHEDULES=1` reads, claims or deletes lines.

- Every 5 s the match worker claims ready lines by priority, then age, with `FOR UPDATE SKIP LOCKED` and a lease, until none is ready. A line is ready when it has not failed, its `notBefore` has passed and no lease is running.
- A role's line is not ready while its post is `processing`.
- The worker remembers the `seq` it claimed. It deletes the line only if `seq` is unchanged. Otherwise it ends the lease, so the line runs again.
- A line that throws keeps its error and is tried again after a growing delay. After 5 attempts it gets `failedAt`, is logged as an error, and waits until something requests it again. A lease that runs out counts as an attempt **(my call)**, so a line that kills the worker cannot loop forever.

| Kind       | What the worker does                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `job`      | Calls `matchJob`, with `force` when the line has it, and hands on the webhook and email ids as today. A job that is not matchable or is closed just loses its line. A job whose stored extraction cannot be read fails, so it is seen and not requested again every hour. |
| `profile`  | In one transaction: a `job` line for every job in the set with no current decision for that profile, then the `profile` line is deleted under the `seq` rule.                                                                                                             |
| `all`      | The same, for jobs with stale facts or no current decision for some published profile.                                                                                                                                                                                    |
| `searches` | Brings that one profile's searches to its current version. A skipped swap is retried. An unpublished profile just loses its line.                                                                                                                                         |

Expanded lines have priority 1, after fresh changes at 0, and run most recently seen job first. Expanding never lowers the urgency or drops the `force` of a line that is already there.

**The processor's Redis message stays**, so a new job is matched at once. On an engine that reads the table, that run also applies the line's `force` and deletes the line under the `seq` rule. Elsewhere it leaves the table alone **(my call; the design did not say)**. Both can run the same job at once, so the next rule matters.

**An older run never overwrites a newer decision (my call).** Today both the decision and the facts are saved without looking at what is stored, and the sweep repairs a late write. Without it, a run that read the old profile or the old post could finish last, after the line was deleted. So:

- Saving a decision or facts first locks the job row, and a role's post row, and checks that the inputs the run read are still the current ones: the job's `factsInputVersion` and extraction, and the post's extraction and authors.
- A decision never replaces one made on a higher `matchVersion` or `eligibilityVersion`.
- A run whose inputs are out of date saves nothing and starts again with fresh ones, up to 3 times, then fails like any other error.

This holds on every engine, with or without schedules.

**First start.** About 2,750 lines are waiting on dev, 341 of them roles with `force`. They run normally. Roles that now qualify may send an email or a webhook under the usual limits.

## New rules

A one-row, engine-only table keeps the `MATCHER_VERSION` and `FACTS_VERSION` last requested. When a table-reading worker starts:

- Either version in the code is higher, or there is no row: write the `all` line and save the versions, in one transaction.
- The code is lower (a rollback): save the lower versions, request nothing.

## New cities

When the processor adds a city, the same transaction raises `factsInputVersion` on the matched-set listings in that country whose `city` is that name, compared the way the resolver compares names. The PR 1 trigger then writes their lines. An index on country and city keeps this from scanning the table.

The migration does the same once for cities first seen in the 7 days before it, so listings that are already wrong are fixed too.

A listing that names the city only inside `places` (one job posted in several places) or only in its location text is not found this way. The recompute check lists such a difference separately, as `new city`, and requests the job. The rule: the facts are built again without the cities first seen after the stored facts were saved. If they then equal the stored facts, the difference and any decision difference that follows from it are `new city`. Like exchange rates, that does not count as a miss **(my call)**.

## Vocabulary

The design wanted a stored vocabulary version. PR 1 already compares a signature of the `cities` table before each use, which does the same without a counter to keep. This slice extends that to approved technology tags, so `db:rematch` right after `db:vocab techTags` no longer uses a list up to 10 minutes old **(my call, departs from the design)**. Regions and countries only change with a deploy, which restarts the worker.

## Checks during the rollout

Both run on the hosted worker, in their own queue, one at a time, so they never take a matching slot.

- **Stale check**, every hour.
- **Recompute check** on 500 random jobs, once a day at 03:30 UTC, away from collection.

Both use the read-only check behind `db:match-check`. After it ends, a separate step acts on what it found:

| Found                                                       | Then                                        |
| ----------------------------------------------------------- | ------------------------------------------- |
| Out-of-date job, or a job whose recomputed decision differs | A `job` line, with `force` for a difference |
| Exchange-rate difference                                    | Nothing                                     |
| Searches behind                                             | A `searches` line                           |
| Matches left on a merged or archived job                    | They are deleted                            |
| Failed line, or a line waiting over 15 minutes              | Recorded only                               |

A failed line explains its target: the job, or the profile's jobs or searches. They are reported once, as the failed line, and are not requested again by the check. Otherwise a job that always fails would be retried every hour. A failed line still makes the check not clean **(my call)**.

Each run stores its kind, start, end, counts, up to 50 examples (ids and field names only) and any error in an engine-only table. A check that crashed is therefore visible, and is not a clean run.

`db:match-check` gains the 15-minute test. It measures from when a line became ready, and leaves out priority 1 lines and roles waiting for their post.

## Going back

`MATCH_SWEEP_FALLBACK=1` in the hosted `.env`, then a restart, brings the 60 s sweep back exactly as it is today. The worker then stops reading the table and stops the scheduled checks. Lines keep collecting, at most one per target, and run when the setting is removed. The default is off.

## `db:rematch`

It writes `job` lines with `force` and also sends the Redis message, so it still works with a local engine. It refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1`.

## Locks

PR 1's notes expected a deadlock between blocking an author and saving the same profile's skills. A simplified copy of the tables and locks did not deadlock, because `replace_profile_skills` locks the profile with `FOR NO KEY UPDATE`. It did deadlock with `FOR UPDATE`. So:

- No new lock order is added. A database test runs the real block and the real skill save at the same time, with no line present, in both orders.
- Rule for later code: do not lock a profile `FOR UPDATE` and then change something that requests a match.
- Engine transactions that touch lines take job rows before lines, take several in id order, and are retried on a deadlock.

## Tests

- Postgres: claiming by two workers, lease expiry, priorities, retries and the fifth failure, a request during a run, a crash between match and delete, an older run that finishes after a newer one (profile edit, changed job, post's new verdict or author), an unreadable extraction, a failed line the check does not request again, expansion for `profile` and `all`, a role waiting for its post, first start, version bump, rollback and return.
- A new city re-matches an earlier listing under another spelling, and leaves other countries and cities alone.
- Each reason, from the change to the new decision, with the sweep off.
- An engine without schedules leaves every line alone. With the fallback on, the sweep runs and lines stay.
- The scheduled checks record a planted miss and request it; a difference from a new city is listed apart.
- The block and skill-save test above.

CI does not run the Postgres specs. They are run locally and the result goes in the PR.

## Rollout

One PR. Merge it outside the 10:00, 14:00 and 18:00 Morocco collection ticks. Save the `pg_stat_statements` counters just before.

1. Within an hour: the waiting lines are gone, none failed, and the first stale check is recorded.
2. After one full weekday: pages read by the claim, expansion and match-check queries, at most 3M. The matching itself is not counted, as it was not before.
3. By the owner: edit a profile, publish one, change residence, block and unblock an author. Each reaches its new decisions within a few minutes.
4. The crash test and the two quick edits from the design's PR 3 conditions.

The five clean weekdays are counted in `remove-match-sweep`, not here. If something is wrong, turn the fallback on.

The matcher and facts READMEs, `.env.example` and the commands in `CLAUDE.md` change in this PR.

## Left to the builder

Lease length, retry delays, batch and concurrency sizes, how the 5 s read is hosted, table and column names, indexes for the claim, how "most recently seen first" is stored, and autovacuum settings for `match_requests`.
