# 01a: Batches over the storage limit

Status: built (this PR). Spec: [batch gzip design](../../superpowers/specs/2026-12-14-batch-gzip-design.md). Batch files are gzipped (format version 2, about 4× smaller), a file over 45 MB fails its run with its size, and `db:recover-run` stores a failed job-board run's rows from Apify. Rollout: recover the 2026-12-14 Europe run before about 2026-12-21.

## Problem

A collection run that returns many rows cannot be saved, and its rows are lost after Apify has charged for them.

On 2026-12-14 the 10:00 UTC job-board tick was the first clean 24-hour window after the Apify outage. The Europe remote run (geoId 100506914) fetched 617 rows ($0.618: $0.001 a row plus the start) and failed with:

> Storage upload to collection-batches/LINKEDIN_JOB_BOARD/2026-12-14/….json failed: The object exceeded the maximum allowed size

Each run is written to Supabase Storage as one batch file, so the file grows with the rows. The job-board batch file holds every row once per member search, and this segment had 6 members: 617 rows made 3,702 entries, about 58 MB. Europe remote fetched up to 1,868 rows a day in November, and slice 02 may raise the row cap, so this will happen again. It is the "missing the right jobs" anti-goal, at a cost.

## What exists

- `CollectionService` writes one batch file per run (`apps/xjobs/src/infrastructure/jobs/steps/collect/collection.service.ts`, `storage.put`) to the `collection-batches` bucket. Ingest reads it back (`modules/ingest/services/batch-file-reader.service.ts`).
- Size limits: `supabase/config.toml` sets `file_size_limit` 50 MiB locally. The cloud project's limit (global and per bucket) is set in the dashboard and is not recorded in the repo.

## Approach (to confirm in the brainstorm)

- **Split a batch into several files** when it is over a size threshold, and ingest reads all of a batch's parts. Rows are never lost to the file size, whatever the cap is _(my proposal)_.
- **Raise the storage file size limit** on the cloud project as well, as a margin, within what the plan allows _(owner to check)_.
- A failed upload keeps the rows somewhere they can be recovered, or at least records the Apify run id so the dataset can be fetched again _(my proposal)_.

## Out of scope

- The row cap itself and how searches are split ([02](02-searches-over-row-cap.md)).

## Open questions

- The cloud project's current limit, and what the plan allows.
- Rows per MiB on the new search: how many rows fit under the limit.
- Whether the 617 lost rows can be recovered from the Apify dataset (it is kept for a limited time).
