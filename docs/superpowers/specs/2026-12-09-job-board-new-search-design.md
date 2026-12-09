# Phase 8 slice 01: Job board on the new search

Date: 2026-12-09
Slice: [phase 8 / 01](../../roadmap/phase-8-run-control/01-job-board-new-search.md)
Status: Draft, awaiting the owner's approval

## Intent

LinkedIn replaced its job search in November 2026, and harvestapi (`harvestapi/linkedin-job-search`, the `LINKEDIN_JOB_BOARD` actor) moved to it. The new search accepts only `24h`, `week` and `month` windows, has no `associate` or `mid-senior` level, and has no sort. Since 2026-12-04 13:01 UTC, every run we start asks for `postedLimit: '1h'` and those levels. The actor stops in about two seconds with SUCCEEDED and an empty dataset, and the engine saves each run as `succeeded` with 0 rows. The job board has collected nothing for five days, and nothing raised an alarm.

This slice gets the job board collecting again on what the new search accepts, and makes sure a run an actor rejects can never again pass as an empty success, on any Apify channel. Every later Phase 8 slice assumes 24-hour runs work.

## Goals

- The job board collects again: harvestapi input the new search accepts, on a 24-hour window.
- A rejected input is caught: before the tick when the actor's published input form says so, and after the tick when every run came back empty.
- Schedule for the LinkedIn job board and Indeed: three weekday ticks, 10:00, 14:00 and 18:00 Morocco time _(owner)_.
- The job board's daily budget fits those three ticks: $9 _(owner)_.
- The hourly data from 2026-11-16 to 2026-12-04 is exported before the data-retention sweep's first run deletes it.

## Non-goals

- Searches over the 1,000-row cap (slice 02). The existing keyword halving keeps running unchanged, and a capped run is still recorded as `capped`.
- Choosing the lasting cadence (slice 03). These three ticks are the cadence until then.
- Weekend coverage. The job board never asks for more than 24 hours _(owner)_, so a job posted between Friday 18:00 and Sunday 10:00 and gone from the past-24-hours list by Monday 10:00 is missed. The hourly schedule had the same gap.
- Fixing the trial actors (`LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY`).

## Anti-goals

- **A rejected run passes as a success again.** That is how this outage stayed silent for five days.
- **A quiet search is called a failure.** The Morocco hybrid and onsite searches often return 0 rows on a real day. Failing them would bury real alarms in noise.
- **The budget runs out at 10:00 every day**, leaving the 14:00 and 18:00 ticks to be skipped while it still looks like they run.

## What the owner decided _(2026-12-09)_

- **Input:** `postedLimit: '24h'`, no `experienceLevel`, no `sortBy` (from the [phase brief](../../roadmap/phase-8-run-control/README.md): drop seniority, use the 24-hour window).
- **Cadence:** LinkedIn job board and Indeed both at 10:00, 14:00 and 18:00 Morocco time, weekdays. Every 3 hours from 09:00 to 21:00 was considered: five ticks at about $3 each come to $13–17 a day, and the owner turned that down as too much.
- **Budget:** `COLLECTION_DAILY_BUDGET_USD` is $9 a day (about $3 a tick).
- **Window:** the job board never asks for more than the past 24 hours, including after a weekend or an outage. Widening to `week` after a gap was offered and turned down.
- **Who finds out:** a failed tick is recorded as `failed` runs and an error in the engine log, and nothing more in this slice. No email and no admin panel. Slice 05's run page shows failed ticks _(owner picked A of: log only, an email to the owner, an admin panel)_.
- **Catching rejected input:** check each channel's input against the actor's published input form **once per tick** (the owner asked for daily or once per tick, whichever made more sense; once per tick catches a change by the next tick), **and** fail a tick in which every run returned 0 rows. Approaches below.

## Approaches to catching a rejected run

1. **Any zero-row run with a status message fails, in `ApifyActorProvider.run`.** One rule for every channel. Rejected: we have never seen what status message harvestapi sets on a normal empty run. If it always sets one, every quiet search fails, and a failed run doesn't advance its search's cursor.
2. **Check the input against the actor's published form before the tick (`actor(id).validateInput`, `POST /v2/actors/{actorId}/validate-input`, free, in `apify-client` 2.25.0)**, plus **fail a tick whose every run came back empty.** _Picked._ The form check alone would **not** have caught 12-04. Apify already checks an input against the form when it starts a run, and these runs started, so harvestapi's form still accepted `1h`; the rejection came from the actor's own code. The all-empty rule is what catches that kind. The form check catches an actor that does update its form, at no cost and before any spend.
3. **Match known error phrases in the run log** ("is not supported"). Rejected: it depends on log wording each actor can change silently, the same blind spot as this outage.

