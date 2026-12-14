# Batch gzip and run recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store collection batch files gzipped (format version 2) so paid runs fit far under the 50 MB storage limit, and add `db:recover-run` to re-fetch a failed LinkedIn job-board run's rows from Apify and ingest them.

**Architecture:** `serializeBatchFile` gzips and `parseBatchFile` accepts gzip (v2) or plain JSON (v1). `CollectionService.saveBatch` refuses a file over `ingestConfig.maxBatchFileBytes` with a clear error before uploading. The recovery path reads a failed run, fetches its Apify dataset, builds the result through the collector's own code, and stores a pending batch for that run without moving cursors. The ingest sweeper picks the batch up.

**Tech Stack:** NestJS engine (`apps/xjobs`), `node:zlib`, Prisma ORM repositories, Vitest, apify-client, Supabase Storage.

**Spec:** `docs/superpowers/specs/2026-12-14-batch-gzip-design.md`

## Global Constraints

- Cloud upload limit: 50 MB. Threshold before upload: `maxBatchFileBytes: 45_000_000` in `ingestConfig`.
- Format version 2 is gzipped JSON. Version 1 (plain JSON) must still parse: files written before the deploy are still pending or re-read.
- Recovery: the run stays `failed` with its error, and cursors never move. It handles `LINKEDIN_JOB_BOARD` only (the one channel that has hit the limit; other channels refuse with a message).
- Scripts refuse a remote database without `XJOBS_ALLOW_REMOTE_DB=1` (`captureRemoteOptIn` + `assertLocalDatabase`, as in `src/scripts/archive-actor-jobs.ts`).
- Measured: gzip ratio on `modules/ingest/utils/fixtures/linkedin-job-harvest.json` is 4.0× (139,635 → 34,655 bytes). Put this in the PR body.
- Paths below are relative to `apps/xjobs/src/` unless they start with the repo root.

## Review Focus

1. A v1 plain-JSON batch still pending at deploy time is ingested unchanged (Task 1 test).
2. A truncated or corrupt gzip file throws `BatchFileError`, not a raw zlib error, so ingest marks the batch failed instead of crashing (Task 1 test).
3. Running recovery twice on the same run: the second run refuses because the run already has a batch, and nothing is uploaded (Task 4 test).
4. A recovery whose upload succeeded but whose database insert failed can be rerun: the leftover object at the key is replaced, not rejected as "already exists" (Task 4 test).
5. A run whose Apify run or dataset is gone, or whose queries were all deleted since, refuses before writing anything (Task 4 tests).

---

### Task 1: Batch file format version 2 (gzip)

**Files:**

- Modify: `modules/ingest/utils/batch-file.ts`
- Modify: `modules/ingest/types/batch.types.ts` (`formatVersion: 1 | 2`)
- Modify: `modules/segments/repositories/segments.repository.ts` (`NewCollectionBatch.formatVersion: 1 | 2`)
- Test: `modules/ingest/utils/batch-file.spec.ts`

**Interfaces:**

- Produces: `serializeBatchFile(file: BatchFile): Buffer` returns gzip of the JSON, and the caller sets `file.formatVersion = 2`. `parseBatchFile(data: Buffer): BatchFile` accepts v1 plain and v2 gzip. `batchStorageKey(channel, observedAt, segmentRunId)` now ends `.json.gz`. `BATCH_FILE_CONTENT_TYPE = 'application/gzip'`.

- [ ] **Step 1: Write the failing tests** in `batch-file.spec.ts`:
  - `round-trips a version 2 file through gzip`: `serializeBatchFile({...file, formatVersion: 2})` starts with bytes `0x1f 0x8b`, and `parseBatchFile` of it deep-equals the input.
  - `still reads a version 1 plain JSON file`: `parseBatchFile(Buffer.from(JSON.stringify(v1File)))` deep-equals `v1File`.
  - `rejects a truncated gzip file as a BatchFileError`: `parseBatchFile(gz.subarray(0, gz.length - 10))` throws `BatchFileError` with message `batch file is not valid gzip`.
  - `rejects version 2 stored as plain JSON`: a plain JSON body with `formatVersion: 2` throws `BatchFileError` (`batch file version 2 must be gzipped`).
  - `rejects version 1 stored gzipped` (same rule, the other way round: `batch file version 1 must be plain JSON`).
  - `gzips harvest items at least 3.5 times`: built from `fixtures/linkedin-job-harvest.json` as one query's items, `raw.length / serializeBatchFile(file).length >= 3.5`.
  - `names version 2 keys .json.gz`: `batchStorageKey(Channel.LINKEDIN_JOB_BOARD, new Date('2026-12-14T10:17:00Z'), 'r1')` equals `LINKEDIN_JOB_BOARD/2026-12-14/r1.json.gz`.
