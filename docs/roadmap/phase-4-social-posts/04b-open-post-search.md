# 04b: Open post search to every user

Status: built; like slice 04a, its deploy waits on slice 04's. Spec: [open post search design](../../superpowers/specs/2026-11-27-open-post-search-design.md). Built in PR #168 (run order, paused state, `/admin/posts-budget`, old `/post-search` routes removed) and `feat/open-post-search-on` (the switch shown to every user, posts budget default $3).

## Goal

Any user can turn post search on for their profiles from their preferences, and be matched with jobs found in LinkedIn posts. The allow-list goes away, and the posts budget is shared fairly between everyone who turned it on.

## Why after slices 04 and 04a

Until slice 04, collected posts are stored raw and never matched, and until slice 04a there is no page to see post matches on, so turning post search on gives a user nothing back while it costs credit. Slices 01 to 04a run on the owner's profile only, which also measures the cost per profile before the switch opens.

## What already exists (on `main`, from slice 01; the allow-list was removed in Phase 5 slice 02)

- `profiles.postSearch`, off by default, written only by the engine (no user column grant).
- `GET`/`PUT /api/profiles/:profileId/post-search`, which attach or detach the profile's post builders.
- `POST_SEARCH_USERS`, the allow-list (removed in Phase 5 slice 02): only listed users can turn the switch on (403 otherwise), see it in the web app, or keep post builders through `db:regenerate`.
- The switch on the profile page: the shared search switch `apps/web/src/components/preferences/search-switch.tsx` (rendered by `search-switches-section.tsx`), shown only for switches whose `available` is true, so the posts switch is hidden until this slice.
- `GET /api/profiles/:profileId/searches` and `PUT /api/profiles/:profileId/searches/:key`, the shared switch routes (Phase 5 slice 02).
- One daily budget for the posts channel, `COLLECTION_DAILY_BUDGET_USD_LINKEDIN_POSTS` (default $1.50). Segments run in sorted key order each tick, so when the budget runs out, the keys that sort last are skipped (the known limit in the slice 01 spec).

## Shared with Phase 5

Phase 5 (Indeed) runs alongside this phase _(user, 2026-11-22)_ and needs the same kind of per-profile switch without an allow-list ([Phase 5 slice 02](../phase-5-indeed/02-indeed-switch.md)). Build the switch here as a shared per-profile channel switch (one component, endpoint shape and builder attach/detach path for posts, Indeed and later channels). Whichever slice lands first builds the shared part, and the other adopts it.

## In scope

- **The allow-list is already gone** _(removed in Phase 5 slice 02)_: `POST_SEARCH_USERS`, the 403 path and the regenerate handling no longer exist, and the switch is the shared search switch (`SEARCH_SWITCHES` in `apps/xjobs/src/modules/queries/switches.ts`). This slice sets the posts switch's `available` to true, which shows it to every user, and shares the budget.
- **The switch in preferences, for every user** _(user: this needs UI work)_: where it lives (each profile, the preferences overview, and/or profile creation), what it says it does and that English posts are searched for remote work only, the "no post searches for this profile" case, and the state while the engine is unreachable.
- **Fair budget sharing** _(user: include it)_: no profile's searches are always the ones skipped when the day's budget runs low, e.g. rotating which segments run first each tick, or a share of the day per profile. Segments are shared between profiles, so a share has to be counted per segment, not per user.
- **Budget sizing:** the default daily budget for many profiles, and what happens on the hosted engine when it is reached (warning, metric, or a visible state for users).

## Out of scope

- Search wording, merging and failure detection (slice 01; unchanged).
- Whether turning post search on is also consent for automatic emails (slice 05 decides; if it is, the switch's copy must say so).
- Paid plans or per-user billing.

## Open questions (answered in the spec)

- **On by default for new profiles?** No. It is opt-in, turned on only from a profile's preferences; the column default stays false _(user)_.
- **Do users see the post search keywords?** No, only whether post search is on, and a "paused until" line when the day's budget is used up. Dollars appear only on `/admin/posts-budget`.
- **Fair sharing:** the post search that has waited longest (oldest `coveredUntil`, never-searched first) runs first each tick _(user)_.
- **Budget:** one total, `COLLECTION_DAILY_BUDGET_USD_LINKEDIN_POSTS`, default $3 a day, raised by hand as users join _(user)_.
