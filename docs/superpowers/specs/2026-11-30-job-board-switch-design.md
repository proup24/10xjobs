# LinkedIn job board switch, and one meaning for every channel switch

## Intent

Every channel costs money to collect, and today the LinkedIn job board is the one a profile can't turn off: its searches come with every published profile. A user who doesn't want LinkedIn job board jobs, for cost or for quality (LinkedIn has ignored the remote and seniority filters since about 2026-11-18), should not pay for them. Today that user is the owner; later it is every user _(user)_.

Building the board switch showed the two existing switches mean different things. Turning posts off stops the searches **and** stops the matcher deciding post roles for the profile (its rows are deleted). Turning Indeed off stops the searches only; Indeed jobs found by other profiles' searches still match. The owner decided every channel works the same way _(user)_:

- **A switch decides what the profile searches for, and what its views show.** It does not decide what the matcher decides: every matchable job is decided for every published profile, whatever its switches.
- **Off hides that channel's matches** in the web app. **On shows them again at once**, including those from other users' searches, and the profile's own searches start.
- **Revealed matches never act.** A qualified match sends an email (posts, slice 05) or fires a webhook only for a job first seen while that channel was on for the profile _(user)_. Turning posts on must not email a week of post authors in one burst (the spam anti-goal).

## Goals

- A per-profile "Search the LinkedIn job board" switch in preferences, on by default for existing and new profiles _(my call: nothing changes for anyone at deploy)_. It is shown first, above posts and Indeed.
- Turning it off detaches the profile's board builders: the main actor (`LINKEDIN_JOB_BOARD`) and both trial actors (`LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY`) together _(my call)_. Turning it on attaches them. Publish, search sync, `db:regenerate` and `db:publish-drafts` build board recipes only when it is on.
- The matcher decides post roles for every published profile, as it already does listings. The sweep no longer deletes role rows of a profile with post search off.
- Every web view that reads matches hides a match when no channel that found its job is on for the profile.
- Email and webhook rows are created only for a job first seen at or after the moment the profile last turned on a channel that found it.
- A profile may have every switch off _(my call)_. Its page says it has no searches; its views stay empty until a switch is on.

## Non-goals

- Paid plans, per-user spend shares or charging per channel. This slice only makes the choice possible.
- Greenhouse and Ashby: they are not in `ACTIVE_CHANNELS` and get no switch.
- A switch in guided setup: preferences only, as for posts and Indeed.
- A separate switch per LinkedIn actor: the trials stay a maintainer tool behind `COLLECTION_TRIAL_CHANNELS`.

## Anti-goals

- A user with a channel off still sends an email or gets a webhook for that channel's jobs.
- Turning a channel on sends a burst of emails or webhooks for its backlog.
- A job found by two channels disappears because one of them is off.
- Deploy changes anyone's searches, matches, emails or webhooks (except Indeed-only matches of profiles with Indeed off, see Storage).

## Approaches

**What "off" means** _(user picked A, for all channels)_:

- A. Off stops the profile's searches only; the matcher decides everything. Picked, with the views hiding matches of channels that are off, as the owner added.
- B. Off also stops the matcher deciding that channel's jobs for the profile (posts today). Not taken: turning on would wait for the sweep's backfill, and the two switches would keep meaning different things.

**How the switches are stored** _(user picked 1)_:

