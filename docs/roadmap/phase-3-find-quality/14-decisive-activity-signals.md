# 14: Decisive activity signals

Found 2026-12-01 on `10xjobs-dev`. The owner asked for this slice.

**Planned.** See the [spec](../../superpowers/specs/2026-12-01-decisive-activity-signals-design.md) and the [plan](../../superpowers/plans/2026-12-01-decisive-activity-signals.md).

## Background

A dev user with job views only and no decisions since 2026-11-21 kept 36 job board searches running. [Slice 12](12-activity-signals.md) made job views and webhook callbacks count as activity, so looking at jobs was enough to stop a pause.

## Owner's decisions (2026-12-01)

- Job views no longer count as activity.
- A bare webhook callback, including a ping, no longer counts. Only feedback that records a decision does.
- Decisions from any source, review choices, Resume and publishing a profile count.
- Turning on a published profile's search switch (job board, posts, Indeed) counts.

## Rollout checks

1. On the first job board tick after the engine deploys, the views-only user's job board builders get `pausedAt`, and harvestapi runs per tick drop.
2. After a Resume, a decision or a switch turn-on, they wake on the next tick.
