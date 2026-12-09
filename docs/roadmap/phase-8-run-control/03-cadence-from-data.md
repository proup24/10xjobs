# 03: Cadence from data

Status: Brief.

## Goal

Each Apify channel (LinkedIn job board, LinkedIn posts, Indeed) runs on a schedule picked from our own data: how late each candidate schedule delivers jobs, against what it costs _(user: "use the data we have to decide how often it's worth re-collecting")_. Scheduled runs stay on, as an option beside the manual run _(user)_.

## Why

With a 24-hour window, every extra run in a day pays again for the jobs the last run already fetched; ingest drops the repeats, but every row is paid. More runs buy freshness and nothing else. How much freshness is worth is the owner's call; this slice puts the numbers in front of them.

## What exists

- Schedules per channel in `infrastructure/jobs/steps/collect/config.ts`: job board (slice 01's temporary every 3 hours), posts hourly every day with a 24-hour window, Indeed every 3 hours on weekdays. Greenhouse and Ashby have a daily schedule in the config, but they are not in `ACTIVE_CHANNELS`, so their workers remove it and never run.
- Per-channel daily dollar budgets ([dollar budgets only](../../superpowers/specs/2026-12-04-dollar-budgets-only-design.md)).
- `search_segment_runs` (rows, cost, timing), `raw_item_sightings` (which run saw which job), `raw_items.firstSeenAt`. Data retention deletes sightings and runs older than 30 days, so the report can look back 30 days at most. The hourly one-hour runs of 2026-11-16 to 12-04 survive only in slice 01's export.

## In scope

- **A read-only report** _(my proposal)_, like `db:actor-compare`: per channel and per search group, over a chosen span:
  - new jobs per Morocco hour, and per weekday vs weekend;
  - for each candidate schedule (for example hourly, every 3 hours, twice a day, once a day): average and worst delay from first appearance to collection, rows paid a day, repeat rows a run, and cost a day;
  - the qualified and review matches in each delay band, so freshness is weighed by jobs that matter, not raw volume.
- **The decision:** the owner picks each channel's schedule from the report _(user)_; the config changes in the same slice.

## Out of scope

- Per-profile or per-user schedules.
- Making the schedule editable from the UI. Possible later; this slice changes the config.

## Open questions

- How to estimate when a job was posted, not when we first saw it: the actor's posted time, where the item has one, is better than `firstSeenAt` under the old hourly ticks.
- Is a late job worth less? Response rates by how soon the owner applied aren't recorded, so the first cut may weigh delay without it.
- Weekends: job board and Indeed don't run on Saturday and Sunday. Does the data justify one weekend run?
