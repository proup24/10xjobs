# Ingest writes only what changed (data optimization slice 01)

Date: 2026-12-24. Roadmap: [docs/roadmap/data-optimization/01-ingest-writes-only-changes.md](../../roadmap/data-optimization/01-ingest-writes-only-changes.md). Depends on slice 28 (match requests, [spec](2026-12-24-match-requests-design.md)).

## Why

Every write of a value Postgres already holds costs write-ahead log, dead rows, vacuum work and, for large values, a second stored copy. These costs grow with sightings, and sightings grow with users and channels. The owner wants the database to stay small and cheap as it grows. This is not an emergency like slice 28's sweep: it is the half of the rewrite problem slice 28 leaves.

## What was found (10xjobs-dev, stats since 2026-11-03)

- **About 96% of sightings change nothing but seen times.** `raw_items` took about 286k updates (sightings), but only about 12k new `raw_item_versions` were stored.
- Yet `remerge` (`apps/xjobs/src/modules/ingest/repositories/jobs.writer.ts`) rewrites all ~44 merged columns on every sighting, descriptions included. Postgres stores a value sent again as a new copy, even when it is equal. `normalized_jobs` is 98 MB of rows plus about 356 MB of stored large values.
- Write-ahead log per statement over that period:

  | Statement                                     | Calls             | WAL      |
  | --------------------------------------------- | ----------------- | -------- |
  | `job_matches` upserts (5 shapes)              | ~1.78M            | ~15.6 GB |
  | `remerge` `UPDATE normalized_jobs` (4 shapes) | ~389k             | ~7.2 GB  |
  | `job_facts` upsert                            | ~657k             | ~4.9 GB  |
  | `upsertCompany`                               | ~326k (9.6k rows) | ~1.2 GB  |

- Slice 28 makes facts and matches rebuild only when an input changed, which should remove most of the `job_facts` and `job_matches` writes. When they do rebuild (a profile change, new rules, a new extraction), every row is still written even when the result is the same.

## Goals

- A sighting that changes only seen times stores none of the large values again.
- A `companies` save with no change in details writes nothing (seen times within a day, below).
- A `job_facts` or `job_matches` recompute with an unchanged result writes nothing.
- Ingest's write volume per sighting falls clearly against slice 28's baseline, and its time per update is no worse.

## Non-goals

- Moving `lastSeenAt` off the job row, or batching seen-time updates. Slice 28's "the job came back" trigger reads `lastSeenAt` on the row (`job_in_match_set`), and a seen-times-only update no longer stores large values, so the remaining cost is a small row version.
- `raw_items` and `raw_item_versions` seen-time updates (small rows, mostly HOT).
- Changing how sources merge (`mergeSources`, `boardSources`, field sources).
- Retention, indexes, the email sweep: other data optimization slices.

## Anti-goals

- Any change in what is decided, shown or sent. A missed or doubled email, a missed webhook, a wrong match or a stale fact is failure even if the database is smaller.
- A shortcut beside the merge that can drift from it (see Approaches).
- Slice 28's triggers missing a change.

## Approaches (for the job row)

1. **Compare in the engine (chosen).** `remerge` merges every source as today, then compares the result with the stored row and sends only the columns that differ; nothing differs, no `UPDATE`. The merge logic is untouched; only the final write changes. Cost: a careful comparison of JSON columns.
2. **Compare in SQL.** A full update guarded by "content changed", then a seen-times update. Rejected: Postgres reads both ~6 KB descriptions back on every sighting to compare them, trading write cost for read cost on the same Disk IO budget.
3. **Skip `remerge` when the sighting brought no new raw version.** Rejected: which source wins a field can depend on which source was seen last, and trial-channel sightings must not move seen times. A shortcut beside the merge would drift from it and could produce wrong merged fields, which means wrong matches.

The owner chose approach 1 and scope "ingest, then facts and matches as a second PR".

## Design

Two PRs, never stacked.

### PR A: ingest writes only what changed

