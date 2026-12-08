# Platform 06: data retention

Date: 2026-12-08
Slice: [platform 06](../../roadmap/platform/06-data-retention.md)
Status: Approved by the owner (2026-12-08)

## Intent

The database and the batch file storage should stay about the size of the jobs that still matter, however many users and channels the cloud version gets. Today only webhook deliveries are cleaned up (30 days). Everything else grows with every collection run and every `claude -p` call, which makes the Supabase plan, backups and migrations slower and dearer.

## What the owner decided _(2026-12-08)_

- Matches and run data (batches, sightings, raw copies, Claude call logs) matter for **one month**.
- A job a user **applied to** stays about **6 months**.
- After the first month, an applied job only needs to show **the job and the applied date**. Its match details may go.
- The sweep is **a daily job in the engine** (approach A below).
- A deleted job **may come back as new** (a LinkedIn repost with the same apply link, or an Ashby or Greenhouse page Google lists again). The owner accepts that risk: a user may see a job they dismissed again, and it costs one more Claude call. Archiving and slimming jobs instead of deleting them, or a longer window, were considered and turned down.

## Goals

- Every table that grows with each run or Claude call has a retention rule, written in one config file.
- A daily sweep on the hosted engine applies the rules, in small batches, so it never locks a hot table.
- A command shows table sizes, and what the sweep would delete, before anything is deleted.

## Non-goals

- The AI roadmap's embedding tables: AI slice 01 has its own 30-day retention.
- Backups and point-in-time recovery: Supabase's.
- Rolling old sightings up into aggregates. Reports only look back one month.
- Partitioning tables (approach C). Only if the measurements later show a table needs it.
- An admin page for the sweep.

## Anti-goals

- **A user loses a job they applied to, or emailed about, within 6 months.**
- **A live job loses what it needs**: its current raw copy, normalized version, extraction, facts or sources.
- The sweep locks `normalized_jobs`, `raw_item_sightings` or `job_matches` long enough to slow ingest or matching.

## Approaches

- **A. A daily job in the engine (chosen).** It runs on the existing BullMQ scheduler, like the webhook retention and the daily rates refresh. Rules live in a config file, deletes run in small batches in foreign-key order, and a `--dry-run` command shows what would go. It's tested like the rest of the engine.
- **B. Inside Postgres (pg_cron and SQL functions).** It needs no engine, but the logic sits outside the Prisma contract, dry runs and reports are awkward, and the engine's in-memory repositories can't test it.
- **C. Monthly partitions for the biggest tables.** Dropping a month is the fastest delete, but it's a large schema change, the foreign keys onto those tables get harder, and nothing yet shows a table is big enough to need it.

The owner picked A. Measuring first tells us whether C is ever needed.

## The rules

One window, `windowDays: 30`, and one hold, `appliedHoldDays: 180`, in `modules/retention/config/retention.config.ts`.

### Jobs

Jobs are kept or deleted **as a unit**, because `mergedIntoId` and `parentJobId` are `Restrict` both ways. A unit is a job, every job merged into it (the whole `mergedIntoId` chain), and, for a LinkedIn post, all its roles. _(My call: a role's `lastSeenAt` is only copied from its post when the post is processed, so judging roles alone could delete the roles of a post that's kept.)_

A unit is **held** when any of its jobs:

- has an `applied` decision from some user in the last 180 days (`job_decisions.decidedAt`);
- has an `email_sends` row (as `jobId` or `postJobId`), in any status, created in the last 180 days _(my call: a held or failed draft counts too, so nothing a user is working on vanishes)_;
- was last seen in the last 30 days (`normalized_jobs.lastSeenAt`).

A unit that isn't held is deleted, with everything that hangs off it. `closed` and `expiresAt` don't change the rule.

Last seen is not "still open": Ashby and Greenhouse jobs are found through Google's recent results, not fetched again while open, so an open ATS job stops being seen a few days after it's found, like a LinkedIn job. A job found again after it was deleted comes back as a new job (accepted above). Today such a repost reattaches to the old job and keeps its dismissals (`reopenAfterMs`, `copyDecisionsBack`); that stays true inside the 30 days.

Deleting a job takes with it, through `Cascade`, the users' matches and match reviews, dismissed and expired decisions, views, post rescues, fact reports, webhook deliveries, emails and email questions. A user can no longer act on those jobs, so that loss is the point.

An applied job keeps its whole current state for its 6 months, **its matches included** _(my call: the owner said the match may go, but deleting the match of a still-active job makes the matcher decide it again and can send the webhook or email again; keeping it is simpler and safe)_. What the Applications page reads all stays: `job_decision_list` (the job row, `job_facts`, `normalized_job_sources` and `raw_items`), `job_postings`, `match_details` and the email loaders.

### History of the jobs that stay

For a job that's kept, only history older than 30 days goes:

