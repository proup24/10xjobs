# 02: Retention on

Found 2026-12-24 on `10xjobs-dev`. Retention itself is built: platform [slice 06](../platform/06-data-retention.md), spec `docs/superpowers/specs/2026-12-08-data-retention-design.md`.

## What was seen

- `RETENTION.enabled` is `false` (`apps/xjobs/src/modules/retention/config/retention.config.ts`, "off until the first cloud run"). Nothing has been deleted on dev.
- **`normalized_versions` is 1.1 GB, about 35% of the database.**
  - It holds one row per raw version per `NORMALIZER_VERSION` (up to 13 so far), and every `db:renormalize` adds another.
  - 58k of its 206k rows are still pointed at by `normalized_job_sources`. The other 148k (**about 700 MB** of `record`) are orphaned.
  - Retention's `normalizedVersions` step deletes old unreferenced rows.
- **`raw_item_versions` is 508 MB**, almost all of it stored payloads.
- Jobs unseen for 30 days, their history and batch files older than 30 days all stay.

## Investigate

- Run `pnpm --filter @xjobs/xjobs db:retention -- --sizes`, then `-- --dry-run`, against dev (`XJOBS_ALLOW_REMOTE_DB=1`). What would each step delete now?
- What did slice 06 leave for "the first cloud run"? Read its rollout notes and the spec's open items.
- Since retention was built, has a new table started to grow per run? For example slice 28's `match_requests`, or the embeddings tables from AI slice 01.
- Freed space is reused by new rows, but the files only shrink with `VACUUM FULL` or `pg_repack`. Is a one-off rewrite of `normalized_versions` and `raw_item_versions` worth the lock time on dev?
- Do the hosted backups and the Supabase disk size follow the database down?

## Open questions

- Should the first run happen by hand (`db:retention`, no time limit), with the schedule switched on after?
- Should old normalized versions go sooner than 30 days? A renormalize makes them useless at once, unless `db:renormalize` comparisons need them.
- Should `raw_item_versions` payloads be compressed or moved to storage? That was out of scope for slice 06.

## Done when

- Retention runs daily on the hosted engine, with its first run checked against the dry run.
- The database size falls by about the orphaned share and stays roughly flat over a week of collection.
- No report or script loses data it still needs: `db:actor-compare`, `db:place-coverage` and `db:renormalize` were checked.

## Not in scope

Building new retention rules beyond slice 06's, unless the investigation finds a table that grows without bound.