Built once slice 28 PR 1 is live on dev (both touch `jobs.writer.ts` and slice 28's trigger).

**Job row (`remerge`).**

- Merge as today. Build the full column set as today (`fieldColumns(merged.record)`, `companyId`, `fieldSources`, `postSources`, `places`, `firstSeenAt`, `lastSeenAt`, `normalizerVersion`).
- Read the stored row (`remerge` may already have it in the caller; one read of the row by id is acceptable) and keep only the columns whose value differs. Send those in one `UPDATE`; send nothing when none differ.
- Comparison must match Postgres equality for each type:
  - Timestamps compare by milliseconds (columns are `timestamptz(3)`).
  - `jsonb` columns compare as JSON values, independent of object key order (Postgres normalizes key order and drops duplicate keys), with `null` vs absent handled as stored.
  - Arrays and numbers compare by value; a `numeric`/decimal column, if any, by its stored text.
  - When in doubt, a column counts as changed. A false "changed" costs a write; a false "unchanged" loses data.
- Concurrency (author's call): no new lock. Ingest runs two batches at once, so two transactions can remerge the same job; today the last writer stores its whole merge, which can already miss the other's new link until the job's next remerge. With changed-columns-only writes the row can instead hold a mix of the two merges, also until the next remerge, which compares against the stored row and so corrects every column. A row lock taken at the start of `remerge` was rejected: it would lock the job before its company, while today the company comes first, and a transaction that remerges two jobs (link moves, folds) could then deadlock with another. To narrow the window, `remerge` compares against the row as read at the start of `remerge` itself (in the caller's transaction, after its own writes), not an older copy.
- `updatedAt` still moves on any write (ORM `@onUpdate`), as today. A seen-times-only update moves it, as today.
- The other `normalized_jobs` writes in ingest (create, revive, processing columns, link moves) are unchanged.

**Slice 28's input trigger.** `normalized_jobs_input_version` becomes `BEFORE UPDATE OF <columns> ON normalized_jobs`, the columns being `JOB_FACT_INPUT_COLUMNS` plus `places`, `expiresAt` and `factsInputVersion`, so a seen-times update does not run it (today its row comparison reads both descriptions back on every update). `UPDATE OF` fires when a column is named in the `SET` list, changed or not, so it can only fire more than a real change, never less, provided no other trigger changes those columns. The builder verifies that no `BEFORE` trigger on `normalized_jobs` sets those columns, and adds a test that the list matches `JOB_FACT_INPUT_COLUMNS` (a new input column must join both). The function body stays as it is. `normalized_jobs_request_match` (the `AFTER` trigger) is unchanged: it must still see the job come back into the 7-day window, which a seen-times update can cause.

**`companies` save (`upsertCompany`).** Write only when the company's details (every column the upsert sets except seen times) differ from the stored row, or when the stored seen window would widen by more than one day (`EXCLUDED."lastSeenAt" > companies."lastSeenAt" + 1 day`, or `EXCLUDED."firstSeenAt" < companies."firstSeenAt" - 1 day`). Otherwise the statement writes nothing (`ON CONFLICT … DO UPDATE … WHERE …`) and still returns the company's id (a row skipped by the `WHERE` returns nothing from `RETURNING`, so the id comes from a second read or a CTE; builder's choice). Nothing reads a company's seen times except the upsert's own "newer observation wins" rule, so coarsening them to a day bounds that rule's error to a day. The "newer observation wins" rule is otherwise unchanged.

**Tests (PR A).**

- A sighting with no new raw version issues an `UPDATE` naming only seen-time columns (or none), and leaves `descriptionHtml`, `descriptionText`, `places`, `postSources`, `fieldSources` untouched.
- A sighting that changes one field writes that field, and the input trigger raises `factsInputVersion` exactly when an input changed, as slice 28's tests already require. Slice 28's `match_requests` tests (a job coming back, a new extraction, changed inputs, an ordinary sighting writing no line) pass unchanged.
- Remerge after a link move, a fold, a revive and a renormalize produces the same row as before this change (compare whole rows against the old full write).
- JSON comparison: same value with different key order is unchanged; any real difference is changed.
- `companies`: unchanged details within a day write nothing and return the id; changed details write; an older observation still does not roll details back.

### PR B: facts and matches write only when different

Built once PR A and slice 28 PR 2 are live (PR 2 reworks the matcher's write path). Its plan is written then, against PR 2's code; the first plan covers PR A only.

**`job_facts` (`facts.repository.ts`).** The upsert writes only when `extractionId`, `factsVersion`, `factsHash`, `closed` or `inputVersion` differ from the stored row. Including `inputVersion` keeps slice 28's staleness test working: facts rebuilt for a new input version always record it. When the row is unchanged, the job's `job_fact_conflicts` are not replaced either, provided they are derived from the same inputs as `factsHash` (the builder confirms; if conflicts can differ while the hash is equal, they are compared too). `builtAt` then stays at the last real write; slice 28's migration reads it only once, at backfill.

**`job_matches` (`matcher.repository.ts`).** The upsert writes only when a decided value differs: `extractionId`, `factsHash`, `matcherVersion`, `profileVersion`, `eligibilityVersion`, `locationTier`, `locationRank`, `fitSources`, `placePostedAt`, `placeFirstSeenAt`, `outcome`, `unverified`, `reviewRule`, `reviewField`, `stackMissing`, `checks`. `decidedAt` keeps its meaning (moves only when the outcome changes); `updatedAt` now means "last changed".

**Email and webhook hand-off: unchanged.** For a qualified decision, `drop_unseen_location_dismissal`, `email_enqueue_match` and `webhook_enqueue_match` still run on every decision, with the stored match's id, written or not. Today a repeat decision also retries an email or webhook that was blocked before and has since been unblocked, and the guard must not quietly stop that. Because a skipped upsert returns no row, the id comes from the existing row (a CTE or a second read; builder's choice), under the same locks and lock order as today.

**`db:match-shares`.** It counts decisions by last write (`m."updatedAt"`), which stops moving for unchanged decisions. It changes to: decisions on jobs last seen in the window (`normalized_jobs."lastSeenAt"`), current matcher version, as the owner decided, so its numbers stay comparable to today's. Update its CLAUDE.md line ("by last write" becomes "by job last seen").

**Tests (PR B).**

- An unchanged facts rebuild writes neither `job_facts` nor conflicts; a new `inputVersion` alone writes.
- An unchanged match decision writes no row and leaves `decidedAt` and `updatedAt` alone; a changed outcome writes and moves `decidedAt`; a changed `checks` alone writes and keeps `decidedAt`.
- An unchanged qualified decision still calls the email and webhook hand-off with the existing match id: a previously blocked email is created once its block clears; an existing email or delivery is not doubled.
- `db:match-shares` counts by job last seen.

## Measuring and rollout

- Baseline: slice 28 saves `pg_stat_statements` counters before its PR 1 and compares full weekdays after. This slice compares full weekdays after slice 28 PR 1 (A's baseline) and after PR A, and after slice 28 PR 2 and after PR B, for the statements above: calls, mean time, `shared_blks_dirtied`, `shared_blks_written`, `wal_bytes`. Also `pg_stat_user_tables` `n_tup_upd` per day for `normalized_jobs`, `companies`, `job_facts`, `job_matches`.
- PR A is done on dev when: the remerge statements' `wal_bytes` per call fall clearly (a seen-times update is a few hundred bytes, not kilobytes), their mean time is no worse, `companies` writes per day fall to a small share of sightings, and slice 28's `db:match-check` stays clean.
- PR B is done on dev when: `job_facts` and `job_matches` writes per day fall against slice 28 PR 2's weekdays, `db:match-check` stays clean, and emails and webhooks on dev behave as before (no doubled sends, blocked emails still released).
- Each PR's body carries its rollout checks; the roadmap slice is marked built after B's checks pass.

## Left to the builder

- Where the stored row comes from in `remerge` and the exact shape of the comparison helper (one generic comparer by column type, with tests per column).
- How the skipped upserts return the existing id (CTE or second read).
- The migration for the trigger's `UPDATE OF` list (new migration on top of slice 28's; advance `refs/db.json` and regenerate `database.types.ts`, per the migration rules).
- Whether the ORM `updateAll` with a partial object is used or a raw `UPDATE`; either must name only the changed columns.
