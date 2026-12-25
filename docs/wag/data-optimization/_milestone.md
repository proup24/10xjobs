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

**Where it comes from.** The old roadmap's
[data optimization folder](../../roadmap/data-optimization/README.md) holds the context, how to
measure, and the work that has not moved here.
