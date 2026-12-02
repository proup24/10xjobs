# 14: Decisive activity signals

Found 2026-12-01 on `10xjobs-dev`. The owner asked for this slice.

**Built (2026-12-01)** in PR 184. See the [spec](../../superpowers/specs/2026-12-01-decisive-activity-signals-design.md) and the [plan](../../superpowers/plans/2026-12-01-decisive-activity-signals.md).

## Background

A dev user with job views only and no decisions since 2026-11-21 kept 36 job board searches running. [Slice 12](12-activity-signals.md) made job views and webhook callbacks count as activity, so looking at jobs was enough to stop a pause.

## Owner's decisions (2026-12-01)

- Job views no longer count as activity.
- A bare webhook callback, including a ping, no longer counts. Only feedback that records a decision does.
- Decisions from any source, review choices, Resume and publishing a profile count.
- Turning on a published profile's search switch (job board, posts, Indeed) counts.

## Rollout checks

1. On the first job board tick after the engine deploys, the views-only user's job board builders get `pausedAt`, and harvestapi runs per tick drop. **Verified on dev (2026-12-01).** The engine deployed at 12:47 UTC. All 36 of that user's harvestapi builders paused at 13:00:00, and harvestapi runs went from 6 an hour to 0. The user's last switch turn-on (2026-11-30 08:41) was outside the 24 hours.
2. After a Resume, a decision or a switch turn-on, they wake on the next tick. Waits until that user acts; the activity Postgres specs cover it.

## Follow-ups

- When turning a switch off fails, the rollback in `profiles.service.ts` turns it back on. The trigger then restamps its `*SearchOnAt`, so the failure counts as a turn-on and keeps the user active up to 24 hours longer.
- CI never sets the `*_TEST_DATABASE_URL` variables, so every engine `*.postgres.spec.ts` is skipped there. Four had gone stale on `main` (fixed in PR 188).
