# 05: Dollar budgets only

Status: Built (PR open), 2026-12-04. Spec: [dollar budgets only](../../superpowers/specs/2026-12-04-dollar-budgets-only-design.md).

## Goal

Every daily limit on the engine's own spending is in US dollars. No daily count of jobs, posts or runs decides how much work gets done; when the money for the day is left, the work goes on.

## Why now

- The owner did not know `POST_EXTRACTION_DAILY_CAP` existed. It is unset in the hosted `.env`, so it is the default, 250 posts per UTC day.
- Dev collects about 600 posts a day. On 2026-12-03 and 2026-12-04 the processor spent the whole cap between 00:00 and 00:12 UTC on the night's backlog, then extracted no post for the rest of the day. At 13:17 UTC on 2026-12-04, 602 posts from the last 24 hours were `pending` with "Today's post extraction cap is reached".
- So no post role qualified and no email was created after 00:11 UTC, while sending was on and had nothing to send. The owner had raised a daily budget expecting more work, and the count cap stopped it first.
- Fresh posts are the ones worth emailing quickly; a count cap makes them wait up to a day.

## What exists

- `POST_EXTRACTION_DAILY_CAP` (`apps/xjobs/src/config/environment.validation.ts`, default 250, 0 pauses posts): post extractions per UTC day, counted from non-eval `processing_attempts` with `docType = 'post'`; at the cap a post goes back to `pending` (`post_cap`). Documented in the processor README, `deploy/engine/README.md` and `.env.example`.
- `PROCESSOR_DAILY_BUDGET_USD` (default 0 = no cap): the processor's dollar budget, listings and posts together. Recent `claude -p` costs: posts about $0.021 each (about $5 for 250), listings $3.50 to $12.92 a day.
- `PROCESSOR_WEEKLY_STOP_AT` (0.85): stops processing near the subscription's weekly limit; and the usage-limit pause. Both protect the owner's Claude subscription, not a budget.
- Collection is already in dollars: `COLLECTION_DAILY_BUDGET_USD` and one per channel (`…_LINKEDIN_JOB_BOARD_CHEAP`, `…_BEBITY`, `…_LINKEDIN_POSTS`, `…_INDEED`), plus each Apify run's charge cap.
- Other counts, not daily caps: `maxRowsPerSearch` 1000 per search run on the LinkedIn job-board collectors and Indeed (a full run logs that older postings that hour are lost), and the 200-per-minute batches of the processing, match, email and webhook sweeps (throughput, not volume).

## In scope

- Remove `POST_EXTRACTION_DAILY_CAP`: the guard, the `post_cap` outcome, the env variable and its docs.
- Whatever dollar limit replaces it for posts, so removing the count does not leave post processing unbounded on the subscription.
- Docs: processor README, `deploy/engine/README.md`, `.env.example`, `CLAUDE.md` if a command or variable changes.
- Posts already `pending` with the cap's error are picked up again without a manual step.

## Out of scope

- The email daily cap (50 by default): it is the user's own sending limit, kept by the owner on 2026-12-02.
- The sweep batch sizes.
- The subscription guards (`PROCESSOR_WEEKLY_STOP_AT`, the usage-limit pause) and the move to an API key (the roadmap's API-key gate).
- Collection budgets: already in dollars.

## Decisions (2026-12-04)

- No posts-only processing budget, and `PROCESSOR_DAILY_BUDGET_USD` keeps its default 0: posts are bounded by the shared budget when set and by the subscription guards (owner).
- The budget raised on 2026-12-04 was the collection one, `COLLECTION_DAILY_BUDGET_USD_LINKEDIN_POSTS` (Apify), which stays as it is.
- `maxRowsPerSearch`: out of this slice; a per-run safety bound, not a daily limit.
- Processing order: unchanged; pending posts are already claimed newest first.
- The 141 old pending posts: left alone; older than 7 days, they are outside the post processing scope and never claimed.
