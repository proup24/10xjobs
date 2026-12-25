---
id: rls-initplan
title: RLS policies read auth.uid() once per query
size: normal
depends_on: []
priority: 1
---

**Problem.** RLS policies call `auth.uid()` for every row they check. On 2026-12-24 the
`auth_rls_initplan` advisor flagged 44 policies on dev, and the Prisma contract
(`libs/database/src/contract/contract.prisma`) had 53 lines using it. It costs most on the
tables the web reads in bulk: `job_matches`, `job_decisions`, `job_views`, `email_sends` and
`match_reviews`.

**Why now.** The fix is mechanical, helps every table and needs nothing else first. It takes
over the RLS part of the old brief
[03: Web read path](../../roadmap/data-optimization/03-web-read-path.md).

**Requirements.**

- Every policy in the contract uses `(select auth.uid())`, inside its `EXISTS` subqueries too,
  through one migration.
- Who can read and write what does not change: the RLS tests still prove that one user cannot
  reach another's rows.
- After the land, once dev is migrated, the `auth_rls_initplan` advisor reports zero there.

**Non-goals.** The speed of the list functions, which stays in the old brief. Changing what any
policy allows.

**Open questions.**

- Do any SQL functions or policies outside the contract call `auth.uid()` per row?
- What stops a new policy from bringing the plain call back: a test, or review?
