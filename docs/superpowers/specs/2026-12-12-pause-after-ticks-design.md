# Pause only after the engine did its part

Date: 2026-12-12. Status: draft, for the owner's approval. Amends [2026-12-01 decisive activity signals](2026-12-01-decisive-activity-signals-design.md), [2026-12-01 paused per list](2026-12-01-paused-per-list-design.md) and [2026-11-23 paused searches](2026-11-23-paused-searches-design.md).

## Why

The owner's own searches keep pausing during quiet periods they didn't cause. Today (phase 3 slice 14) a scope (job board, Indeed, posts) pauses when one qualified match has waited undecided for `SEARCH_PAUSE_AFTER_HOURS` (24) with no activity signal in that window. A single stale match is enough: often a bad match, or a leftover from a collection outage. Once paused, nothing new arrives, so it stays off until Resume.

A pause is meant to say "the engine kept bringing you matches and you stopped answering". It should never fire because the engine itself was down, refused (Apify limit), out of budget, or quiet over a weekend. On dev, every posts run has failed since 2026-12-10 10:00 and every job board run since 12-10 14:00; under today's rule such outages still pause scopes.

## Goals

- A scope pauses only when it delivered new matches, then collected successfully for 48 hours of its weekday schedule, and the user gave no activity signal in that span _(owner, 2026-12-12)_.
- Outages, refusals, budget stops, caps, shutdowns and weekends never move a user closer to a pause.
- The rule stays defined in one place, `pausedScopesCte`, and collection, the searches page and the admin posts budget report keep reading it.

## Non-goals

