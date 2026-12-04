# Matches pages: list as a select, page switch on the left

Short design (small change, UI only). Agreed with the owner 2026-12-04.

## Why

The Matches pages (Job board `/`, Indeed `/indeed`, Social posts `/posts`) are laid out
differently for no reason, and the list tabs take a full row. The owner wants them consistent
and more compact.

## What

1. **Page switch on the left.** On Social posts the `SourceSwitch` (Job board / Indeed / Social
   posts) sits at the right of the heading; move it under the heading, left-aligned, where the
   job board and Indeed pages already show it.
2. **List as a select.** In `MatchFilters`, the list tabs become a select styled like the Profile
   and Source selects (`FilterSelect`, `size="sm"`), first in that row: List, then Profile, then
   Source. Each option keeps its count (`Matches (12)`). Same lists as today:
   - Job board and Indeed: Matches, Review.
   - Social posts: Matches, Review, Disqualified, Junk.

   The URL state, the counts and what each list shows do not change. The "Last 24 hours / Last 7
   days" tabs stay tabs.

## Non-goals

- **No Disqualified list on the job board.** On dev it would hold about 33,000 rejected matches
  a week (1,400 a day) against 343 qualified: a list is too big to read and too big to load.
  The owner wants mostly to see what got rejected and rarely checks. Later idea, for the
  roadmap: a rejection summary page (rejections per day by failed rule, with a few samples per
  rule), beside what `db:analyze` reports today.
- No change to Social posts' Disqualified and Junk lists, Rescue or Unblock.

## Approaches

One sensible way: change the shared `MatchFilters` component (both pages already use it) and
the Social posts header. Considered and dropped: a Disqualified list on the job board (above);
moving Disqualified and Junk off Social posts (they carry Rescue and Unblock, and inside a
select they no longer take space).

## Left to the builder

- The select's accessible label: "List", as the tabs' `aria-label` is today, so tests find it
  by the same name.
- The narrow (mobile) layout: the row already wraps (`flex-wrap`); keep it so.
- Update the component and page specs that click the list tabs to use the select.
- Follow `apps/web/DESIGN.md`: only `components/ui` and theme tokens.
