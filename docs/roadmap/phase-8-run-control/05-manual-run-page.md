# 05: Manual run page

Status: Brief.

## Goal

An admin page to start a collection run and watch it, like a run in the Apify console _(user)_.

## What exists

- Admin pages in `apps/web/src/app/(app)/admin/` (`posts-budget`, `prepare`, `rescues`), gated by `ADMIN_USERS` through the engine API.
- Slice 04's start and read endpoints.
- UI rules: `apps/web/DESIGN.md`, built only from `components/ui` and theme tokens.

## In scope

- **Start:** pick channels (LinkedIn job board, LinkedIn posts, Indeed _(user)_), see what a run would do before pressing Run: the presser's searches due and the budget left today _(my proposal)_.
- **Watch** _(my proposal)_: each search's status (queued, running, done, failed, capped), rows, cost, duration and error in plain words, such as "the actor rejected the input: postedLimit 1h"; the run's totals; it refreshes while the run is live.
- **History:** recent runs, manual and scheduled, so a silent failure like 2026-12-04 to 12-09 shows at a glance.

## Out of scope

- Processing and matching progress (slice 06).
- Editing schedules from the UI.

## Open questions

- Live updates by polling or by Supabase Realtime.
- Links into Apify for each run (the run id is stored); admins only, so the link is safe to show.
- Mobile: admin pages so far are checked at 360px; does this one need it?
