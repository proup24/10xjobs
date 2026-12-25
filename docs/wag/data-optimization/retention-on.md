---
id: retention-on
title: Turn data retention on
size: normal
depends_on: []
priority: 3
---

**Problem.** Data retention is built (#226) but switched off: `RETENTION.enabled` is `false`, and
nothing has been deleted on dev. On 2026-12-25 `normalized_versions` was 1.2 GB, the largest
table, and about 149,000 of its 213,000 rows were no longer used by any job.

**Why now.** The work is built and depends on nothing. It takes over the old brief
[02: Retention on](../../roadmap/data-optimization/02-retention-on.md).

**Requirements.**

- `db:retention -- --sizes` and `-- --dry-run` run against dev first. The owner approves what
  would be deleted before anything is.
- The first run's deletions match the dry run. The daily run is then on for the hosted engine.
- Tables added since retention was built are checked for unbounded growth.
- `db:actor-compare`, `db:place-coverage` and `db:renormalize` still work on what is kept.

**Non-goals.** New retention rules, unless a table is found that grows without bound. Moving raw
payloads out of the database.

**Open questions.**

- Is the first run done by hand, with the schedule switched on after?
- Should unused normalized versions go sooner than 30 days?
- Deleted rows free space for reuse but do not shrink the files. Is a one-off rewrite of the
  largest tables worth the lock?