| Table                 | Deleted when                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `raw_item_sightings`  | `observedAt` is older than 30 days.                                                                                                                         |
| `raw_item_versions`   | `lastSeenAt` is older than 30 days, it isn't its raw item's `latestVersionId`, and no `normalized_job_sources` row reaches it through a normalized version. |
| `normalized_versions` | No `normalized_job_sources` row points at it and it's older than 30 days (this clears old `NORMALIZER_VERSION`s).                                           |
| `job_extractions`     | It isn't any job's `currentExtractionId`, no match, `job_facts` or `job_fact_conflicts` row points at it (all `Restrict`), and it's older than 30 days.     |
| `processing_attempts` | `createdAt` is older than 30 days, eval rows included. The post daily cap counts only today's rows.                                                         |

### Raw items with no job

A `raw_items` row no source points at (an invalid listing, a skipped post) is deleted once its `lastSeenAt` is older than 30 days. Its versions and sightings go by `Cascade`.

### Collection runs and batch files

- The batch file in storage (`collection_batches.storageKey`) is deleted 30 days after `observedAt`. Only re-ingest reads it.
- _(Review fix, 2026-12-08.)_ Files go by whole (channel, UTC day) folder, only for days before the cutoff's own UTC day, and a batch row goes with its folder (same day bound). A `pending` batch (never ingested) is never deleted, nor its folder: it is the backlog of a channel waiting for its ingest, or of an ingest outage.
- A `collection_batches` row is deleted once it's older than 30 days and no sighting or version points at it (`firstBatchId` is `Restrict`). Then its `search_segment_runs` row goes the same way.
- A batch row that a kept version still points at stays, with its file gone. Those rows are small. _(Builder's call: if they pile up, a later change can make `firstBatchId` nullable with `SetNull`.)_

### Unchanged

Webhook retention stays where it is. Users, profiles, settings, templates, resumes, blocked addresses and authors stay as long as the account. Companies and vocabulary tables are shared reference data and aren't swept.

## How the sweep runs

- **Module** `apps/xjobs/src/modules/retention/`: the config, a repository with one method per step (Postgres and in-memory, like the other modules), and a service that runs the steps in order.
- **Order**, children before parents, because of the `Restrict` keys: history (sightings, old versions, old normalized versions, old extractions, attempts), then units of jobs (for each batch of units: attempts, facts, fact conflicts, matches, then clear `currentExtractionId`, then extractions, sources, merged jobs before the job they merged into, roles before their post, then the job), then raw items with no job, then batch files, batch rows and segment runs.
- **Batches**: each step deletes at most `batchSize` rows (500) per transaction and loops until done or until the run's time budget (`budgetMs`, 10 minutes) runs out. The next day picks up the rest.
- **Schedule**: once a day at 04:30 UTC (auto-silence runs at 04:00, the rates refresh at 03:00), on the match worker like the rates refresh, registered only with `XJOBS_RUN_SCHEDULES=1` (the hosted engine). Plus a switch, `enabled` in the config, `false` until the first cloud run below.
- **Report**: each run logs one line per step (rows deleted, files deleted, time) and whether it hit the budget.

## The command

`pnpm --filter @xjobs/xjobs db:retention -- [--sizes] [--dry-run]` (remote needs `XJOBS_ALLOW_REMOTE_DB=1`, like the other `db:` commands):

- `--sizes`: read-only. Row count and on-disk size (`pg_total_relation_size`) per table, and the batch files' count and size, biggest first.
- `--dry-run`: read-only. What each step would delete now, per table.
- No flag: runs the sweep once, by hand, with the same steps and report as the scheduled one.

## Rollout

1. Merge with `enabled: false`.
2. Run `--sizes` and `--dry-run` on dev and on the cloud database and put the numbers in the PR. They show which tables matter, and whether partitioning (C) is ever worth it.
3. Run the sweep by hand on the cloud once (the first run deletes the most), then set `enabled: true`.

## Docs

- `CLAUDE.md`: the `db:retention` command.
- `deploy/engine/README.md`: the daily sweep, its switch and its log line.
- `actor-compare`, `place-coverage` and the yield reports: note that they only reach back 30 days; `db:actor-compare`'s default `--since` (the first trial batch) is clamped to 30 days.
- Auto-silence (`auto-silence.repository.ts`) and `db:archive-actor` read sightings with no time limit. With 30 days of history, auto-silence only sees an author's last month of posts, and `db:archive-actor` only sees the last month of other channels' sightings. _(My call: accept and document both; note it next to each.)_
- The comment on `mergedIntoId` in the contract says merged jobs are never deleted: change it to say they go with their unit.
- The slice file and the platform README: status.

## Left to the builder

- Exact SQL per step, and the index any step needs to avoid a sequential scan on a big table (for example on `raw_item_sightings.observedAt`).
- Whether the job step works one job or a set of jobs per transaction.
- The in-memory repository's shape.
