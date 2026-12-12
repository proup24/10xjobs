# Decisive activity signals

Date: 2026-12-01. Status: approved by the owner 2026-12-01. Amends [2026-11-24 activity signals](2026-11-24-activity-signals-design.md) and [2026-11-23 paused searches](2026-11-23-paused-searches-design.md).

## Why

A user's searches pause when a qualified match has waited 24 hours (`SEARCH_PAUSE_AFTER_HOURS`, default 24) with no activity. Activity is meant to show that the user still wants their searches. A job view doesn't show that _(owner, 2026-12-01)_. On dev, one user had opened 54 qualified matches since 11-21 without making a single decision, and views kept 36 paid job board searches running. This reverses the 11-24 owner decision that viewing counts.

## Goals

- Only acts that say "keep searching" keep searches running: deciding a job, choosing on a review, pressing Resume, publishing a profile, or turning a search switch on.
- A webhook receiver keeps its user active only by reporting feedback, not by pinging _(owner: feedback will be required)_.
- The rule stays defined in one place, `pausedUsersCte`, and waking still follows from it.

## Non-goals

- Changing the 24-hour span, the waiting-match condition, or how builders pause and wake.
- Removing `job_views` (it still drives the "Viewed" mark) or the ping call (receivers can still use it to test their setup).
- New notices or emails about pausing.

## Approaches

1. **Change the one definition (picked).** Edit `pausedUsersCte` and its mirror in `userState`. Small, and waking, the notice and the admin posts-budget report all follow from it.
2. Keep views but require several, or a shorter window. Rejected: it still counts browsing, which is what this removes.
3. A setting per signal. Rejected: configuration for a rule that is now decided.

## Design

The signals in `(at − hours, at]`, in `pausedUsersCte` (`apps/xjobs/src/modules/activity/activity.sql.ts`):

| Signal                                                                | Source                                                                           | Change                                                                                                                      |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A decision of any status, from any source (`app`, `email`, `webhook`) | `job_decisions."decidedAt"`                                                      | kept                                                                                                                        |
| A review choice                                                       | `match_reviews."createdAt"`                                                      | kept                                                                                                                        |
| Resume                                                                | `users."searchesResumedAt"`                                                      | kept                                                                                                                        |
| Publishing a profile                                                  | published `profiles."publishedAt"`                                               | kept                                                                                                                        |
| Turning a search switch on                                            | published `profiles."boardSearchOnAt"`, `"postSearchOnAt"`, `"indeedSearchOnAt"` | **added** _(my call: as explicit as Resume; without it, switching a search back on while paused runs nothing until Resume)_ |
| A job view                                                            | `job_views."viewedAt"`                                                           | **removed** _(owner)_                                                                                                       |
| A signed webhook callback                                             | `webhook_callbacks."receivedAt"`                                                 | **removed** _(owner)_. A callback with feedback still counts through the decision it writes.                                |

- `userState`'s `lastActiveAt` (`apps/xjobs/src/modules/activity/activity.repository.ts`) uses the same list, so the notice's "No activity since …" never shows a date that didn't count.
- A callback answered `already_decided` writes nothing and so doesn't count _(my call: the earlier decision already counted when it was made)_.
- The Matches notice already says "Mark a job, or resume now" and stays as it is.

## Docs

- `docs/webhooks.md`: a ping and an `invalid` body no longer count as activity. Only `saved` feedback keeps searches running.
- A dated amendment note at the end of the two earlier specs, pointing here.
- A roadmap entry for this change.

## Rollout

- No grace period _(my call, owner agreed 2026-12-01)_. On the first collection tick after the engine deploys, a user whose only recent activity is views or pings pauses. On dev that is one user's 36 job board searches. They see the notice on Matches and can resume or mark a job.
- After deploy, check on dev: that user's job board builders have `pausedAt` set and harvestapi runs drop. Then, after a Resume or a decision, they wake on the next tick.

## Left to the builder

- Spec cases in `activity.postgres.spec.ts`: a view alone and a bare callback alone no longer keep a user active, and each switch turn-on inside, at the edge of, and outside the window does. Also the wake case after a switch turn-on.
- Whether the switch columns are read in one `GREATEST` or three clauses.

## Amended 2026-12-12

The pause rule here is replaced by [2026-12-12 pause after ticks](2026-12-12-pause-after-ticks-design.md): a scope pauses after new matches plus N clean weekday collection ticks with no activity, and `SEARCH_PAUSE_AFTER_HOURS` is removed.
