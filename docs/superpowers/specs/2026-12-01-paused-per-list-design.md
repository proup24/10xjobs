# Paused searches per channel

Date: 2026-12-01
Status: for owner review (decisions from the 2026-12-01 brainstorm; builder check done)
Changes: [paused searches](2026-11-23-paused-searches-design.md) (amended 2026-11-25) and
[decisive activity signals](2026-12-01-decisive-activity-signals-design.md) (PR #184)
Builds on: [posts paused notice](2026-12-01-posts-paused-notice-design.md) (PR #183, merged)

## Intent

Today a user is paused or active as a whole: one waiting match anywhere and 24 quiet hours
stop every search only they need, on every channel, and one Resume turns them all back on.
On 2026-12-01 the owner wanted their social posts search back on without restarting their
job board searches, and couldn't _(owner)_.

Preferences already keep the channels apart: each profile has its own LinkedIn job board,
Indeed and Social posts switch. The pause should follow the same split, and so should
Matches _(owner: "maintain that separation and perhaps even separate the channels in
matches, just like we did for social posts")_.

## Goals

- Each switched channel (LinkedIn job board, Indeed, Social posts) pauses and resumes on its
  own _(owner)_.
- Matches gets an **Indeed** tab beside **Job board** and **Social posts** _(owner)_.
- Each tab shows its own paused notice, and its Resume restarts only that channel _(owner)_.
- Post searches keep running while the user's Gmail sending works, or while the user works
  the Social posts list; they stop when an expired Gmail is not reconnected _(owner)_.

## Non-goals

- A pause per LinkedIn actor (harvestapi, cheap, bebity): they are one switch.
- Pausing Greenhouse and Ashby: they have no switch and cost nothing _(my call)_.
- Changing the 24-hour setting, start-fresh on return, no warning before a pause, or which
  acts count as activity (slice 14 decided that; this slice only says which channel each
  act counts for).
- Notifications outside the app.

## Anti-goals

- A channel spending for nobody because the user works another channel.
- A user who works one channel getting it paused because of another.
- A job hidden from a tab it belongs to (missing the right jobs).
- A user paused on a tab with no way to resume from that tab.

## Today (what changes)

- `pausedUsersCte` (`apps/xjobs/src/modules/activity/activity.sql.ts`, as PR #184 leaves
  it) returns `paused_users ("userId")`: a qualified match waiting ≥ 24 h in either list
  and no signal in the last 24 h (decision, review choice, `users."searchesResumedAt"`,
  `publishedAt`, any switch turn-on).
- `pausedBuildersCte` pauses a builder when every published owner is paused; collection and
  the posts budget skip paused builders per channel, Greenhouse and Ashby included.
- `GET /searches` returns one `{ paused, lastActiveAt }`; `POST /searches/resume` sets
  `users."searchesResumedAt"`; `SearchesNotice` shows one card on Job board and Social posts.
- Matches has two tabs (`SourceSwitch`: Job board `/`, Social posts `/posts`); Indeed jobs
  show under Job board.
- `job_switch_first_seen(job, 'board' | 'indeed' | 'posts')` already says which switch's
  channels saw a job; `profile_sees_job` uses it.

## Approaches

- **One pause query returning `(userId, scope)` (chosen, owner).** Each scope's rule lives in
  the one definition; builders pause against their channel's scope; resume is per scope.
  Collection, the posts budget and `GET /searches` keep reading the same SQL.
- Three separate queries, one per scope: simpler each, but they could drift. Rejected.
- Keep the pause per user and split only notices and Resume: smallest, but posts could never
  run on Gmail alone and Indeed could never pause alone. Rejected.

## Design

### Scopes

The scope names are the switch names, so `job_switch_first_seen` maps jobs to them.

| Scope    | Switch      | Builder channels                          | Tab                   |
| -------- | ----------- | ----------------------------------------- | --------------------- |
| `board`  | Job board   | `LINKEDIN_JOB_BOARD`, `_CHEAP`, `_BEBITY` | Job board `/`         |
| `indeed` | Indeed      | `INDEED`                                  | Indeed `/indeed`      |
| `posts`  | Post search | `LINKEDIN_POSTS`                          | Social posts `/posts` |

`GREEN_HOUSE` and `ASHBY` builders are in no scope and never pause.

### Which jobs belong to a scope

A job belongs to every scope whose channels saw it
(`job_switch_first_seen(job, scope) IS NOT NULL`). A job seen by both the LinkedIn job board
and Indeed shows in both tabs; one decision covers both, and acting on it counts for both
scopes _(owner, option A)_. A match counts for a scope only while the profile's switch for
that scope is on (as `profile_sees_job` does today).

### Activity per scope

Slice 14's signals, each assigned to scopes:

| Signal                                                                                                                         | Counts for                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Decision (any source) or review choice                                                                                         | every scope the job belongs to; a Junk post (`kind = 'post'`) belongs to `posts` here |
| `boardSearchOnAt` / `indeedSearchOnAt` / `postSearchOnAt`                                                                      | its own scope                                                                         |
| `publishedAt`, or an edit to a published profile the matcher reads (the profile trigger that writes `searchesResumedAt` today) | all three                                                                             |
| Resume                                                                                                                         | the scope resumed                                                                     |

`lastActiveAt` is computed per scope from the same table. Profile edits keep counting, as they
do today, so the profile trigger upserts all three `search_resumes` rows instead of writing
`searchesResumedAt` _(my call: keeps today's behaviour)_. Acts on Junk posts count for `posts`,
because they are work on the Social posts list _(my call)_.

### When a scope pauses

At tick `t`, with `since = t − 24 h`:

- **`board` and `indeed`:** paused when a qualified match belonging to the scope has waited
  ≥ 24 h (today's waiting rules) and no signal for the scope falls in `(since, t]`.
- **`posts`:**
  The user's Gmail state at `t` is one of:
  - `sending`: the `gmail_connections` row is `status = 'connected'`, `expiresAt` is null or
    after `t`, and `email_settings.paused` is false (no row counts as not paused).
    `sendingSince` and the global kill switch (`email_runtime.sendingOn`) are **not** part
    of it: both are operator state, and posts collected while sending is off are still
    emailed when it is back, within the 3-day window _(my call)_.
  - `expired`: the row exists but is `revoked`, or `expiresAt` is at or before `t`.
  - `paused`: connected and unexpired, but the user's sending is paused (by them or by the
    burst guard).
  - `none`: no row.

  Then:
  - **`sending`** → never paused.
  - **`expired`** → paused when no posts signal falls in `(since, t]`, with no waiting role
    needed _(owner: "if client is not renewed we stop posts collection")_.
  - **`paused` or `none`** → today's rule for the scope: a waiting post role (Email pending
    and rescued roles still excluded) and no posts signal in `(since, t]`. A sending pause is
    the user's (or the burst guard's) choice to stop emails, not a broken Gmail, so
    reconnecting is not the fix _(my call)_.

### Builders

`pausedBuildersCte` returns `(id, channel)` as today, but a builder is paused when every
published owner is paused **in the builder's scope**; a builder of a no-scope channel is
never paused.

### Resume

- New engine-only table `search_resumes ("userId", scope, "resumedAt")`, primary key
  `("userId", scope)`, `scope IN ('board','indeed','posts')`, RLS on with no policies (as
  `users."searchesResumedAt"` is engine-written today).
- Deploy day: the migration copies each user's non-null `searchesResumedAt` into all three
  scopes, so nobody's state changes when it ships _(my call)_. The same migration rewrites the
  profile trigger to upsert `search_resumes` and drops `searchesResumedAt`.
- `POST /searches/resume` takes `{ scope: 'board' | 'indeed' | 'posts' }` and upserts that row.
- `GET /searches` returns
  `{ board: State, indeed: State, posts: State & { gmail: 'none' | 'sending' | 'expired' | 'paused' } }`
  with `State = { paused, lastActiveAt }`.

### Matches tabs

- `SourceSwitch` gains **Indeed** (`/indeed`), between Job board and Social posts, shown when
  a profile has the Indeed switch on (Social posts keeps its current condition).
- The Job board tab lists jobs belonging to `board`; the Indeed tab lists jobs belonging to
  `indeed`; a shared job is in both. The Indeed page reuses `MatchesView` with a channel
  filter, not a new list.
- A link to `/?job=<id>` (match webhooks, emails) for a job that belongs only to `indeed`
  redirects to `/indeed?job=<id>`, so old links still open the job _(my call)_.

### Notices

Each tab's notice slot shows its scope's state; Resume resumes only that scope.

- Job board: "LinkedIn job board searches only you need are paused" · [Resume job board searches]
- Indeed: "Indeed searches only you need are paused" · [Resume Indeed searches]
- Social posts: "Social post searches only you need are paused" · [Resume post searches];
  when `gmail = 'expired'` the text says Gmail stopped sending and adds [Reconnect Gmail]
  (links to the Sending page) beside Resume; when `gmail = 'paused'` it says sending is
  paused and links to the Sending page instead.

```
Social posts
┌───────────────────────────────────────────────────────────────┐
│ Social post searches only you need are paused                 │
│ Gmail stopped sending on Dec 7. Reconnect it, or mark a post. │
│                     [ Reconnect Gmail ] [ Resume post searches ]│
└───────────────────────────────────────────────────────────────┘
```

The copy above is a draft; the builder keeps the existing card's layout.

## Constraints

- The Prisma contract is the only schema source; one migration; advance `refs/db.json` and
  re-list invariants; regenerate `database.types.ts`.
- The pause query stays one SQL definition shared by collection, the posts budget and
  `GET /searches`.
- Web UI follows `apps/web/DESIGN.md`.
- Plan after PR #184 merges: it rewrites the same query.

## Delivery

Two PRs, in order: (1) engine, database, client and the per-scope notices on Job board and
Social posts; (2) the Indeed tab with its notice. The notices ride with PR 1 because the API's
new shape breaks the old notice _(plan, 2026-12-01; was three PRs)_.

## Left to the builder

- Whether `pausedUsersCte` becomes `pausedScopesCte` or keeps its name with a scope column.
- The engine client's new types and the web action's signature.
- Tests: a waiting board match plus a fresh decision on an Indeed-only job (Indeed runs,
  board pauses); a shared job's decision keeps both running; posts with Gmail sending (runs
  with no activity), with Gmail expired and no activity (pauses with no waiting role), with
  no Gmail row and with sending paused (today's rule); a connected Gmail with `sendingSince`
  null counts as sending; a decision on a Junk post keeps posts running; a profile edit keeps
  all three running; Resume per scope; deploy-day copy; a shared builder whose
  owners are paused in different scopes; Greenhouse and Ashby never paused.

## Amended 2026-12-12

The pause rule here is replaced by [2026-12-12 pause after ticks](2026-12-12-pause-after-ticks-design.md): a scope pauses after new matches plus N clean weekday collection ticks with no activity, and `SEARCH_PAUSE_AFTER_HOURS` is removed.
