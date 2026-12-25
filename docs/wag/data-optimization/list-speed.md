---
id: list-speed
title: Faster list functions
size: normal
depends_on: [rls-initplan, job-decisions-scans, match-requests-worker]
priority: 8
---

**Problem.** The lists users wait on are slow. On dev, from 2026-11-05 to 2026-12-24,
`match_list_counts` averaged 2.5 s, `match_list_page` 1.7 s and `match_list_sources` 1.5 s, with
worst cases of about 8 s. It also fails: on 2026-12-25, between 20:55 and 20:58 UTC, 4 of 13
calls to `match_list_counts` hit the 8 s statement timeout and returned an error.

**Why now.** It comes after the slices it depends on because each may speed these functions up by
itself: measure again first, then fix what is left. It takes over the rest of the old brief
[03: Web read path](../../roadmap/data-optimization/03-web-read-path.md).

**Requirements.**

- New averages are taken over a full weekday after the three slices it depends on are live.
- Each of the three functions averages under a target the owner agrees to, for example 300 ms, on
  dev over a weekday.
- The lists show the same jobs and counts as before, and the RLS tests still pass.

**Non-goals.** Changing what the lists show.

**Open questions.**

- Should the counts come from a summary the match worker keeps up to date, instead of a count on
  each page load?
- Do the lists need an index shaped to their sort and filter?
- If the new averages already meet the target, does the slice close with no code change?
