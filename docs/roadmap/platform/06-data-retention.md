# 06: Data retention

Status: Built (PR open), 2026-12-08: [spec](../../superpowers/specs/2026-12-08-data-retention-design.md), [plan](../../superpowers/plans/2026-12-08-data-retention.md).

## Goal

The database and object storage stay about the size of the jobs that still matter, whatever the number of users and channels. Every table that grows with each collection run or Claude call has a retention rule, and a daily sweep applies it.

## Why now

- The owner asked for it on 2026-12-08, while specifying AI slice 01's embeddings, which got their own 30-day retention.
- Today only webhook deliveries have retention (`retentionDays: 30`, `apps/xjobs/src/modules/webhooks/config/webhooks.config.ts`). Everything else grows with every run.
- The cloud version is meant for hundreds of users, and a database that only grows makes the Supabase plan, backups and migrations slower and dearer.

## What exists

Tables that grow without limit (from the Prisma contract, `libs/database/src/contract/contract.prisma`):

| Table                                       | What piles up                                  | Who still reads it                                                                                           |
| ------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `raw_item_versions` (`payload` JSONB)       | Every distinct scraped copy of every job       | `db:renormalize` rebuilds normalized jobs from them                                                          |
| `raw_item_sightings`                        | One row per job per batch it was seen in       | `db:actor-compare`, `db:place-coverage`, yield reports                                                       |
| `collection_batches` (+ `storageKey` files) | One row and one stored file per collection run | Sightings and versions point at them (`onDelete: Restrict`); cost reports                                    |
| `search_segment_runs`                       | One row per search run                         | Batches point at them (`Restrict`); budgets and reports                                                      |
| `processing_attempts`                       | One row per `claude -p` call                   | `db:analyze`; the post daily cap counts them (platform 05 may remove it)                                     |
| `job_extractions` (not current)             | Earlier extractions of each job                | `job_matches` point at them (`Restrict`); reuse by input hash saves repeat calls                             |
| `normalized_versions` (old versions)        | Rows from earlier `NORMALIZER_VERSION`s        | Nothing once no job uses them                                                                                |
| `normalized_jobs` (closed, expired, merged) | Jobs nobody can apply to any more              | Users' matches, decisions and views point at them; `mergedIntoId` and `parentJobId` use `onDelete: Restrict` |

The archive command (`db:archive-actor`) and `archive.repository.ts` already move jobs out of the way, but delete nothing.

## In scope

- Measure first: row counts and on-disk size per table (and of the stored batch files), on dev and on the cloud database, to rank what matters.
- A retention rule per table: how long, what is kept (aggregates for reports, for example), and the order deletes must follow the foreign keys.
- A daily sweep on the hosted engine, batched so it never locks a hot table, with a dry-run mode and a report of what it deleted.
- Docs: `CLAUDE.md` (the command), `deploy/engine/README.md`.

## Out of scope

- The AI roadmap's embeddings tables: slice 01 has its own retention.
- Data a user owns (matches, decisions, views, emails, webhooks): kept as long as the user's account, unless the brainstorm decides otherwise.
- Backups and point-in-time recovery: Supabase's.

## Open questions

- How long must raw versions stay for `db:renormalize`? Only those of active jobs, or a fixed window?
- Do the reports (`db:actor-compare`, `db:place-coverage`, yield) need raw rows for ever, or can old sightings be rolled up into daily aggregates?
- Old extractions: keep the ones a match points at, delete the rest after N days? And does losing the reuse-by-hash cache for old jobs cost Claude calls?
- Closed and expired jobs: delete them once no user's match, decision or view points at them, or keep them for good as the history users see?
- Which goes first: the biggest tables by size, or the ones with the simplest rule?
