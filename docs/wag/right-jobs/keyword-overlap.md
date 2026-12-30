---
id: keyword-overlap
title: Job-board searches that share keywords
size: normal
depends_on: []
priority: 3
---

**Problem.** The LinkedIn job board pays for the same job several times in one tick, because a
place's searches share keywords. On dev from 2026-12-21 to 2026-12-30, 46% of the rows paid for
were repeats within their own tick (58,432 rows, 31,328 distinct jobs per tick). In the last two
ticks, with one user's two profiles left running, it was 40% (8,709 rows, 5,230 jobs). Each place
ran three searches:

- **A**, the AI profile: `python`, `aws`, `typescript`, `fastapi`, `claude code`, `langchain`,
  `llm`, `docker` and others.
- **B**, the fullstack profile: the same first five, `react`, `nodejs`, `postgresql` and others.
- **C**, the rest of the AI profile, whose words do not fit in one search: `openai`, `rag`.

| Found by        | Jobs  | Rows paid |
| --------------- | ----- | --------- |
| A, B and C      | 751   | 2,253     |
| A and B         | 1,003 | 2,006     |
| A and C         | 766   | 1,532     |
| B and C         | 208   | 416       |
| One search only | 2,502 | 2,502     |

**Why now.** The job board is about 70% of Apify spend, and a full weekday cost about $14 in
December. Repeats use up the daily budget that other searches need. The owner asked for this slice
on 2026-12-30.

**Requirements.**

- The spec first explains the repeats from dev data: how many come from one profile's own split,
  how many from words two profiles share, and how many from jobs that name words of both searches.
- Before any build, a small paid test compares today's searches with the proposed ones for the same
  place at the same time. The owner agrees to its cost first. It reports rows paid, distinct jobs,
  and the qualified and review jobs that only today's searches found.
- The owner decides from that test whether to go on, and sets the loss that is acceptable.
- If it is built, the repeat share within a tick falls by a target set in the spec, and every
  keyword of every running profile is still searched in each of its places.
- What each profile's searches have covered stays correct when one of several searches fails.

**Non-goals.** Repeats between ticks, which come from the 24-hour window (`collection-cadence`).
Searches that stop at 1,000 rows (`row-cap`). LinkedIn posts and Indeed. Which skills a profile
searches.

**Open questions.**

- Is the overlap also a second chance? In those two ticks, search A returned about 70% of the
  collected jobs whose text holds one of its words; B and C found the others. Without the overlap
  some jobs may be lost.
- How are the words divided: common against rare, or web against AI?
- Where is the split made: when a tick groups its searches, or in the recipe? One builder's words
  could then sit in several searches, but today a run claims a builder and moves its cursor whole.
- Are some words redundant, such as `aws bedrock` beside `aws` and `react native` beside `react`?
- Do fewer, broader searches reach the 1,000-row cap more often? Settle this together with
  `row-cap`, which may also split by keyword.
- Does adding or pausing a profile change the split, and does that matter for coverage?

**Context.**

- **Fact** (2026-12-30, `apps/xjobs/src/modules/segments/services/segments.ts`): builders are
  shared when their recipe is identical, and a place's keywords merge into one search when they fit.
  When they do not, `planSegments` cuts between keyword units and each search keeps all its words,
  shared ones included.
- **Fact** (`apps/xjobs/src/modules/queries/channels/linkedin_keyword.ts`): a keyword stays within
  319 characters and 25 terms, because LinkedIn returns far fewer jobs for longer ones. The ten role
  words and `remote` count towards it.
- **Fact:** #125 (2026-11-23) merged the level searches and left this overlap, then 22–27% of rows
  ([spec](../../superpowers/specs/2026-11-23-merge-level-searches-design.md)).
- **Approach**, not decided: pool a place's words, remove repeats, and divide them into searches
  that share none. Without the redundant words, today's 23 fit in two searches (common
  against rare: 291 characters and 24 terms, 282 and 21, ` AND remote` included).
- **Estimate**, weak: matching words in the text of the jobs already collected suggests 35–40% fewer
  rows, about $3–4 a day. It overstates today's rows by 23%, and cannot show which jobs LinkedIn
  would leave out.
- **Approach**, not decided: run the test for Europe right after a normal tick, so the tick itself
  gives today's side. That is about $1. It needs Apify to accept runs: on 2026-12-30 it refused them
  for unpaid invoices.
