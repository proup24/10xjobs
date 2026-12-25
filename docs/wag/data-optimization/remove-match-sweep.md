---
id: remove-match-sweep
title: Remove the old match sweep
size: normal
depends_on: [match-requests-worker]
priority: 9
---

**Problem.** Once `match-requests-worker` is live, the old sweep, its fallback setting and the
rollout checks are code nothing should need.

**Why now.** Not before the new path is proven. This is PR 3 of the approved
[match requests design](../../superpowers/specs/2026-12-24-match-requests-design.md).

**Requirements.**

- It starts only when every condition the design lists for PR 3 holds. The main ones: five
  weekdays in a row with no missed job, each reason for a new decision seen on the hosted engine,
  a crash test passed, no failed lines, and the page-read target reached.
- The sweep, the scheduled checks, their results table and the fallback setting are deleted.
- `db:match-check` and `db:rematch` stay, for finding and repairing a problem later.

**Non-goals.** Any change to how jobs are decided.

**Open questions.**

- None. The design's conditions decide when it starts.
