# 28: Match sweep disk IO

Status: PR 1 live on dev, rollout checks pending. PR 1 of 3 ([#279](https://github.com/proup24/10xjobs/pull/279)) merged and deployed to `10xjobs-dev` on 2026-12-24.

Found 2026-12-24 on `10xjobs-dev`, after a Supabase email warning that the project is depleting its Disk IO budget. Brainstormed the same day: the [design](../../superpowers/specs/2026-12-24-match-requests-design.md) (approved) removes the sweep and replaces the three parts below with a to-do table.

## Problem

The database runs on Micro compute: 1 GB of RAM, 256 MB of shared buffers, a baseline of 11 MB/s and 500 IOPS, and bursts up to 261 MB/s for a limited time each day. The database is 3.1 GB, so most of it can't stay in memory. When the burst budget runs out, the instance is held to its baseline. Requests slow, CPU rises from IO wait, and backups or autovacuum can stall. See Supabase's [Disk IO troubleshooting guide](https://supabase.com/docs/guides/troubleshooting/exhaust-disk-io) and [compute sizes](https://supabase.com/docs/guides/platform/compute-add-ons).

One query does most of the reading: the match sweep's `listStaleJobs` (`apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts`). From `pg_stat_statements` since 2026-11-05 and one `EXPLAIN (ANALYZE, BUFFERS)` on 2026-12-24:

- It accounts for 406M of the 512M pages read from outside shared buffers since stats reset (about 80%).
- It runs every 60 seconds (`MATCH_SWEEP.everyMs`), measured at about one call a minute.
- Each run looks at every matchable job in the 30-day window (about 27,000) and, for each, every published profile's `job_matches` row (about 135,000 lookups).
- One run took 17.6 s, touched about 800k pages and read about 49k from outside shared buffers (about 400 MB), and returned 0 jobs. Some of those reads may come from the OS page cache, not the disk.
- About 400 MB a minute is about 6.5 MB/s, nonstop: over half the 11 MB/s baseline before ingest, the processor, autovacuum or the web app.
- `job_matches` makes it worse. It is 515 MB for 178k rows (about 3 KB a row, mostly `checks` jsonb), and its rows have been updated 1.6M times. The run above fetched 89k separate heap blocks just to test its rows.
- The cost grows with the window and with the number of published profiles, so it gets worse as users are added.

Two other per-minute statements follow the same pattern on a smaller scale: `email_sweep_enqueue` (735 ms a call, 37M pages read) and the sweep's `DELETE FROM job_matches … USING normalized_jobs j, profiles p` (400 ms a call, 37M pages read).

The job embeddings work (AI slice 01, PR 225) is not the cause: pgvector is not installed on dev yet. It will add disk load once it runs there, so this slice should land first.

## Scope

All three parts below are in this slice. The brainstorm decides their order, whether they ship as one PR or several, and what is measured before and after.

### 1. Sweep less often

Lengthen the sweep interval from 60 s (for example to 5–10 minutes). The sweep is a safety net, because the `match` queue already handles new and changed jobs, so a longer interval should cost little.

- What it costs: backfilling a newly published profile (200 jobs per run, newest first) slows by the same factor. Options: a larger `limit`, or running again at once while a run finds work.
- Does `email_sweep_enqueue` and the `DELETE` sweep move to the same interval, or keep their own?
- Which other sweep triggers get slower (profile edits, eligibility changes, a role turning 30 days old, a `MATCHER_VERSION` bump), and does anything a user sees depend on the 60 s?

### 2. A cheaper staleness test

Let the `job_matches` test answer from an index instead of the bloated heap. For example, an index on `(jobId, profileId)` that includes the compared columns (`extractionId`, `factsHash`, `matcherVersion`, `profileVersion`, `eligibilityVersion`, `userId`, `updatedAt`).

- Index-only scans need pages marked all-visible. `job_matches` changes often, so the gain depends on autovacuum: check the heap fetches with `EXPLAIN (ANALYZE, BUFFERS)` after the change.
- What the index costs on writes (about 1.1M `job_matches` inserts or upserts since stats reset).
- The other reads in the same plan: sequential scans of `job_extractions` (6.6k pages) and `job_facts` (7.8k pages), and `normalized_jobs` heap (14k pages).
- Whether autovacuum settings on `job_matches` and `normalized_jobs` (both updated heavily) need tuning.

### 3. An incremental sweep

Stop re-testing every job in the window every run. Test only jobs whose facts, extraction or job row changed since the last sweep, plus a full pass when something global changes: a profile's `matchVersion`, a user's `eligibilityVersion`, `MATCHER_VERSION`, `FACTS_VERSION`, a newly published profile, or a role whose original turns `POST_MAX_AGE_DAYS` old.

- How the sweep knows what changed: a per-job "decided as of" stamp, a watermark on `updatedAt`, or a small change log.
- Time-based staleness has no write to watch: `expiresAt` passing and post age. Both need a cheap indexed test of their own.
- Correctness comes first. A missed re-decision means a wrong job sent or a right one missed (both are anti-goals). The matcher README's sweep rules must still hold, and the slice 02 follow-up "no end-to-end sweep test" becomes in scope.
- Does `db:rematch` change?

## Out of scope

- Upgrading compute. Micro to Small (about $15 a month instead of $10, 2 GB, 22 MB/s baseline) buys room but keeps the waste. Revisit only if the budget still drains after this slice.
- Shrinking `job_matches` rows (moving `checks` out). Note it if the brainstorm finds it matters.

## Done when

- The sweep's share of pages read falls by most of its current share, measured with `pg_stat_statements` deltas over a full collection day on `10xjobs-dev` (reset or snapshot before the deploy).
- The Disk IO Balance chart (Observability → Database) stays well above zero across a weekday. Only the dashboard shows it, so this is an owner check.
- No decision is lost: the sweep still catches every trigger the matcher README lists, with a test for each.

## Suggested path

Brainstorm all three together, because 2 and 3 change the same query and 1 sets how often it runs. Part 1 is a one-line change that could ship first as a stopgap while 2 and 3 are specced.

## Rollout

The design ships as three PRs, each merged and checked before the next one is planned. PR 3 removes the old sweep only after five weekdays in a row with no misses.

| PR                                                         | What it does                                                           | State                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| PR 1 ([#279](https://github.com/proup24/10xjobs/pull/279)) | Notices the changes: input counter, `match_requests`, `db:match-check` | Live on dev since 2026-12-24 12:38 UTC; weekday checks pending |
| PR 2                                                       | The worker reads `match_requests`; the 60 s sweep stops                | Plan not written; waits for the PR 1 results                   |
| PR 3                                                       | Removes the old sweep and the scheduled checks                         | Waits for five clean weekdays after PR 2                       |

### PR 1 checks

| Check                                                                                  | Pass                                                                           | Result                                   |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------- |
| **Counters saved before the merge.**                                                   | In the PR body.                                                                | Done 2026-12-24 10:51:39 UTC             |
| **Migration.** `match_requests`, its triggers, `factsInputVersion` and `inputVersion`. | All exist.                                                                     | Done 2026-12-24                          |
| **Lines by reason**, by `updatedAt` for the day.                                       | `job_ready`, `job_changed` and `post_changed` are all present.                 | Pending                                  |
| **Noise.** Sum of `factsInputVersion` at two times a day apart.                        | Rises by hundreds a day, not thousands. If higher, check folded jobs first.    | Pending                                  |
| **Sweep `DELETE`**, in the worker log.                                                 | `deleted: 0`.                                                                  | Pending; needs server access (owner)     |
| **Ingest time.** Mean time of the ingest `UPDATE normalized_jobs`.                     | Within 20% of before.                                                          | Pending; now measured together with #280 |
| **Deadlocks**, in the ingest and match logs.                                           | None that ran out of retries.                                                  | Pending; needs server access (owner)     |
| **Recompute.** `db:match-check -- --recompute 500`.                                    | Every difference is explained; no unexplained `facts` difference on a listing. | Pending; needs the owner's OK            |
| **Reads.** Pages read a day by `listStaleJobs`.                                        | Lower than before; record both numbers.                                        | Pending                                  |
| **By hand.** Edit a profile, then block and unblock an author, twice.                  | Each writes its lines; the second time raises `seq` and adds no line.          | Pending (owner)                          |

- **Earliest run:** after Friday 2026-12-25, the first full weekday. It is a holiday, so a low job count that day says little; repeat the daily totals on Monday 2026-12-28.
- **Overlap with [data optimization slice 01](../data-optimization/01-ingest-writes-only-changes.md):** its PR A ([#280](https://github.com/proup24/10xjobs/pull/280)) merged on 2026-12-24 at 13:35 UTC. No full weekday will show PR 1 alone, so a change in ingest time can't be put down to one of the two. #280 also writes new shapes of the ingest `UPDATE`: group them, instead of following the two query ids saved in #279.

### Results

None yet.