1. One flag column per channel plus a "turned on at" timestamp per switch. Picked: it fits the switch registry, the swap guard, the publish `CASE` and the trigger exclusions as they are; the migration only adds columns.
2. A `profile_channels` table (profile, channel, on, turned on at). Not taken: it moves live post and Indeed data, needs RLS, a join in the swap's transaction check, and a heavier migration near `prisma db migrate`'s heap limit (#124), as the Indeed switch spec found with two channels.

## Design

### Storage

New columns on `profiles`, written only by the engine (no user column grant), like `postSearch`:

- `boardSearch boolean NOT NULL DEFAULT true`.
- `boardSearchOnAt`, `postSearchOnAt`, `indeedSearchOnAt`: `timestamptz(3)`, nullable. Set to `now()` by the engine whenever the switch goes from off to on, and at publish for each switch on at that moment. Never cleared when the switch goes off; null while it has never been on.
- Backfill at migration: `boardSearchOnAt = "createdAt"` for every profile; `postSearchOnAt` and `indeedSearchOnAt` = `"createdAt"` where that switch is on. This keeps today's email and webhook behavior: an existing profile's live channels act on everything they act on now _(my call)_.
- **Indeed off today.** A profile with Indeed off loses its Indeed-only matches from its views at deploy, and its Indeed-only webhooks stop (`indeedSearchOnAt` stays null). That is the rule itself, not a side effect. On 2026-11-30 dev has two such published profiles with no Indeed-only qualified match, so no one sees a change. This is the one exception to "deploy changes nothing".
- All four columns join both exclusion arrays of `bump_profile_match_version` (latest definition in `20261124T1043_profile_indeed_search`, or later if the builder finds one), so flipping a switch neither rematches the profile nor resumes its paused searches.
- The usual migration steps: advance the ref hash in `app/refs/db.json` and regenerate `database.types.ts` (CI diffs it). If `prisma db migrate` hits its heap limit, split the migration.

### Switch registry (`queries/switches.ts`)

- A third entry, first in the list: `key: 'board'`, `column: 'boardSearch'`, `available: true`, `recipes` = today's board expansion (`QuerySearchService.expand`, the `ACTIVE_CHANNELS` combinations).
- `channel: Channel | null` becomes `channels: readonly Channel[]`: the board's are the main and trial actors, posts' `[LINKEDIN_POSTS]`, Indeed's `[INDEED]`. Detach releases every channel of the switch; the repository's `detachChannel` takes the list or is called per channel, the builder's choice.
- `recipesFor` no longer adds board recipes unconditionally: every recipe comes from a switch in effect. "No flags means board recipes only" goes; callers always pass flags.
- `switchFlags`, `SwitchFlags`, the swap's early check and final `UPDATE … WHERE` in `queries.repository.ts`, the publish `CASE` in `profiles.repository.ts`, the fakes in `queries/testing/fakes.ts` and `users/testing/fakes.ts`, and the DTO's enum all gain `boardSearch` (the registry comment lists them).
- `setSearchSwitch` sets the switch's `…OnAt` in the same write when it goes from off to on. Publish sets it for each switch on at that moment, so a draft that had a switch on gets its time at publish, not when the flag was set.

### Matcher

- `TAKES_PART` becomes every published profile for every matchable job: listings and post roles alike. The sweep's deletion of a role job's rows for a profile with post search off goes, and so does the matcher service's `postSearch` filter on profiles for role jobs.
- The matcher only applies rules (no LLM call per profile), so deciding post roles for every profile adds database work only. Deploy needs one `db:rematch` (or the sweep's backfill) to give post roles rows for profiles with post search off; the builder decides whether a `MATCHER_VERSION` bump is needed or the sweep's missing-row backfill covers it.
- The matcher README's scope paragraph is rewritten to match.

### Which channels found a job

A job's channels are the channels of its raw items (`normalized_job_sources` → `raw_items.channel`); a post role's is its post's (`LINKEDIN_POSTS`). A profile **sees** a match when at least one of its job's channels belongs to a switch that is on for the profile. One SQL helper defines it for the views, the email gate and the webhook gate _(my call: one definition, as the matcher has one for matchable jobs)_. The board's three channels count as one.

### Emails and webhooks

- **The gate.** A match may act for a profile when the job has a channel whose switch is on for the profile and that channel first saw the job (its earliest raw item of that channel, `raw_items.firstSeenAt`) at or after that switch's `…OnAt` _(my call: the channel's own first sighting, not the job's `firstSeenAt`, so a job already known to another channel still acts for a channel just turned on)_.
- `email_enqueue_match`, `webhook_enqueue_match`, the review trigger's webhook path and `email_settle_webhook` (latest definitions in `20261130T0246_email_queue` and earlier webhook migrations) all apply the gate. Their existing gates stay, including `post_webhooks_since()`.
- **Which profile emails.** `email_profile_for` (shared by the enqueue, `post_email_block` rule 2 and settle) considers only profiles the gate lets act _(my call)_. A user with several profiles emails from the first one in `profileOrder` that has posts on and passes the gate, never from a profile with posts off.
- **Switched off while queued.** `post_email_block` re-checks the gate before every send attempt, so a pending or held email for a profile whose switch went off is skipped, like today's `not_qualified` when the row was deleted. Webhook deliveries still pending are re-checked the same way before sending _(my call: from the anti-goal; turning posts off today already stops queued emails, through the deleted rows)_.
- A hand send on a rescued post, and its `post.applied` webhook, are the user's own act and are not gated _(my call)_.
- **Accepted gap** _(my call)_: a job already decided and qualified that later gains a source from a channel that is on (for example, found by Indeed while Indeed was off, then by the board) does not fire then: nothing re-decides an unchanged row. The match still shows in the views. Re-firing on a new source is its own slice if it matters.

### Web app

- Every reader of `job_matches` hides matches the profile doesn't see: the matches page (`match_details`), review, rejected, the posts page, the home page counts, and the job details page. The builder lists them from the code; `match_details` gains the filter in SQL rather than each page filtering after the fact _(my call)_.
- **Applications are not hidden** _(my call)_: a job the user applied to or decided on stays there whatever its switches.
- The posts page's "post search is off" state stays as it is; the matches page gets the same kind of state when the board and Indeed are both off.
- `search-switch.tsx` gains copy for `board`: "Search the LinkedIn job board" and a one-line description in the style of the other two. The "no searches" notice that posts has extends to a profile with every switch off.
- `lib/preferences/profiles.ts` reads `boardSearch` (and `indeedSearch`) next to `postSearch`.

### Rollout check on dev

1. After deploy: every profile has `boardSearch = true`; the owner's builders and per-tick run counts are unchanged.
2. Post roles have rows for profiles with post search off; no email or webhook row was created for them.
3. On a test profile, turn the board off: its LinkedIn builders are released (main and trials), its matches page shows only Indeed jobs and jobs also found by Indeed, and no LinkedIn webhook arrives after the next tick.
4. Turn it back on: the LinkedIn matches show at once, no webhook fires for them, and a LinkedIn job first seen after that does fire one.
5. Same for posts: turning it on shows old post matches and sends no email for them.

### Order

The gates must be live on dev before the matcher decides post roles for profiles with posts off: once it does, each new qualified row calls `email_enqueue_match` and `webhook_enqueue_match` in the same transaction (`matcher.repository.ts`), and without the gate that emails post authors for profiles with posts off. They ship in one PR, or the matcher PR waits until the gate migration is applied on dev _(my call: from the anti-goal)_.

## Left to the builder

- The PR split within the order above, and whether the gate helper is a SQL function or a shared SQL fragment.
- Whether `detachChannel` takes a list or is called per channel.
- The exact board description copy.
- Whether the rematch on deploy is a `MATCHER_VERSION` bump or the sweep's backfill.
- Roadmap placement (likely a platform slice) and the roadmap entry.
