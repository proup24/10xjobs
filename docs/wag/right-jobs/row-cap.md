---
id: row-cap
title: Searches over the row cap
size: normal
depends_on: []
priority: 3
---

**Problem.** A job-board search stops at 1,000 rows. LinkedIn's new search cannot be sorted, so
which jobs are left out is chance. From 2026-12-14 to 2026-12-25, six runs on dev stopped there:
five for US remote and one for Europe remote. The collector can halve a full search only when it
holds more than one set of keywords. Otherwise it logs a warning and the rest is lost, unless a
later run happens to return it.

**Why now.** Missing the right jobs is one of the project's anti-goals. It takes over the old brief
[02: Searches over the row cap](../../roadmap/phase-8-run-control/02-searches-over-row-cap.md), whose
"Asia remote" search (103644278) is in fact the United States.

**Requirements.**

- For each search that hit the cap, the number of jobs lost is estimated from dev data, counting
  what the day's other runs caught.
- The searches that hit the cap no longer do, by a higher cap, by splitting the search, or both.
- A run that still hits the cap is visible to the owner without reading server logs.
- The spec states the added cost a day, and the owner agrees to it.

**Non-goals.** How often searches run (`collection-cadence`). The admin run page.

**Open questions.**

- Split by keyword, by place, or raise the cap? The actor returns no total, so how much is cut can
  only be estimated.
- Are the keywords broader than they need to be? Narrower ones would lower both rows and cost.
