# Batch files over the storage limit: gzip and recovery

Roadmap: [Phase 8 slice 01a](../../roadmap/phase-8-run-control/01a-batches-over-storage-limit.md). Size: a small change.

## Why

On 2026-12-14 at 10:17 UTC the Europe remote job-board run (Apify run `hIyqUaVXjGyggB52B`, $0.61) could not be stored: "The object exceeded the maximum allowed size". Apify had already charged for the rows, and they were lost. That is the "missing the right jobs" anti-goal, and it costs money. Paid rows must never be lost to the size of a file.

## Facts

- The cloud project's upload limit is 50 MB, the Free plan's ceiling, so it cannot be raised (owner, 2026-12-14). The `collection-batches` bucket has no limit of its own.
- Job-board batch files take about 16 KiB per row (harvestapi, last 30 days: daily averages 14.4–19.3 KiB). Posts take about 4 KiB, Indeed about 14 KiB.
- The same tick stored a 2,322-row file of 40.89 MiB (about 43 MB), so the limit is already close. The failed run fetched 617 rows ($0.618, $0.001 a row), but its file holds each row once per member search, and its segment has 6 members: 3,702 entries, about 58 MB. (An earlier revision of this spec said about 1,850 rows; the run's record shows 617.)
- One run has at most one batch (`CollectionBatch.segmentRunId` is unique), and a failed run keeps its `apifyRunId`, window and `queryIds`.

## Goals

- A run's rows fit in one stored file with large headroom over 50 MB, at any row cap slice 02 might set.
- A run that fails to store its file can have its rows fetched again from Apify and ingested.

## Non-goals

- The row cap and how searches are split (slice 02).
- Splitting a batch into part files, or one run into several batches.
- Compressing other buckets.

## Approaches

- **A. Gzip the batch file (chosen by the owner).** JSON compresses several-fold, so the same run becomes a file of a few MiB. No schema change, and the run/batch shape stays one to one.
- B. Split a batch into part files. Handles any size, but needs a migration, partial-write handling and a reader that joins the parts. It is more code for sizes A already covers.
- C. One run writes several batches. Breaks the rule that one run commits one batch with its cursor moves. It is the riskiest of the three.

## Design

1. **Writer.** `serializeBatchFile` gzips the JSON. New files get `formatVersion: 2`, both in the file and in the `collection_batches.formatVersion` column. Content type `application/gzip` (or JSON with gzip content encoding; builder's call). The storage key keeps its `.json` name unless the builder finds a reason to change it.
2. **Reader.** `parseBatchFile` checks for the gzip magic bytes (`1f 8b`). It gunzips when they are there and reads plain JSON otherwise, so every existing version 1 file still ingests. Accepted versions: 1 and 2.
3. **Headroom check before upload.** If the compressed file is still over a threshold below the limit (say 45 MB, as config), the run fails with a clear error that names the row count and the size, never the bare storage error. The run keeps its Apify run id, so the recovery command below applies.
4. **Recovery command.** `pnpm --filter @xjobs/xjobs db:recover-run -- --run <segmentRunId> [--dry-run]`, maintainer-only (remote needs `XJOBS_ALLOW_REMOTE_DB=1`). It reads the failed run's channel, `apifyRunId`, window and query ids, and fetches the run's dataset from Apify, which costs nothing because the run already happened. It attributes the items to queries the same way the collector does (reusing the collector's code path, not a copy). It stores a batch for that run and enqueues it for ingest. The run stays `failed` with its error. Cursors do not move: the next tick searches the window again, and ingest drops repeats. It refuses a run that already has a batch, a run with no Apify run id, and a dataset Apify no longer has (unnamed datasets are kept for about 7 days). `--dry-run` prints the run, the item count and the file size without writing.
5. **Docs.** Add the command to `CLAUDE.md`'s command list, and mark the roadmap slice.

## Checks before building

- Gzip a real job-board batch file (a local one, or a fixture built from real harvestapi items) and record the ratio in the PR. The design expects at least 4×. If it is much lower, come back before going further.

## Rollout

- After merge and deploy: the next job-board files on dev are version 2 and a few MiB each. Batches stored before the deploy still ingest.
- Recover the 2026-12-14 run (owner said yes, 2026-12-14): once deployed, run `db:recover-run --dry-run` and then for real on that run (Apify `hIyqUaVXjGyggB52B`), before about 2026-12-21 while Apify still keeps the dataset. Then check that its batch ingested.

## Left to the builder

- The exact threshold, the content type and the file naming.
- Where the recovery command lives and how it reuses the collector's attribution.
- Tests: a round trip of versions 1 and 2, a corrupt gzip file, the over-threshold error, and the command's refusals.
