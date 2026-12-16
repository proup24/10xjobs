# Week tab shows only older jobs

Short design, approved by the owner on 2026-12-16.

## Why

The owner browses matches newest first and wants the two time tabs to split the week cleanly.
Today the second tab, "Last 7 days", repeats everything in "Last 24 hours", so the older jobs
are mixed in with jobs already seen in the first tab.

## What changes

- The second tab shows only jobs posted **more than 24 hours and at most 7 days ago**. The two
  tabs never share a job.
- Its label becomes **"1–7 days ago (n)"**. The first tab stays "Last 24 hours (n)" and stays the
  default.
- Each tab's count counts only its own jobs. The list counts (Matches, Review and the posts
  page lists) still count the whole week, both tabs together.
- The "Last 7 days" link in the 24-hour empty states reads "1–7 days ago".
- The week-tab empty states say there is nothing older, e.g. "No matches from 1–7 days ago",
  not "No matches yet", since the 24-hour tab may still have jobs.
- Applies wherever the shared tab control is used: Matches, Review, the Indeed tab and the
  social posts page (its lists, Junk included, by the time each list already filters on).
  Applying it to the posts page is our call: it shares the tab control and empty states, so
  leaving it alone would make its label wrong.

## Not changing

- Sort order: it stays newest posted first (`groupByJob`), by the same posted time the row
  shows. No score is involved and none is added.
- No new sort options. They can come when a need shows up.
- The week of data loaded from the database, the URL values (`tab=24h`, `tab=7d`) and the
  default tab.

## Approaches

- **Filter the second tab in the web app (picked).** `selectJobs` and `selectPostItems`
  already filter the 24-hour tab in memory. The week tab gets the opposite cutoff. The places
  that need the whole week (list counts, source options, the filtered-empty check) use an
  explicit whole-week window instead of `tab: '7d'`.
- **Change what the database returns per tab.** Rejected: the page loads the week once and
  switches tabs without a refetch. Splitting the read would cost a refetch on every switch
  and gain nothing.

## Left to the builder

- How to name the whole-week window in code (e.g. a `'week'` selector value that is not a
  tab).
- Exact empty-state wording for each list, following the example above.
- The boundary: a job exactly 24 hours old belongs to the first tab (today's `> DAY_MS`
  check), so the second tab takes `> DAY_MS`.
- Updated unit and component specs for the filters, counts, labels and empty states.