- Changing what counts as an activity signal (slice 14's list stays).
- Changing Resume, the wake on activity, how builders are marked paused and woken, or Greenhouse/Ashby never pausing _(owner)_.
- A warning or countdown before a pause _(owner: "no need for warning")_.
- Pause emails or other notices.

## Anti-goals

- A pause during or right after an outage the user didn't cause.
- Pausing a user who got no new matches (nothing to answer).
- A second definition of "paused" outside `pausedScopesCte`.

## The rule _(owner, 2026-12-12)_

A user's scope `s` (`board`, `indeed`, `posts`) is paused at `at` when all of these hold:

1. **New matches.** Let `lastSignal` be the latest of the scope's activity signals at or before `at` (null when none). The scope has delivered at least one _new match_ to the user since `lastSignal`. No new match → never paused. `clockStart` = the earliest new match's `job_matches."decidedAt"`.
2. **N successful ticks.** At least `N(s)` _successful ticks_ of the scope for this user have a tick time in `(clockStart, at]`.
3. **No signal** in `(clockStart, at]`. This follows from 1 (`clockStart > lastSignal`) and is stated for clarity.

Unchanged around it:

- Posts while Gmail is `sending`: never paused.
- Resume, decisions, review choices, publish and switch turn-on are the signals (slice 14), with the same sources as `scope_signals` today.
- `pausedBuildersCte`, the mark-and-wake in `CollectionService.runnableBuilders`, and the fail-open path are unchanged.

### New match

A row of `job_matches` that is, at `at`, all of:

- `outcome = 'qualified'`, of a published profile of the user whose switch for `s` is on, and `profile_sees_job` holds;
- in scope: `job_switch_first_seen(job, s)` is not null;
- `kind IN ('job', 'post_role')`; a post role counts only when Matches shows it: `post_list_place(user, job, rescued) = 'matches'` (Held list, `20261210T0900_held_list`), and not when its only reason to be there is a live rescue (the user's own act). _Answered by the owner's rule ("delivered to the user's list"):_ today's `post_email_pending` test predates the Held list and counts roles that sit in Held or Disqualified, so a pause could cite matches the user can't see in Matches; `post_list_place` reads stored facts only, so it is also cheap enough to run over every undecided role since the last signal;
- undecided: no `job_decisions` row for (user, job);
- `decidedAt > lastSignal` (or any `decidedAt` when there is no signal) and `decidedAt <= at`.

_My call:_ unlike today's waiting rule, it does **not** require the job to still be active, seen in the last 7 days or open. The rule asks whether matches were _delivered_, and a paused scope stops seeing its jobs: with the 7-day filter, every pause would lift itself after about a week without the user doing anything (today's rule already has this quirk). Dropping the filters makes a pause hold until a signal, as the owner described.

### Successful tick

A tick is one `CollectionService.collect(channel)` call; its tick time is its `until`. For the user's scope `s`, a tick counts when all hold:

- its channel is the scope's counted channel: `LINKEDIN_JOB_BOARD` for `board`, `INDEED` for `indeed`, `LINKEDIN_POSTS` for `posts`. _My call:_ the two trial job board actors don't count (off, on their own hourly schedule, broken on LinkedIn's new search);
- its tick time falls on a weekday (Monday to Friday) in `Africa/Casablanca` _(owner: weekend ticks never count, though posts still collect on weekends)_;
- the tick planned at least one of the user's builders of that channel (a builder linked to one of the user's published profiles), and **every** such planned builder finished cleanly _(owner, 2026-12-12: option A)_.

A builder **finished cleanly** in a tick when it was a member of a run that was stored, not capped, and not marked failed by the all-empty rule. It did not finish cleanly when its segment failed, was skipped, was deferred (budget, shutdown), its run was capped, it was dropped from its run because another claim held it, or the tick threw (input-form rejection, all-empty) before finishing. A builder dropped because its cursor already covered the window counts as finished (nothing was left to search; _my call_).

A run that was stored but returned nothing for this user still counts: the engine searched _(owner)_.

### N per scope

`N(s)` = the number of times the counted channel's cron schedule fires in 48 hours of weekdays: derived from `channelJobsConfig[channel].schedule` by counting firings from a Monday 00:00 to the Wednesday 00:00 after it, in the schedule's timezone. On `main` today: job board 6 (10, 14, 18 Morocco time), Indeed 6 (same; the owner's brief said 10, from the older every-3-hours schedule), posts 48 (hourly).

Posts keeps 48 though its daily budget usually ends collection before midnight (16–20 of 24 ticks ran on 2026-12-08 and 12-09 on dev), so a posts pause takes about 3 weekdays _(owner, 2026-12-12: a budget stop is the engine not doing its part)_. Not a bug in the rollout checks.

_My call, owner agreed:_ derived, not configured, so a schedule change can't leave a stale number. `SEARCH_PAUSE_AFTER_HOURS` is removed (validation, `.env.example`, docs, the hosted `.env` note).

## Approaches

1. **A tick log (picked by the owner).** At the end of every tick, collection writes one row: channel, tick time, the builders it planned and those that finished cleanly. The rule counts ticks from it in SQL, inside `pausedScopesCte`.
2. Read success from builder cursors (`coveredUntil`). Rejected: a cursor holds only current state, not a history of past ticks, so it can't count six of them.
3. A running per-user counter, bumped by collection and reset by signals. Rejected: splits the rule between code and data, and a missed reset or double count stays wrong for good.

## Design

### Data

A new engine-only table (RLS on, no policies), in `libs/database/src/contract/contract.prisma`:

```
model CollectionTick {
  id              Uuid                 @id @onCreate(uuid(7))
  channel         Channel
  tickAt          TimestamptzJsDate(3)   // the tick's `until`
  plannedQueryIds Uuid[]                 // runnable builders this tick planned
  doneQueryIds    Uuid[]                 // those that finished cleanly
  finishedAt      TimestamptzJsDate(3)
  @@unique([channel, tickAt])
  @@index([channel, tickAt])
  @@map("collection_ticks")
  @@rls
}
```

- Written once per `collect()` call, in a `finally`, for every channel in a scope (trials included, for history; only counted channels are read). A tick that throws writes the row with what had finished cleanly before the throw (empty `doneQueryIds` for the all-empty and input-form failures, as those runs are failed). A write failure is logged and does not fail the tick _(my call: losing one row only delays a pause)_.
- No retention _(my call)_: about 300 rows a week, and trimming would lift long-held pauses on its own.
- Migration per the repo's recipe (advance `app/refs/db.json`, regenerate `database.types.ts`).
- No backfill. On deploy the table is empty, so no scope pauses until it has `N` successful ticks after a new match: at least two weekdays for every scope. Builders paused today wake on the first tick after deploy _(my call: the old pauses were made by the rule this replaces)_.

### `pausedScopesCte`

Signature becomes `pausedScopesCte(raw, at, ticks: Record<SearchScope, number>)`. It keeps defining `search_scopes`, `scope_signals` and `gmail_states`, and adds:

- `last_signals ("userId", scope, at)`: max signal at or before `at`;
- `new_matches ("userId", scope, "clockStart", count)`: per the definition above;
- `user_ticks ("userId", scope, n)`: counted ticks in `(clockStart, at]`, weekday in Casablanca, where the user's planned builders of the counted channel are non-empty and all in `doneQueryIds`. "The user's builders" is read at `at` from `profile_query_search_builders` of their published profiles _(my call: links barely change, and a profile edit is a signal anyway)_.

`paused_scopes` = posts not Gmail-sending, and `new_matches` exists, and `user_ticks.n >= ticks[scope]`. The expired-Gmail shortcut (pause on signals alone) is removed _(proposed to the owner, not objected to)_: with expired Gmail, posts follow the same rule.

`ActivityRepository.pausedBuilderIds` and `userStates` take the `ticks` map instead of `hours`. A small helper (e.g. `pauseTicks()` next to `channelJobsConfig`) computes it once; `CollectionService`, `SearchesController` and `PostsBudgetService` use it.

### Searches API

`GET /me/searches` and `POST /me/searches/resume` add, per scope:

- `newMatches: number`: count of new matches (0 when none);
- `newMatchesSince: string | null`: `clockStart`;
- `ticks: number`: successful ticks counted since then.

`lastActiveAt` stays. The DTO and the web client types follow.

### Web notice

Only when a scope is paused, as today; no warning line while running _(owner)_. The description changes from "No activity since {date}. Mark a job, or resume now." to:

```
LinkedIn job board searches only you need are paused
7 new matches since 9 Dec, and no activity over the 6 searches since.
Mark a job, or resume now.                               [Resume job board searches]
```

- "match" / "matches" by count; the noun stays "job" or "post" in "Mark a …".
- The posts Gmail notes (expired → reconnect, paused → sending settings) stay as they are and still replace the description.
- Built from `components/ui` and theme tokens per `apps/web/DESIGN.md`.

## Rollout

1. Merge and deploy; the migration applies on dev.
2. First ticks: `collection_ticks` gets one row per tick per channel, with `doneQueryIds` empty while Apify refuses runs. Builders paused under the old rule wake.
3. Once collection is healthy: after a new match and 6 clean weekday job board ticks (2 weekdays) with no activity, that user's job board builders pause; the notice shows the counts. Then a decision wakes them on the next tick.

## Docs

- Roadmap entry under phase 3 (follow-up to slice 14), and dated amendment notes at the end of the three amended specs.
- `CLAUDE.md` and `.env.example`: drop `SEARCH_PAUSE_AFTER_HOURS`.

## Left to the builder

- How to count cron firings (`cron-parser` is already in the tree through BullMQ, or a small counter over the patterns used).
- Exactly where in `collectSegment` / `collect` each builder's clean finish is recorded (stored, uncapped runs including halves; the all-empty rule's failed runs removed).
- Postgres spec cases in `activity.postgres.spec.ts` (plus: a post role in Held or Disqualified is not a new match): no new match never pauses; N−1 vs N ticks; a failed, capped, deferred or weekend tick doesn't count; one of the user's builders failing spoils the tick; a signal resets the clock; Gmail sending never pauses posts; expired Gmail follows the rule; a closed job's match still holds the pause.
- Indexes if `EXPLAIN` on dev asks for them.
