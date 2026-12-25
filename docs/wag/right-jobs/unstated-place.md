---
id: unstated-place
title: Jobs that state no place
size: normal
depends_on: [close-rollout-checks]
priority: 4
---

**Problem.** Location and work permit are still the main reasons the owner dismisses a match: 101 of
the 121 dismissals with a reason from 2026-12-14 to 2026-12-25. Most of those that still count as
qualified are remote jobs that never say where you can work from (location tier 2).

**Why now.** The location tiers (#241, #242, #246) and the place rules (#263, #267) settled jobs
that state a place. This is what is left of the old ideas
[18](../../roadmap/phase-3-find-quality/18-where-you-can-work-from.md) and
[20](../../roadmap/phase-3-find-quality/20-fit-tiers.md).

**Requirements.**

- The dismissed tier 2 jobs are read first, and grouped by what gave them away to the owner.
- The spec picks a change from those groups and sets a target for the share of dismissals.
- Jobs like the ones the owner applied to are not hidden. The change is checked against past
  applications, many of which were remote jobs with no stated place.
- Every rejection or lower ranking has a readable reason.

**Non-goals.** Rejecting every job that states no place. Engagement and contract rules.

**Open questions.**

- Does the posting hold a clue the reader misses, or does the owner learn it only on the
  application form? If it is the form, better ranking may be all that is possible.
- Should "remote in the US" be told apart from "remote for a US company, from anywhere"?
- Should automatic emails go to tier 2 posts?
