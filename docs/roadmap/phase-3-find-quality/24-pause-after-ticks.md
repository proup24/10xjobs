# 24: Pause after ticks

Found 2026-12-12. The owner's own searches kept pausing during quiet periods they didn't cause: collection outages, Apify refusals, empty weekends.

**Building (2026-12-12).** See the [spec](../../superpowers/specs/2026-12-12-pause-after-ticks-design.md) and the [plan](../../superpowers/plans/2026-12-12-pause-after-ticks.md).

## Background

[Slice 14](14-decisive-activity-signals.md) paused a scope when one qualified match had waited 24 hours with no activity. A single stale match was enough, and an outage on the engine's side still paused users.

## Decision

A scope (job board, Indeed, posts) pauses only after new matches plus N clean weekday collection ticks with no activity. `SEARCH_PAUSE_AFTER_HOURS` is removed. The API returns `newMatches`, `newMatchesSince` and `ticks` per scope, and the paused notice shows them.

## Rollout checks

Owner runs these on dev after the merge and deploy.

1. The migration applied: `collection_ticks` exists, and the first ticks after deploy add one row per tick for each of `LINKEDIN_JOB_BOARD`, `INDEED`, `LINKEDIN_POSTS`. While Apify refuses runs, `doneQueryIds` is empty.
2. On the first tick of each scope, builders paused under the old rule wake (`pausedAt` cleared).
3. Once collection is healthy: a user with a new job board match and no activity pauses only after 6 clean weekday board ticks. Their notice shows the counts. A decision wakes them on the next tick.
4. Posts take about 3 weekdays to pause, because the daily budget ends collection early. This is expected, not a bug.
5. The owner removes `SEARCH_PAUSE_AFTER_HOURS` from the hosted `.env` if it is set.
