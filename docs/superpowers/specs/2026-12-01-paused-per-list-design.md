# Paused searches per list

Date: 2026-12-01
Status: draft, owner decisions open (see "Open for the owner"); plan after the
[posts paused notice](2026-12-01-posts-paused-notice-design.md) slice ships
Changes: [paused searches](2026-11-23-paused-searches-design.md) (amended 2026-11-25)

## Intent

Today a user is paused or active as a whole: one waiting match anywhere and 24 quiet hours
stop every search only they need, on every channel, and one Resume turns them all back on.
On 2026-12-01 the owner wanted their social posts search back on without restarting their
job board searches, and couldn't _(owner)_: Resume on either page restarts both.

This slice makes the pause follow the two lists a user works: **Matches (the job board)** and
**Social posts**. Each list pauses on its own and resumes on its own, from its own page.

## Goals

- A user's post searches pause and resume independently of their job board searches _(owner)_.
- Each page's notice says which searches are paused and its Resume restarts only those
  _(owner, "resume the social posts" only)_.
- Everything else about pausing stays as built: the 24-hour setting, shared builders keep
  running while any owner is active, start fresh on return, no warning before a pause.

## Non-goals

- A pause per channel inside a list (LinkedIn job board vs Indeed vs Greenhouse/Ashby):
  they all feed the one Matches list _(my call; see open question 3)_.
- Per-user spend limits, or a user turning a channel off from the notice (the profile's
  channel switches already do that).
- Notifications outside the app.

## Anti-goals

- A user working one list while the other keeps spending for nobody (the reason pausing exists).
- A user who is working a list getting that list's searches paused because of the other list.
- A user stuck paused on a page with no way to resume there.

## Today (what changes)

- `pausedUsersCte` (`apps/xjobs/src/modules/activity/activity.sql.ts`) finds paused users:
  a qualified match waiting ≥ 24 h in either list (`kind IN ('job','post_role')`, post roles
  only when not Email pending and not rescued) and no activity signal in the last 24 h
  (decision, job view, review choice, webhook callback, `users."searchesResumedAt"`,
  publish).
- `pausedBuildersCte` pauses a builder when every published owner is paused; collection
  (`collection.service.ts`) and the posts budget skip paused builders per channel.
- `users."searchesResumedAt"` is the only resume; `POST /searches/resume` sets it; the web
  `resumeSearchesAction` calls it from `PausedNotice`.
- `GET /searches` returns one `{ paused, lastActiveAt }`.

## Proposal

### Two scopes

| Scope   | Channels (builders)                                        | List it reads             |
| ------- | ---------------------------------------------------------- | ------------------------- |
| `board` | LinkedIn job board (all actors), Indeed, Greenhouse, Ashby | Matches: `kind='job'`     |
| `posts` | LinkedIn posts                                             | Social posts: `post_role` |

A builder's scope follows from its channel _(my call)_.

### When a scope pauses

A user is paused **for a scope** at `t` when both hold _(proposal; open question 1)_:

1. a qualified match **of that scope's list** has waited ≥ 24 h (same visibility rules as
   today for that kind), and
2. no activity signal **for that scope** in `(t − 24 h, t]`.

Signals per scope _(proposal; open question 2)_:

| Signal                                                          | Counts for                   |
| --------------------------------------------------------------- | ---------------------------- |
| Decision, job view, review choice, webhook callback about a job | the scope of that job's kind |
| Publish or edit of a profile                                    | both scopes                  |
| Resume                                                          | the scope resumed            |

### Resume

- `users."searchesResumedAt"` becomes per scope, e.g. `users."boardResumedAt"` and
  `users."postsResumedAt"`, engine-written as today (builder picks names or a small table
  keyed by `(userId, scope)`).
- `POST /searches/resume` takes `{ scope: 'board' | 'posts' }`; `GET /searches` returns
  `{ board: { paused, lastActiveAt }, posts: { paused, lastActiveAt } }`.
- Deploy day: both new columns start at the current `searchesResumedAt`, so nobody's
  state changes the moment it ships _(my call)_.

### Notices

- Matches shows the `board` notice: "Job board searches only you need are paused".
- Social posts shows the `posts` notice: "Social post searches only you need are paused".
- Each Resume resumes only its scope. The notice slot added by the posts paused notice slice
  is reused.

```
Social posts
┌────────────────────────────────────────────────────────────┐
│ Social post searches only you need are paused              │
│ No activity on posts since Nov 27. Mark a post, or resume. │
│                                       [ Resume post searches ]│
└────────────────────────────────────────────────────────────┘
```

## Open for the owner

1. **What pauses posts.** Proposal: only post roles waiting in Social posts pause post
   searches, and only job-board matches pause job board searches. Today either list's
   waiting match pauses everything.
2. **What keeps a scope active.** Proposal: activity counts for the scope of the job it is
   about (marking a job board job keeps the job board running, not posts). The alternative
   keeps activity per user (any activity keeps both running) and splits only Resume; it is
   smaller but a user who works only the job board would never see posts pause.
3. **Indeed and Greenhouse/Ashby.** Proposal: they share the job board scope, since their
   jobs land in Matches. A separate Indeed pause would need its own page or toggle.
4. **Copy.** The two notice titles and button labels above are drafts.

## Constraints

- The Prisma contract is the only schema source; one migration; advance `refs/db.json` and
  re-list invariants; regenerate `database.types.ts`.
- The pause query stays one SQL definition shared by collection, the posts budget and
  `GET /searches`, so they can't drift.
- Web UI follows `apps/web/DESIGN.md`.

## Left to the builder

- Column or table names; whether `pausedUsersCte` takes a scope or returns `(userId, scope)`.
- The engine client's new types; keeping the old `searchesResumedAt` until nothing reads it.
- Tests: a user with a waiting job-board match and a fresh post decision (posts run, board
  pauses, or both run under the per-user alternative); Resume on each page; deploy-day
  backfill; a shared builder with owners paused in different scopes.

## Order

Plan after the posts paused notice slice merges: this slice changes that notice's data and
copy, so building both at once would touch the same component twice. The design questions
above can be settled now, in parallel.
