# 04: Channel switches

Status: Built, both PRs open and stacked (#178, then the board switch on top of it). Rollout checks pending.

Spec: [job board switch](../../superpowers/specs/2026-11-30-job-board-switch-design.md).

## Intent

Switching a source on shows its earlier matches but never sends for them: a revealed match never emails or fires a webhook.

## Goal

A profile can turn each source on or off: the LinkedIn job board, Indeed, and posts. A source that is off sends no email or webhook, shows no matches in the views, and runs no searches for that profile. Turning it back on brings the matches back at once.

## What exists

PR 1 (#178):

- Switch on-times, plus helpers that say whether a profile sees a job and may act on it.
- Gates on emails, webhooks and the views (`match_details`, `post_details`, `job_postings`).
- The webhook claim re-checks with `profile_job_may_act`. Emailed deliveries are exempt.
- The matcher decides post roles for every profile, whatever its switches.
- Paused searches count only matches the profile sees. The Applications and webhook pages read unseen rows too.

PR 2 (stacked on PR 1):

- The board switch in the registry: the three LinkedIn board actors move together.
- Detach and attach, and publish, sync and regenerate all honor it.
- A profile may have every switch off. Sync releases its builders. Publish still needs a complete profile.
- A preferences switch ("Search the LinkedIn job board"), a "no searches" notice, and a matches page empty state when the board and Indeed are off on every published profile.

## Accepted gap

A job already decided and qualified that later gains a source from a channel that is on does not fire then. For example, Indeed finds it while Indeed is off, then the board finds it. Nothing re-decides an unchanged row. The match still shows in the views. Re-firing on a new source is its own slice if it matters.

## Follow-up

A revealed post role shows no email reason, because `not_qualified` maps to null. A distinct code such as `not_switched_on` would fix it.

## Rollout checks

After PR 1 (#178) deploys on dev:

- Every profile has `boardSearch = true` with `boardSearchOnAt`.
- Within about an hour the sweep gives post roles rows for profiles with post search off, and no `email_sends` or `webhook_deliveries` row is created for them.
- The owner's matches and posts pages are unchanged.
- Dev's two Indeed-off profiles show no change (no Indeed-only qualified match on 2026-11-30).

After PR 2 deploys on dev:

- The owner's builders and per-tick run counts are unchanged. Before deploy, record two baselines; after, rerun both and compare: the count of the owner's profile-to-builder links per channel (`select q.channel, count(*) from profile_query_search_builders l join query_search_builder q on q.id = l."queryId" where l."profileId" = '<owner profile id>' group by 1`) and the last full day's `search_segment_runs` per channel and tick (`select channel, date_trunc('hour', "startedAt") as tick, count(*) from search_segment_runs where "startedAt" >= now() - interval '1 day' group by 1, 2 order by 2, 1`).
- On a test profile, board off: its builders on the three board channels are released, matches show only Indeed (and jobs also on Indeed), and no LinkedIn webhook follows the next tick.
- A board builder shared with another profile stays active after the test profile's board-off, with its `associatedProfiles` down by one.
- Board on: LinkedIn matches are back at once with no webhook for them. A LinkedIn job first seen afterwards fires one.
- Posts on: old post matches are shown, with no email for them.
- No `db:regenerate` is needed (no recipe version bump).
- Deploy order: deploy the web app before or with the engine. An old web build rejects the `board` switch item and hides the switches section until it deploys.
