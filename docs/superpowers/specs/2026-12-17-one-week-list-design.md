# One week list (no time tabs)

Date: 2026-12-17. Small change. Supersedes the "1–7 days ago" tab of
`2026-12-16-week-tab-older-only-design.md` (PR #260); its Recent / Top sort stays.

## Intent

The owner found the "Last 24 hours" / "1–7 days ago" tabs odd. They want recent jobs first in
one list covering the whole week, and a simpler list layer.

## Decisions (owner)

- Every list page (job board, Indeed, posts) shows one list of the last 7 days, with no time
  tabs. This applies to every list: Matches, Review, Held, Disqualified, Junk.
- Recent (newest posted first) stays the default sort, and Top stays available on Matches as #260
  built it, now ranking across the whole week.
- The "New" badge is unchanged: posted in the last 12 hours.
- A plain list. No day dividers, and no "new since your last visit" marker.

## Design

- **Database:** a migration removes the time window from `match_list_page`, so the list is the
  whole week as `match_list_filtered` returns it (the pre-#260 `'7d'` behaviour). The
  builder decides whether to keep `p_window` and accept only `'7d'`, or drop it. The choice has
  to keep working while the web is deployed but the database not yet migrated (below). Counts
  (`match_list_counts`) may keep `count24h`, but the web no longer reads it.
- **Web:**
  - Remove the window from `ListParams`, the list cache key, URL state (`use-view-url`,
    `search-params`), `tab-count`, the tabs in `matches-view` / `posts-view` / `post-section`,
    and the window-specific empty states.
  - List headings and select labels show the week count.
  - A stale `window=` in a URL is ignored.
  - Cache edits for leaving a job drop the per-window handling.
- **Deploy order:** the web goes live before the engine deploy migrates dev. The owner accepted
  a short gap where the single list may show only jobs older than 24 hours. It must not error.

## Approaches considered

- **Picked:** a database migration back to the whole week, plus removing the window from the web.
  The list has one meaning in every layer.
- **Rejected:** web only, stitching the 24h page and the older page together. This keeps the split
  inside the database and complicates keyset paging, which works against the simpler list the
  owner asked for.

## Non-goals

Day dividers, a seen/unseen state, a persisted sort, and any change to the webhooks' or "New"
badge's time gates.

## Done when

- `/`, `/indeed` and `/posts` show one list per list type, Recent first, with jobs from under
  24 hours and from up to 7 days in the same list.
- Top works across the week, and paging past 20 rows works under both sorts.
- Counts match the list.
- The owner checks at 360 px and 1280 px.
