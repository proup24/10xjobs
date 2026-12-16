# Recent and Top sorting, and a week tab of older jobs only

Short design, agreed with the owner on 2026-12-16 (revised the same day once the live sort
turned out to rank by location tier and stack fit first).

## Why

The owner browses Matches for what was just posted. Today the Matches list (job board, Indeed,
posts) sorts by location tier, then fewest missing technologies, then posted time (the
`20261213T0048_stack_missing` list functions), so a tier-1 job from six days ago sits above a
job posted an hour ago, and the list reads as mixed. The owner still wants that fit order on
hand, by name. Separately, the "Last 7 days" tab repeats every job of "Last 24 hours".

## What changes

**Sorting**

- A sort control on the Matches list: **Recent** (the default) and **Top**.
- **Recent:** newest posted first (`k1 DESC, k2 DESC, jobId`), the same posted time the card
  shows ("6 h ago").
- **Top:** today's order, unchanged: location tier, then fewest missing technologies, then
  newest.
- The control shows only on the Matches list of the job board, Indeed and posts pages. Review,
  Held, Disqualified and Junk already sort by time alone and get no control.
- The sort lives in the URL like the tabs: `sort=top`; Recent is the default and is left out.
  A fresh visit opens on Recent (our call; making it stick can come later).
- Switching the sort never changes a count, and keeps the tab, profile, source and selected
  job.

**Week tab**

- The second tab shows only jobs posted **more than 24 hours and at most 7 days ago**. The two
  tabs never share a job.
- Its label becomes **"1–7 days ago (n)"**; the first stays "Last 24 hours (n)" and stays the
  default.
- Each tab's count counts only its own jobs. The list counts (Matches, Review, Held, and the
  rest) still count the whole week.
- The "Last 7 days" link in the 24-hour empty states reads "1–7 days ago".
- The week-tab empty states say nothing is older, e.g. "No matches from 1–7 days ago", not
  "No matches yet", since the 24-hour tab may still hold jobs.
- Applies to every list on every page with the tabs (job board, Indeed, posts), each by the
  time it already filters on (Junk by first seen).

## Not changing

- The Top order itself, the tier labels on cards, the data window (7 days), the URL values
  `tab=24h` and `tab=7d`, and the default tab.
- No other sort options.

## Approaches

- **A sort parameter on the paged list function (picked).** `match_list_page` takes
  `p_sort` (`'recent'` default, `'top'`). Under Recent the rows carry tier 9 and missing 99,
  so the keyset cursor keeps its shape and paging stays correct. The week tab is the same
  function's window filter: `p_window = '7d'` keeps rows where `in24h` is false.
- **Sort in the browser.** Rejected: the lists are paged in the database (20, then 10 a page);
  sorting a page in the browser would not order the list.
- **Recent only, fit as labels.** Offered; the owner kept Top as a choice.

## Left to the builder

- A new migration replacing `match_list_page` (and any sibling that needs it); advance the
  migration ref hash and regenerate `database.types.ts`.
- The sort in `ListParams` and the list cache key, so Recent and Top pages never share a
  cache entry; optimistic count edits (`cache-edits.ts`) keep the 24-hour and week numbers
  right with the new split.
- The older-tab count: the whole-week count less the 24-hour count, or a new count column.
- Boundary: a job exactly 24 hours old stays in the first tab, as today's `in24h` decides.
- Control: a `Select` from `components/ui` beside the time tabs, per `apps/web/DESIGN.md`,
  fitting at 360 px.
- Tests: the list function (both sorts, both windows, paging across the 24-hour line), the
  URL state, the labels, counts and empty states.
