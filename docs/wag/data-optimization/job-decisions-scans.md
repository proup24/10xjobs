---
id: job-decisions-scans
title: Explain the job_decisions sequential scans
size: normal
depends_on: []
priority: 5
---

**Problem.** On 2026-12-24 dev counted 3.9M sequential scans of `job_decisions`, reading 149M
rows. The table is tiny (1,330 rows), so each scan is cheap, but the count points to a per-row
lookup with no usable index, and the cost grows with the table.

**Why now.** The statement is unknown, and it may sit inside a function users wait on. It takes
over the scans part of the old brief
[03: Web read path](../../roadmap/data-optimization/03-web-read-path.md).

**Requirements.**

- The statement that does the scans is named, with its plan as evidence.
- If it is a per-row lookup, it is fixed, and the scan count on dev stops climbing at that rate.
- If it is not, the reason it is fine is written down.

**Non-goals.** The speed of the list functions beyond this lookup, which stays in the old brief.

**Open questions.**

- Is it one of the list functions or one of the email functions? Start from
  `pg_stat_statements` and the function bodies.
- The read-only MCP cannot act as a signed-in user. Is a local database with copied data enough
  to see the plan?