## Design

### 1. harvestapi input

In `collectors/providers/mappers/linkedin-job-board.mapper.ts`:

- `HarvestJobSearchInput` loses `experienceLevel` and `sortBy`, and `postedLimit` becomes `'24h'`. `toHarvestJobSearchInput` stops mapping `f_E` codes.
- `mergedExperienceLevel` and its use in `LinkedinJobBoardCollector.input` go. `harvestGroupKey` already leaves the level out, so search groups don't change.
- `linkedinGroupKey` (with the level) stays only if the trial collectors still use it; otherwise it goes too. The builder checks.
- Builders keep storing `f_E` in their params. Nothing in the query recipe changes, and no `db:regenerate` is needed.
- The collector's comments that say "the last hour" and "dataset order is newest first" are corrected: the new search has no sort, so `rank` is only dataset order.

### 2. Schedule, window and budget

In `infrastructure/jobs/steps/collect/config.ts`:

- `linkedinJobBoard`: `schedule: { pattern: '0 10,14,18 * * 1-5', timezone: 'Africa/Casablanca' }`, `window: { initialHours: 24, overlapMinutes: 0, maximumHours: 24 }`, `resumeHours: 24`. The input always asks for `24h` whatever the window, so the window only drives cursors and what a run is recorded as having searched.
- `indeed`: the same pattern. Its window (24 hours, widening to 72 after a gap) and its budget (`COLLECTION_DAILY_BUDGET_USD_INDEED`, $1) stay as they are. Three ticks instead of five only lower its spend.
- The trial channels keep today's hourly one-hour config, in its own constant, so nothing about them changes _(my call: they stay off and broken, and moving them to the new cadence would suggest they work)_.
- `COLLECTION_DAILY_BUDGET_USD`'s default in `config/environment.validation.ts` goes from 3 to 9, so a self-hosted copy gets the same three ticks. The owner checks that the hosted engine's `.env` doesn't pin it at 3 (Claude has no access to it).
- The tick-length warning in `collection.service.ts` ("each search asks only for the last hour") is reworded. A 24-hour search doesn't miss jobs when a tick runs long, so the builder decides whether the warning still earns its place.

**Cost, estimated, not measured.** On the busy days 11-23 to 11-25, today's searches found about 1,100–1,900 jobs a day for Europe remote, 700–1,100 for Asia remote, 100–300 for each of three other remote regions, and under 80 for the rest. At $0.001 a row that is about $3–4 a tick. The existing keyword halving re-runs a full search in halves, which fetches more of the jobs past the cap and costs more on the first day. If $9 runs out before 18:00, the 18:00 tick skips its remaining searches. Their jobs aren't lost on a weekday: the next morning's 24-hour run reaches back past 18:00. The rollout checks the first day's spend.

### 3. Form check before each tick

