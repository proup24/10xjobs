# Phase 8: Run control

Date: 2026-12-09
Status: brief (brainstormed 2026-12-09)

## Intent

In November 2026 LinkedIn replaced its job search, and harvestapi (the `LINKEDIN_JOB_BOARD` actor) moved to the new one. The new search has no window shorter than 24 hours, no `associate` or `mid-senior` level, and no sorting. Since then the actor stops every run that asks for them, in about two seconds, with an empty dataset and a SUCCEEDED status. The engine counted each as a success with 0 rows, so the job board collected nothing from 2026-12-04 13:01 UTC to at least 2026-12-09, and nothing raised an alarm.

This phase gets the job board collecting again on LinkedIn's new terms without missing jobs, picks how often each channel runs from our own data rather than a guess, and adds a manual run: press Run, watch it like an Apify run, and get fresh matches right away _(user)_.

The manual run is for self-hosted users like the owner, who want recent jobs and matches now instead of waiting for the next tick _(user)_. On the hosted app it is an admin tool behind `ADMIN_USERS` for now _(user)_. Scheduled runs stay as an option _(user)_.

The project's anti-goals apply in full. Missing the right jobs is the main risk here: a 24-hour run that silently stops at the row cap loses random jobs, because the new search has no sort order.

## How this folder works

Same as the earlier phases: each slice is a short brief covering the goal, what exists, what's in and out of scope, and the open questions. When a slice's turn comes, it gets its own brainstorm and spec in `docs/superpowers/specs/`, then a plan and PRs. Slices are finalized, planned and built separately, in order _(user)_.

## Slices

| #   | Slice                                                               | Status             |
| --- | ------------------------------------------------------------------- | ------------------ |
| 01  | [Job board on the new search](01-job-board-new-search.md)           | Building (PR #231) |
| 01a | [Batches over the storage limit](01a-batches-over-storage-limit.md) | Brief              |
| 02  | [Searches over the row cap](02-searches-over-row-cap.md)            | Brief              |
| 03  | [Cadence from data](03-cadence-from-data.md)                        | Brief              |
| 04  | [Manual run in the engine](04-manual-run-engine.md)                 | Brief              |
| 05  | [Manual run page](05-manual-run-page.md)                            | Brief              |
| 06  | [Through to matches](06-through-to-matches.md)                      | Brief              |

**Slice 01 comes first** _(user)_: collection has been down since 2026-12-04, and every later slice assumes 24-hour runs work.

## Decided

- **Order: fix first, then the row cap, then cadence, then the manual run** _(user picked option A, 2026-12-09)_. Manual run first was rejected because every manual run would hit the row cap and lose jobs until slice 02. One merged cadence slice was rejected because the cost numbers would be wrong before the cap is fixed.
- **Drop the seniority filter** _(user)_. LinkedIn has ignored it since about 2026-11-18 (confirmed logged out 2026-11-26), its `associate` and `mid-senior` levels are gone, and the matcher already judges seniority.
- **Use the 24-hour window** _(user)_. The owner checked on 2026-12-09 that the new search (`/jobs/search-results/`) ignores any `f_TPR` under 24 hours: older jobs still show. The signed-in vs signed-out check and a test of `r3600` without a leading zero were not done; slice 01 records them as unchecked.
- **Run frequency is decided from data, per channel** _(user)_. Slice 03.
- **Manual run channels: LinkedIn job board, LinkedIn posts and Indeed** _(user, 2026-12-09)_, with a picker. Greenhouse and Ashby are left out: they are not in `ACTIVE_CHANNELS` and have never run on the hosted engine, and both run a paid Apify actor (`apify/google-search-scraper`).
- **A manual run collects only for the user who presses Run** _(user, 2026-12-09)_: their own published profiles' searches, so they pay only for their own searches. On a self-hosted copy that is everything; on the hosted app one admin's press never acts for other users.
- **Admin only for now** _(user)_, behind `ADMIN_USERS`, in the existing admin pages (`/admin/*` in the web app, `/api/admin/*` in the engine).
- **Its own phase, Phase 8** _(user)_, not the Platform track.

## Proposals to confirm in each slice's brainstorm

- A manual run runs the same searches (of the presser's profiles) and window as the schedule would, so a manual and a scheduled run are interchangeable and ingest drops the repeats _(my proposal)_.
- A manual run counts against the same daily budget as scheduled runs, and the page says so before starting when the budget is spent _(my proposal)_.
- A manual run does not move the schedule _(my proposal)_.

## Data behind the phase (dev, 2026-12-09)

- **Job-board runs since 2026-12-07:** Apify refused 66 runs (the $5 Free plan was used up), then 666 (the actor needed full permissions, approved about 2026-12-08 20:00 UTC). After that, 178 runs "succeeded" with 0 rows. Two were aborted at the time limit on 2026-12-09 (`XR1aBVEZJ7dtEOKKp`, `hvKKJ0earZYWGsjja`). The actor log: `"experienceLevel" "associate", "mid-senior" are not supported … "postedLimit" "1h" is not supported … Supported values: 24h, week, month.`
- **The posts channel worked on the same Apify account:** 1,371 posts and $2.82 on 2026-12-09.
- **New job-board jobs a day** (hourly one-hour runs, 2026-11-23 to 2026-12-04): 3,202, 2,069 and 2,818 on 11-23 to 11-25 with 9 to 42 search groups; 131 to 1,031 a day from 11-30 to 12-04 with 6 groups. Many days were cut short by credit outages and pauses.
- **Rows per search group a day:** the Europe remote group (geoId 100506914) fetched 1,868, 1,784 and 1,106 rows on 11-23, 11-24 and 11-25; Asia remote (103644278) 1,146 on 11-25. A single 24-hour run is capped at 1,000 rows (`maxRowsPerSearch`).
- **When new jobs first appear, Morocco time** (11-23 to 12-04): 09h 554, 10h 1,347, 11h 696, 12h 1,109, 13h 659, 14h 504, 15h 865, 16h 1,058, 17h 1,227, 18h 772, 19h 1,027, 20h 203, 21h 47. The schedule only ran 09:00 to 21:00, so this is when we saw them, not when they were posted.
- **Indeed, the channel that already runs on a 24-hour window** every 3 hours: the one measurable day had the 21:00 run return the same 64 rows as 18:00, none new.
