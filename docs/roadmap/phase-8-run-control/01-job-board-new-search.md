# 01: Job board on the new search

Status: Building (PR #231).

## Goal

The `LINKEDIN_JOB_BOARD` channel collects again on LinkedIn's new job search, and a run the actor rejects can never again pass as an empty success.

## What exists

- The actor input: `HarvestJobSearchInput` and `toHarvestJobSearchInput` in `collectors/providers/mappers/linkedin-job-board.mapper.ts`. It sends `postedLimit: '1h'`, `sortBy: 'date'` and `experienceLevel` mapped from LinkedIn's old codes (`3` → `associate`, `4` → `mid-senior`).
- Search groups: `harvestGroupKey` merges every experience level of a place and work type into one search (`mergedExperienceLevel`), and segment keys carry the level (for example `"experienceLevel":["associate"]` in older keys).
- The schedule: `linkedinJobBoard` in `infrastructure/jobs/steps/collect/config.ts` runs hourly, 09:00 to 21:00 Morocco time, weekdays, with a one-hour window (`initialHours: 1`, `maximumHours: 1`, `resumeHours: 1`).
- `LinkedinJobBoardCollector.collect` reads only the dataset items and the run's cost. It never reads the run's status message, so a run that stops on bad input returns `items: []` and the segment run is saved as `succeeded`.
- Indeed already runs on a 24-hour window every 3 hours (`indeed` in the same config file); it is the model for the temporary cadence.

## In scope

- **Input:** `postedLimit: '24h'`; no `experienceLevel`; no `sortBy` (the new search has no sorting, per the actor README). The search group key no longer depends on seniority, so profiles that differed only by level share one search _(user: drop seniority)_.
- **Fail loudly** _(my proposal)_: a run whose actor reports unsupported input, or that ends with a status message and no dataset rows, is saved as `failed` with that message as its error. This applies to every Apify channel, not only the job board, since any actor can change its input.
- **Temporary cadence** _(my proposal)_: every 3 hours on weekdays, 09:00 to 21:00 Morocco time, a 24-hour window, like Indeed. Slice 03 replaces it with a cadence chosen from data.
- **Cursors and gaps:** the window, overlap, `maximumHours` and `resumeHours` that go with a 24-hour window (Indeed's: `initialHours: 24`, `maximumHours: 72`, `resumeHours: 24`, but `postedLimit` has only `24h`, `week` and `month`).
- **Keep the hourly data** _(my proposal)_: a read-only export of the job-board runs, sightings and first-seen times from 2026-11-16 to 2026-12-04, kept out of git (under `tmp/`). It is the only data from hourly one-hour runs, and retention deletes it after 30 days (about 2027-01-03); slice 03 needs it to measure hourly and twice-a-day schedules.
- **Docs:** CLAUDE.md's `worker-linkedin-job-board` line and `modules/collectors/README.md`.

## Out of scope

- Searches that pass the 1,000-row cap (slice 02). Until then, a capped run is recorded as `capped`, as today.
- Choosing the lasting cadence (slice 03).

## Open questions

- **Does `sortBy` also fail now?** The actor log on 2026-12-09 named only `experienceLevel` and `postedLimit`; the README says the new search has no sorting. One cheap test run settles it.
- **Signed in vs signed out:** the owner saw the new search ignore any `f_TPR` under 24 hours (2026-12-09), but it isn't recorded which state that was, and `r3600` without a leading zero was not tried. It doesn't change this slice (the actor only offers `24h`), but it decides whether any actor could ever offer a shorter window.
- **The `remote` work type:** the old search ignored it since about 2026-11-18 ([non-remote leak](../../superpowers/specs/2026-11-20-non-remote-leak-design.md)). Does the new search honour `workplaceType`? A first run's remote share tells us.
- **The trial actors** (`LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY`): they build old-search URLs (`f_E`, `f_TPR`). Leave them off, fix them, or retire them.
- **Hourly cost of the temporary cadence:** each 3-hour run pays again for the whole day. Check the first day's spend against `COLLECTION_DAILY_BUDGET_USD` (default $3).
