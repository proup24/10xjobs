---
id: close-rollout-checks
title: Close the pending rollout checks
size: small
depends_on: []
priority: 1
---

**Problem.** Changes to how jobs are read and matched have been live on dev since mid-December, and
some of their checks have no recorded result. Until they do, nobody knows whether those changes
work as intended.

**Why now.** Collection has run on weekdays again since 2026-12-21, so the data is there. The old
[slice 29](../../roadmap/phase-3-find-quality/29-pending-rollout-checks.md) lists the checks. Its first two
rows, for #279 and #280, were checked on 2026-12-25. That includes blocking and unblocking an
author after #287: the block took 0.8 s and the unblock 0.3 s, the label came and went, and each
of the owner's two published profiles has one `eligibility_changed` line whose `seq` rose on the
unblock. Two #279 checks have no recorded result, because only the owner can read the worker's log:
`deleted: 0` from the sweep, and no deadlock that ran out of retries.

**Requirements.**

- The checks in [slice 27](../../roadmap/phase-3-find-quality/27-listing-facts-wrapper-checks.md) and part 2
  of [slice 26](../../roadmap/phase-3-find-quality/26-friday-rollout-checks.md) each have a dated result on
  their own page: passed, failed, or not checkable and why.
- The 2026-12-25 results for #279 and #280 are written on their pages too.
- The statuses of the old slices 25 to 29 match what was verified.
- The owner gets a list of failures, each with a suggested next step.

**Non-goals.** Code, prompt or settings changes, and paid runs. A failure becomes its own slice or
backlog line.

**Open questions.**

- Which weekday since 2026-12-21 counts as normal? On 12-24 and 12-25 Apify refused some runs.
