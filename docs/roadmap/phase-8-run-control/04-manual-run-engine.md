# 04: Manual run in the engine

Status: Brief.

## Goal

An admin can start a collection run for any channel now, from the engine API, and the run is recorded so it can be watched (slice 05) and followed through to matches (slice 06).

## Why

Self-hosted users like the owner want recent jobs and matches on demand instead of waiting for the next tick _(user)_. Admin only for now, behind `ADMIN_USERS` _(user)_.

## What exists

- Each channel's worker runs a BullMQ repeatable collect job (`ChannelJobConfig`), with `concurrency: 1` so paid runs don't overlap, and claims due searches with a lease (`claimLeaseMinutes`).
- `CollectionService` runs a tick: picks due search segments, checks the channel's daily budget, starts one Apify run a segment, saves the batch and the `search_segment_runs` row.
- Admin endpoints under `/api/admin/*`, gated by `ADMIN_USERS`; the existing admin pages (`posts-budget`, `prepare`, `rescues`).
- Paused searches: searches of inactive profiles are skipped ([paused searches](../../superpowers/specs/2026-11-23-paused-searches-design.md)).

## In scope

- **Start:** `POST /api/admin/collection-runs` with one or more of LinkedIn job board, LinkedIn posts and Indeed _(user)_.
- **Only the presser's searches** _(user)_: the run collects the searches attached to the presser's own published profiles. A search shared with another user's profile is still run once; its jobs reach every profile that shares it, as ingest does today. Matching, webhooks and emails for those jobs then follow as usual. It queues the same collect job the schedule queues, on the same queue, so it never overlaps a scheduled run _(my proposal)_.
- **Same searches, same window, same budget** _(my proposal)_: a manual run collects what a tick would, and stops where the daily budget stops a tick. If the budget is spent, the API says so instead of starting.
- **A run record** _(my proposal)_: one row per manual (and scheduled) run, its channels, who started it, and its segment runs, so slice 05 can show progress. Engine-only table, RLS on, no policies.
- **Read:** `GET /api/admin/collection-runs` and `/:id`, with each segment run's status, rows, cost and error.

## Out of scope

- The page (slice 05) and the follow-through to matches (slice 06).
- Any user, not just admins, starting a run.
- Greenhouse and Ashby (off, paid, never run on the hosted engine) _(user)_.

## Open questions

- A search shared with another user's profile: does the presser's run include it (the other user then gets its jobs too), or only searches no one else shares?
- Due searches only, or every search regardless of its cursor? A search whose window is already covered would pay for repeat rows only.
- Paused searches: does a manual run include them? Its purpose is "now", for a user who is active by pressing it.
- What happens if the press lands while a scheduled run is running: queue behind it, or join it?
