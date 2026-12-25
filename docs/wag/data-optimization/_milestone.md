---
id: data-optimization
title: Data optimization
order: 0
---

**Goal.** The database stays small, cheap to read and cheap to write as users and channels
grow.

**Exit criteria.**

- Every RLS policy in the Prisma contract uses `(select auth.uid())`, the RLS tests pass, and
  the `auth_rls_initplan` advisor reports zero on dev.
- Each of the 20 never-used indexes is dropped or kept with a written reason.
- The statement behind the 3.9M sequential scans of `job_decisions` is named, and fixed if it
  is a per-row lookup.
- The match sweep is gone, and neither it nor the email sweep's every-minute scan drains dev's
  Disk IO budget.
- Retention runs daily on the hosted engine.
- Facts and matches are written only when a value differs.
- `match_list_counts`, `match_list_page` and `match_list_sources` each average under the agreed
  target on dev.

**Where it comes from.** The old roadmap's
[data optimization folder](../../roadmap/data-optimization/README.md) holds the context, how to
measure, and the work that has not moved here. The match sweep comes from Phase 3's
[slice 28](../../roadmap/phase-3-find-quality/28-match-sweep-disk-io.md).
