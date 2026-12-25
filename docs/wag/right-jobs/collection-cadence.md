---
id: collection-cadence
title: Collection cadence from data
size: normal
depends_on: [row-cap]
priority: 5
---

**Problem.** Each channel's schedule was a guess. Every run searches the past 24 hours, so each
extra run in a day pays again for jobs already fetched. On 2026-12-25 the job board cost $10.41
for its three daily runs.

**Why now.** It needs `row-cap` first, because that changes what a run costs. It takes over the
old brief [03: Cadence from data](../../roadmap/phase-8-run-control/03-cadence-from-data.md).

**Requirements.**

- A read-only report compares schedules for the LinkedIn job board, LinkedIn posts and Indeed:
  how late jobs arrive, repeat rows, and cost a day.
- Lateness is weighed by qualified and review matches, not by all jobs.
- The owner picks each schedule from the report, and the config changes in the same slice.

**Non-goals.** Schedules per user or per profile. Editing schedules in the web app.

**Open questions.**

- How is posting time estimated: from the actor's posted time, or from when we first saw the job?
- Is a weekend run worth it for the job board and Indeed?
- Dev lost many days to Apify limits. Are there enough normal weekdays to judge?