- `ApifyActorProvider` gets `validateInput(actor, input)`, which wraps `client.actor(actor).validateInput(input)`. It returns `{ valid: true }` or `{ valid: false, reason }`, where `reason` is Apify's error text (the endpoint answers 400 with what failed).
- In `CollectionService.collect`, after planning and before the segment loop, the channel's collector builds the first segment's input, and the provider checks it once. Every segment's input has the same shape; only keywords and places differ.
- **Invalid:** no segment runs. Each planned segment is recorded as a `failed` run with cost 0 and the error `Input rejected by <actor>'s input form: <reason>`, the way a `SearchNotStartedError` is recorded today. The tick throws so the worker logs it as failed, like an all-failed tick today.
- **The check itself fails** (network, 5xx, rate limit): log a warning and run the tick anyway. A check that can't run must not stop collection.
- Every Apify channel gets it: job board, posts and Indeed (and Greenhouse and Ashby, which aren't active). A collector exposes its input builder for this. The builder decides the shape (for example a `firstInput(segment)` beside `collect`).

### 4. Every run empty: the tick fails

- After the segment loop, in `CollectionService.collect`: if at least one run was stored and **every run that ran** (stored or failed) fetched 0 rows, the stored runs are updated to `failed` with the error `Every run of this tick returned 0 rows; the actor may have rejected the input. Status: <statusMessage of the first run>`. The tick then throws, like an all-failed tick today.
- Their batches are already enqueued with 0 rows; they stay as they are (an empty batch ingests nothing). Their cursors already moved. With a 24-hour window that never widens, the next tick searches the same day again, so nothing is lost by leaving them.
- Skipped segments (budget, pause, shutdown) are not runs and don't count either way.
- **Channels:** the LinkedIn job board and Indeed, whose input always asks for at least 24 hours, so a failed tick's moved cursors lose nothing. **Not LinkedIn posts** _(my call)_: each posts run asks only from its cursor (about the last hour), so a quiet night would trip the rule almost every hour, and a real rejection would lose its hour unless cursors were rolled back. Posts still get the form check (section 3) and the stored status message. A per-channel flag in `channelJobsConfig` says which channels the rule covers. Greenhouse and Ashby are inactive and stay off.
- A tick failed by this rule or by the form check doesn't update or prune the remembered search splits (`rememberSplits`, `pruneSplits`): it measured nothing.
- A tick of one tiny search that is genuinely quiet fails too. That's accepted: it costs nothing, and the next tick runs it again.
- `ApifyRunResult` gains `statusMessage: string | null` (`run.statusMessage`), and `SegmentResult` carries it through. Every stored run with 0 rows writes it to the segment run's `error` column, so the cause shows up even on a single empty run. The builder confirms that a non-null `error` on a `succeeded` run doesn't trip any report or query that reads `error` as meaning failure. If it does, use a new `statusMessage` column instead.

### 5. Export the hourly data

- A read-only one-off script, `db:hourly-export`, writes the `LINKEDIN_JOB_BOARD` segment runs, their batches, the sightings from those batches, and for each sighted job its first-seen time, its posted time (`postedAt` on the normalized job, else the raw payload's) and its best match outcome across profiles (qualified, review or neither), from 2026-11-16 to 2026-12-04, as JSON files under `tmp/hourly-export/` (git-ignored). Remote needs `XJOBS_ALLOW_REMOTE_DB=1`, like the other `db:*` commands.
- **When:** before the data-retention sweep's first run (platform 06: run by hand once, then `RETENTION.enabled: true`). Retention is off today, and dev still holds runs back to 2026-11-09. The rollout runs the export right after merge.
- Slice 03 reads these files to measure hourly against fewer ticks, weighing freshness by the jobs that qualified or went to review _(my call: the [slice 03 brief](../../roadmap/phase-8-run-control/03-cadence-from-data.md) asks for posted time and match outcomes, and both are gone once retention runs)_.

### 6. Docs

- `CLAUDE.md`: the `worker-<channel>` line (`indeed`: 10:00, 14:00 and 18:00; `linkedin-job-board`: same ticks, 24-hour window, `COLLECTION_DAILY_BUDGET_USD` $9), and a line for `db:hourly-export`.
- `apps/xjobs/src/modules/collectors/README.md`: harvestapi's input, the form check and the all-empty rule.
- The slice 01 brief's status, and the phase README's slice table.
- The trial channels are marked broken on the new search in their README section and config comment.

## Tests

- Mapper: the input has `postedLimit: '24h'` and no `experienceLevel` or `sortBy`, whatever `f_E` the members have; group keys are unchanged.
- Form check: an invalid answer records every planned segment as failed at cost 0 with Apify's reason, and the tick throws; a check that throws still runs the tick.
- All-empty rule: every stored run at 0 rows becomes `failed`, and the tick throws; one run with rows and others at 0 leaves all `succeeded`; skipped segments don't count; a tick of only failed runs behaves as today.
- Status message: an empty run stores the actor's message.
- Config: both channels' patterns, the job board's window and `resumeHours`, the trial channels unchanged, the budget default 9.

## Rollout (dev, hosted engine)

1. Merge. The engine deploys.
2. Run `db:hourly-export` against dev and keep `tmp/hourly-export/` locally.
3. Owner: check the hosted `.env` doesn't pin `COLLECTION_DAILY_BUDGET_USD` to 3.
4. After the first 10:00 tick: runs `succeeded` with rows, no form-check failure, and the Europe remote search's row count and whether it hit the cap.
5. The open questions below, from the first ticks.
6. End of the first full day: spend against $9, whether all three ticks ran, and new jobs found.

## Open questions, settled by the first ticks

- **Does harvestapi still return LinkedIn's total (`_meta.pagination`)?** `searchTotals` shows it. Slice 02 needs it.
- **Does the new search honour `workplaceType: remote`?** The share of remote jobs in a remote search's first run shows it (it was about 97% with ` AND remote` in the keyword).
- **Signed in or signed out:** the owner's 2026-12-09 test that the new search ignores `f_TPR` under 24 hours didn't record which; nor was `r3600` tried. It doesn't change this slice, so it stays recorded as unchecked.
- **What status message harvestapi sets on a normal empty run**, now stored, tells whether a per-run rule could ever replace the all-empty one.

## Left to the builder

- Where the form check lives in a collector's interface, and how a collector exposes its first input.
- Whether the tick-length warning stays.
- Whether `linkedinGroupKey` goes.
- Whether the status message goes in `error` or a new column (section 4).
- The export's file layout.