- [ ] **Step 2: Run the tests** with `npx vitest run apps/xjobs/src/modules/ingest/utils/batch-file.spec.ts` (from the repo root). Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Use `gzipSync` and `gunzipSync` from `node:zlib`. Detect gzip by the leading `1f 8b`. Wrap a gunzip failure as `BatchFileError('batch file is not valid gzip')`. Check the version against the encoding after the JSON parses. Export `BATCH_FILE_CONTENT_TYPE` from `modules/ingest/index.ts` alongside `serializeBatchFile`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Also run `npx nx test xjobs`: specs that build v1 files directly must still pass.
- [ ] **Step 5: Commit** `feat(ingest): gzip batch files as format version 2`.

### Task 2: The collector stores v2 and refuses a file over the threshold

**Files:**

- Modify: `modules/ingest/config/index.ts` (add `maxBatchFileBytes: 45_000_000` with a comment: 50 MB cloud limit, Free plan ceiling)
- Modify: `modules/ingest/utils/batch-file.ts` (add `BatchFileTooLargeError`)
- Modify: `infrastructure/jobs/steps/collect/collection.service.ts` (`saveBatch` near line 951, `buildBatch` near line 1184)
- Test: the existing collection service spec next to it (find it with `ls infrastructure/jobs/steps/collect/*.spec.ts`)

**Interfaces:**

- Consumes: Task 1's `serializeBatchFile`, `BATCH_FILE_CONTENT_TYPE` and `batchStorageKey`.
- Produces: `class BatchFileTooLargeError extends Error { constructor(bytes: number, rows: number, limit: number) }`, message `batch file is <bytes> bytes for <rows> rows, over the <limit>-byte limit`. A new exported `storeBatchFile(storage: StorageService, key: string, file: BatchFile, rows: number): Promise<void>` in `modules/ingest/utils/store-batch-file.ts`. It serializes, throws `BatchFileTooLargeError` over `ingestConfig.maxBatchFileBytes`, then `put`s with `BATCH_FILE_CONTENT_TYPE`. Task 4 reuses it.

- [ ] **Step 1: Write the failing tests** in the collection service spec:
  - `stores the batch as format version 2`: after a successful job-board run, the memory storage object at the batch's key gunzips to a file with `formatVersion: 2`, and the recorded batch has `formatVersion: 2`.
  - `fails a run whose file is over the limit with its size and its Apify run id`: with `ingestConfig.maxBatchFileBytes` stubbed very low (`vi.spyOn` or a config override, whichever the spec already uses for config), the run is recorded `failed`, `error` contains `over the` and the row count, `apifyRunId` equals the collector's run id, nothing is stored, and cursors do not move.
