---
id: unused-indexes
title: Drop or justify the never-used indexes
size: normal
depends_on: []
priority: 2
---

**Problem.** 20 indexes had never been used on dev between the stats reset of 2026-11-05 and
2026-12-24. Every insert and update pays for each one, and the six GIN indexes on
`job_extractions`, which gets one insert per Claude call, cost the most. The list is in the old
brief [05: Indexes and connections](../../roadmap/data-optimization/05-indexes-and-connections.md).

**Why now.** Small and independent. It takes over the index part of that brief.

**Requirements.**

- Each of the 20 is dropped, through the Prisma contract, or kept with a written reason.
- Before a drop, three checks: no rarely run report script needs it, no foreign key's delete
  would scan without it, and no RLS policy uses it.
- The `unused_index` advisor reports only the kept ones.

**Non-goals.** Auth's connection setting, which stays in the old brief. New indexes.

**Open questions.**

- Do the `job_extractions` GIN indexes go now, or wait until the AI roadmap decides how it
  searches extractions?
- Is the stats window long enough to cover the scripts that run rarely?
