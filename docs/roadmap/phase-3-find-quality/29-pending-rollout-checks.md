# 29: Pending rollout checks, from 2026-12-26

Date: 2026-12-24
Status: ready to spec; earliest run is after Friday 2026-12-25, on `10xjobs-dev`

## Problem

Several changes are live on dev and their rollout checks were never finished. They sit in four places, some overlap, and some statuses are out of date. Until they are done, slice 28 PR 2 can't be planned, and slices 25, 26 and 27 can't be closed.

This slice runs them once, in one pass, and records the results where each one belongs. It checks and records only: no code, prompt or config changes.

## What is pending

In this order:

| #   | Change                                                                             | Checks                                                                                                        | Why this order                          |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | Match requests PR 1 ([#279](https://github.com/proup24/10xjobs/pull/279))          | [Slice 28](28-match-sweep-disk-io.md#pr-1-checks), the pending rows; baseline in the PR body                  | Blocks slice 28 PR 2                    |
| 2   | Ingest writes PR A ([#280](https://github.com/proup24/10xjobs/pull/280))           | The PR body, with its baseline; [data optimization 01](../data-optimization/01-ingest-writes-only-changes.md) | Shares its measurements with 1          |
| 3   | Listing facts wrapper, one place rule and its follow-ups (#266, #267, #269)        | [Slice 27](27-listing-facts-wrapper-checks.md)                                                                | Was due 2026-12-21, no results recorded |
| 4   | Week of 12-15: stack reading, one place rule, remote scope line (#254, #255, #267) | [Slice 26](26-friday-rollout-checks.md#part-2-after-one-normal-weekday-of-collection), part 2                 | Overlaps with 3; closes slice 25        |

## Check first

The checks mean nothing if collection or processing was down.

- **#280 is live.** It merged on 2026-12-24 at 13:35 UTC. Confirm its CI, Dev database and Deploy engine runs passed, and note the deploy time.
- **Collection ran.** Slice 26 says Apify has refused every run since 12-17; it is reported to have resumed on 2026-12-21. Read `collection_batches` and `search_segment_runs` to find the weekdays that collected normally.
- **The processor is reading jobs.** It was reported to have made no Claude call after 2026-12-22 10:29 UTC, with 967 listings and 252 posts pending. If it is still stalled, tell the owner before going on.
- **The counters are comparable.** `pg_stat_statements` was not reset since the baselines.

## Known traps

- **#279 and #280 can't be told apart.** They went live about an hour apart, so a change in ingest time belongs to both. #280 also writes new shapes of the ingest `UPDATE`: group them.
- **12-25 is a holiday.** If its volume is low, keep the per-call numbers and repeat the daily totals on Monday 2026-12-28.
- **Compare differences between two snapshots,** not totals since the last reset.
- **Shared checks run once.** Slices 26 and 27 both read decision shares, broken JSON, output tokens and place-limited emails. Record the result in both.
- **The sending key and gate hash on the pages may be old.** Read the current ones.

## Limits

- Read-only: the `supabase-dev` MCP and the read-only `db:*` reports. No evals, paid runs, `db:reprocess` or `db:rematch`.
- `db:match-check -- --recompute 500` on dev needs the owner's OK first. Run it from an up-to-date `main`, away from collection ticks.
- Claude has no server access. For worker logs (`deleted: 0`, deadlocks, `Processing paused`), the owner runs the commands.
- A wrong email sent: stop and tell the owner at once. The owner decides whether to turn sending off.

## Owner, by hand

- Edit a profile, then block and unblock an author, twice (slice 28).
- The UI checks at 360px and on desktop (slice 26, part E).

## Out of scope

- PR [#275](https://github.com/proup24/10xjobs/pull/275) (ML or AI engineer). It waits for the owner's decisions in the [post eval flakiness spec](../../superpowers/specs/2026-12-21-post-eval-flakiness-design.md).
- The slice 28 PR 2 plan, and fixes for anything the checks find. Each gets its own slice or PR.

## Open questions for the spec

1. Which weekday counts for slices 26 and 27: one that already passed since 12-21, or the first normal one after 12-25? #280 changes no decision, so an earlier day may do.
2. Slice 26 part 2 was written for matcher v21 and the prompt of 12-20. Which of its checks still say something, and which can be dropped?
3. Is one `--recompute 500` run enough, or should it be repeated after a normal weekday?

## Done when

- Every check above has a dated result with its numbers on its own slice page: passed, failed, or not checkable and why.
- The statuses of slices 25 to 28 and data optimization 01 match what was verified. A slice is done only when all its checks pass.
- The owner has a list of failures with a suggested next step for each, and a clear yes or no on planning slice 28 PR 2.