- [ ] **Step 2: Run the tests** with `npx nx test xjobs -- collection.service`. Expected: FAIL.
- [ ] **Step 3: Implement.** `buildBatch` sets `formatVersion: 2`, and `saveBatch` calls `storeBatchFile` and records `formatVersion: 2`. Check that the existing failure path keeps `apifyRunId` for a storage error (dev's failed run on 2026-12-14 had it); if it does not for `BatchFileTooLargeError`, set it there.
- [ ] **Step 4: Run** `npx nx test xjobs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(collect): store batches gzipped and refuse files over the storage limit`.

### Task 3: Job-board result built from a run's items

**Files:**

- Modify: `modules/collectors/providers/linkedin-job-board.collector.ts`
- Test: `modules/collectors/providers/linkedin-job-board.collector.spec.ts` (create it if absent; `segment-collect.spec.ts` may already cover `collect`, so leave that unchanged)

**Interfaces:**

- Produces: `LinkedinJobBoardCollector.resultFrom(segment: SegmentSearch, run: { items: unknown[]; costUsd: number | null; runId: string; statusMessage: string | null }): SegmentResult`. It is everything `collect` does after `actor.run` returns, and `collect` calls it. It is public so that recovery builds the same result. Match `costUsd` and `statusMessage` to the types `ApifyRunResult` already uses.

- [ ] **Step 1: Write the failing test** `resultFrom gives every member every item, ranked by dataset order`: a two-member segment and three items give `itemsByQuery` with both ids mapped to ranks 1–3, `fetched: 3`, `truncatedQueryIds: []`, and `source: { actor: 'harvestapi/linkedin-job-search', apifyRunId: 'run1' }`.
- [ ] **Step 2: Run it.** Expected: FAIL (`resultFrom` not defined).
- [ ] **Step 3: Implement** by moving the body; behaviour does not change.
- [ ] **Step 4: Run** `npx nx test xjobs -- collectors`. Expected: PASS, including the existing collect specs.
- [ ] **Step 5: Commit** `refactor(collectors): build the job-board result from a run's items`.

### Task 4: Recovery (repository, service, command)

**Files:**

- Modify: `modules/segments/repositories/segments.repository.ts` (two abstract methods + Prisma implementations)
- Test: `modules/segments/repositories/segments.postgres.spec.ts` (see the processor_test DB recipe used by the other `*.postgres.spec.ts`)
- Create: `infrastructure/jobs/steps/collect/recover-run.ts`
- Test: `infrastructure/jobs/steps/collect/recover-run.spec.ts`
- Create: `scripts/recover-run.ts`
- Modify: `apps/xjobs/package.json` (`"db:recover-run": "tsx --conditions=@xjobs/source --tsconfig tsconfig.app.json src/scripts/recover-run.ts"`)
- Modify: repo-root `CLAUDE.md` (command list), `docs/roadmap/phase-8-run-control/01a-batches-over-storage-limit.md` (status Built, and the "617 rows" corrected to about 1,850)

**Interfaces:**

- Consumes: Task 2's `storeBatchFile`, Task 1's `batchStorageKey`, Task 3's `resultFrom`, `ApifyActorProvider.findRun(runId)` and `.items(datasetId)`.
- Produces:
  - `SearchSegmentsRepository.findRunForRecovery(runId: string): Promise<RecoverableRun | null>`, where `RecoverableRun = { run: SearchSegmentRunRow; hasBatch: boolean; queries: { id: string; keyword: string; params: Record<string, unknown> }[] }`. `queries` holds the run's `queryIds` that still exist in `query_search_builder`.
  - `SearchSegmentsRepository.recordRecoveredBatch(run: { id: string; channel: Channel }, batch: NewCollectionBatch): Promise<void>` inserts one `pending` batch. It touches neither the run nor the cursors.
  - `recoverRun(deps: RecoverDeps, runId: string, options: { dryRun: boolean }): Promise<RecoverReport>`, with `RecoverDeps = { segments: SearchSegmentsRepository; storage: StorageService; apify: Pick<ApifyActorProvider, 'findRun' | 'items'>; collector: Pick<LinkedinJobBoardCollector, 'resultFrom'> }` and `RecoverReport = { runId: string; apifyRunId: string; rows: number; bytes: number; storageKey: string; written: boolean }`.
  - `class RecoverRefusal extends Error`, with the messages listed below.

- [ ] **Step 1: Write the failing repository tests** (postgres spec):
  - `findRunForRecovery returns the run, whether it has a batch, and its surviving queries`: a failed run with two query ids, one of them deleted, gives `hasBatch: false` and one query.
  - `recordRecoveredBatch inserts a pending batch and leaves the run and cursors alone`: afterwards the run is still `failed` with its error, the batch is `pending`, and every member's `coveredUntil` is unchanged.
  - `recordRecoveredBatch rejects a second batch for the same run` (the unique `segmentRunId`).
- [ ] **Step 2: Write the failing service tests** in `recover-run.spec.ts`, with fakes plus `MemoryStorageService` from `modules/storage/testing`:
  - `stores the dataset as the failed run's batch`: a failed job-board run with `apifyRunId: 'hIy'` and a dataset of 3 items gives a pending batch with `itemCount: 3` and `formatVersion: 2`, the storage key `batchStorageKey(channel, run.windowEnd, run.id)`, a file whose `segmentRunId` is the run id and whose `observedAt` is `run.windowEnd`, and `written: true`.
  - `dry run writes nothing`: the report has rows and bytes, `written: false`, no `put`, and no `recordRecoveredBatch` call.
  - Refusals, each throwing `RecoverRefusal` with nothing put or recorded:
    - unknown run: `run <id> not found`;
    - status not `failed`: `run <id> is <status>, not failed`;
    - `hasBatch`: `run <id> already has a batch`;
    - channel not `LINKEDIN_JOB_BOARD`: `recovery supports LINKEDIN_JOB_BOARD only, not <channel>`;
    - no `apifyRunId`: `run <id> has no Apify run id`;
    - `findRun` returns null or the dataset read throws: `Apify no longer has run <apifyRunId>`;
    - no surviving queries: `none of run <id>'s queries still exist`.
  - `replaces a leftover object from an earlier attempt`: with an object already stored at the key, recovery deletes it, then stores, then records.
  - `over the size limit refuses with BatchFileTooLargeError`.
- [ ] **Step 3: Run** `npx nx test xjobs -- recover-run segments`. Expected: FAIL.
- [ ] **Step 4: Implement** the repository methods, then `recoverRun`. The segment for `resultFrom` is `{ channel, segmentKey: run.segmentKey, since: run.windowStart, until: run.windowEnd, queries }`. Items come from `apify.items(found.defaultDatasetId)`, and `costUsd` from `found.usageTotalUsd ?? null`. Recovery puts no new cost on the run: the run already holds its cost.
- [ ] **Step 5: Write `scripts/recover-run.ts`.** Model it on `archive-actor-jobs.ts`, with storage built as in `retention.ts` (`createStorage`) and Apify built from `APIFY_TOKEN` only when not `--dry-run`. Dry run still needs Apify to count rows, so dry run also reads `APIFY_TOKEN`, since reading a dataset costs nothing; say so in the header comment.
  - Arguments: `--run <segmentRunId>` (required) and `--dry-run`, parsed by an exported `parseRecoverArgs(argv)`, with a small spec for its errors (missing `--run`, unknown argument).
  - Output: the report as one log line. It exits 1 on a `RecoverRefusal`.
  - Header usage line: `pnpm --filter @xjobs/xjobs db:recover-run -- --run <segmentRunId> [--dry-run]`. It notes that the batch is ingested by the ingest sweeper within `staleAfterMs` (about 10 minutes) on the hosted engine.
- [ ] **Step 6: Docs.** Add a `CLAUDE.md` command line after `db:archive-actor`: `` `pnpm --filter @xjobs/xjobs db:recover-run -- --run <segmentRunId> [--dry-run]`: fetch a failed LinkedIn job-board run's rows from Apify again (free; Apify keeps unnamed datasets about 7 days) and store them as that run's pending batch; the run stays failed and cursors do not move (remote needs `XJOBS_ALLOW_REMOTE_DB=1`). `` Mark the roadmap slice built.
- [ ] **Step 7: Run** `npx nx affected -t lint test build typecheck`. Expected: all pass.
- [ ] **Step 8: Commit** `feat(collect): db:recover-run re-fetches a failed run's rows from Apify`.

## Rollout (PR body)

1. After merge and deploy: new job-board batches on dev are `formatVersion = 2`, `.json.gz`, a few MiB each (check with `storage.objects` joined to `collection_batches`), and they ingest (`status = 'ingested'`).
2. Recover the 2026-12-14 Europe run before about 2026-12-21. Find its id with `SELECT id FROM search_segment_runs WHERE "apifyRunId" = 'hIyqUaVXjGyggB52B'`. The owner runs `XJOBS_ALLOW_REMOTE_DB=1 pnpm --filter @xjobs/xjobs db:recover-run -- --run <id> --dry-run`, then again without `--dry-run`. Then check that its batch reaches `ingested` with about 1,850 items.
