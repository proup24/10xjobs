# Social posts: paused-searches notice

Date: 2026-12-01
Status: approved (owner, 2026-12-01)

## Intent

When a user's searches are paused for inactivity, the job board page says so and offers
"Resume searches". The Social posts page does not: on dev the owner saw 100 matches and an
empty "Last 24 hours" tab, with nothing saying post collection had stopped (no post search
ran since 2026-11-28 17:01 UTC) and no way to turn it back on there _(owner)_.

## Goals

- The Social posts page shows the same paused notice as the job board, with the same
  Resume button _(owner: "like in the job board")_.

## Non-goals

- A per-channel collection status panel, or a posts-only pause.
- Any change to when searches pause or what resuming does.

## Approaches

- **Reuse the job board's `SearchesNotice` (chosen).** The pause is per user and covers
  every search only that user needs, post searches included, so the same card and action
  are right on both pages.
- A posts-only banner: same message twice, nothing gained. Rejected.
- A collection status panel per channel: bigger than asked. Rejected.

## Design

- `PostsView` gains a `notice` slot rendered beside its job board / posts switch, as
  `MatchesView` has.
- `posts/page.tsx` passes `<Suspense fallback={null}><SearchesNotice /></Suspense>`, so a
  slow or down engine never holds up the list (the notice renders nothing on any error).
- The card's text and button are unchanged; resuming from either page resumes all.
- Tests: the posts page renders the notice slot; `PostsView` renders what it is given.
