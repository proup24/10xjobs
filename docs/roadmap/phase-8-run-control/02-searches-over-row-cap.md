# 02: Searches over the row cap

Status: Brief.

## Goal

No LinkedIn job-board search loses jobs to the row cap on a 24-hour window.

## Why

The new search has no sort order, so a run that stops at `maxRowsPerSearch` (1,000) keeps a random 1,000 of the day's jobs, not the newest. Under hourly one-hour runs, the Europe remote group (geoId 100506914) fetched 1,868, 1,784 and 1,106 rows a day on 2026-11-23 to 11-25, and Asia remote (103644278) 1,146 on 11-25. One 24-hour run of either would have dropped hundreds of jobs at random. That is the "missing the right jobs" anti-goal.

## What exists

- `maxRowsPerSearch: 1000` and `maxRunChargeUsd: 1.1` in `LinkedinJobBoardCollector.config`.
- Keyword-unit chunking: a search group's keywords are already split into several runs a tick (27 runs a tick for 9 groups on 2026-12-09) ([merge level searches](../../superpowers/specs/2026-11-23-merge-level-searches-design.md)).
- `linkedin_search_splits` (empty on dev) and `db:split-check`, a paid one-off that checks halving a group keeps at least 95% of the merged search's jobs.
- `truncatedQueryIds` and `capped` on `search_segment_runs`; `searchTotals` stores LinkedIn's own total when the actor returns it.

## In scope

- **Measure first:** slice 01's first days of 24-hour runs show which searches hit the cap, and by how much (`fetched` against LinkedIn's total).
- **Then pick per search, from the data** _(my proposal)_: raise the cap where the cost is fine, split the keyword set further where it isn't, or both. A run that still hits the cap is reported, not silently cut.
- A capped run is visible where the owner looks (slice 05's page, `db:analyze` or both).

## Out of scope

- How often to run (slice 03). Slice 03's cost numbers use this slice's result.

## Open questions

- Does harvestapi return LinkedIn's total (`_meta.pagination`) on the new search? Without it, "how much was cut" can only be estimated.
- Is splitting by keyword enough, or does the new search need splitting by place too?
- The new search may return fewer rows than the old one for the same keywords; the first days tell.
