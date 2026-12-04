# Dollar budgets only (platform 05): design

Status: approved by the owner 2026-12-04. Roadmap brief: `docs/roadmap/platform/05-dollar-budgets-only.md`.

## Intent

No daily count decides how much work the engine does; only dollar limits do. Today `POST_EXTRACTION_DAILY_CAP` (default 250, unset on the hosted engine) stops post extraction for the rest of the UTC day once 250 posts were read. On 2026-12-03 and 12-04 it was spent by 00:12 UTC on the night's backlog, so no post role qualified and no email was made for the rest of the day, while about 600 posts a day come in. At 13:17 UTC on 12-04, 602 posts from the last 24 hours waited with "Today's post extraction cap is reached". Fresh posts are the ones worth emailing, so the cap costs exactly the posts that matter.

The owner had raised `COLLECTION_DAILY_BUDGET_USD_LINKEDIN_POSTS` (Apify money to find posts) expecting more posts; the count cap on reading them stopped the work first.

## Goals

- Remove the post extraction count cap entirely.
- Posts already `pending` with the cap's error are processed again with no manual step.

## Non-goals

- A new dollar budget for processing posts (see Approaches).
- Changing `PROCESSOR_DAILY_BUDGET_USD` (stays default 0, no cap), `PROCESSOR_WEEKLY_STOP_AT`, the usage-limit pause, or the API-key move.
- Collection budgets, including `COLLECTION_DAILY_BUDGET_USD_LINKEDIN_POSTS`: already in dollars, kept.
- The email daily cap (50), the sweep batch sizes, `maxRowsPerSearch` (a per-run safety bound next to the run's charge cap, not a daily limit).
- Processing order: pending posts are already claimed newest `firstSeenAt` first.
- The 141 posts pending since before 2026-11-27: older than 7 days, they are already outside the post processing scope and are never claimed. Left as they are.

## Anti-goals

- Posts still starving after a busy night: nothing but a pause or a set dollar budget may stop them.
- A post stopped by a pause or budget being lost or burning an attempt: it must still go back to `pending` with its attempt given back.

## Approaches

- **A. No new limit (picked by the owner).** Posts are bounded by the shared `PROCESSOR_DAILY_BUDGET_USD` (0 by default, no cap) and the subscription guards. About 600 posts a day at about $0.021 is about $13 a day on the subscription estimate.
- B. A posts-only processing budget, `PROCESSOR_DAILY_BUDGET_USD_POSTS`, default $20, so a shared cap could not be spent by listings first. Rejected: a new variable for a limit the subscription guards already cover.
- C. Split budgets for listings and posts, no shared total. Rejected: the most change for no current need.

## Design

- Remove `POST_EXTRACTION_DAILY_CAP` from `apps/xjobs/src/config/environment.validation.ts` and `ProcessorConfig.postDailyCap` (config, module wiring, `processor-eval.ts`, `processor-golden-draft.ts`, specs' fixtures).
- `ProcessorGuard`: drop `'post_cap'` from `GuardBlock`, `postCapReached()` and the `docType` branch of `check()`. Posts and listings are checked the same way (paused, over budget). Keep `postCallsToday()` for the status endpoint.
- `ProcessorService`: drop `isPostCapReached()` and the `post_cap` outcome and message. The post path keeps its pre-claim-release behaviour for `paused` and `over_budget`: back to `pending`, attempt given back.
- Process sweep (`infrastructure/jobs/steps/process/processor.ts`): list pending posts whenever it lists listings (after the pause and budget checks already there); `isPostCapReached` leaves `ProcessJobDeps`.
- Controller: drop the 429 mapping for `post_cap` (paused and over-budget mapping unchanged).
- Status endpoint: posts keep `callsToday` and `estimatedCostTodayUsd`; `dailyCap` goes.
- Tests: remove the cap specs; add or keep a spec that a post is claimed and processed with more than 250 post calls logged today, and that a paused or over-budget post still returns to `pending` with its attempt given back.
- Docs: remove the cap from the processor README, `deploy/engine/README.md` and `.env.example`; mark roadmap platform 05 as built. `CLAUDE.md` does not mention the cap and stays as is.
- A stale `POST_EXTRACTION_DAILY_CAP` left in an env file is ignored: the env schemas are plain `z.object`, which strips unknown keys.

## Rollout (dev)

1. Merge deploys the hosted engine. The 602 cap-blocked posts are plain `pending`, so the first sweep picks them up, newest first; about $13 once on the subscription.
2. Check: pending posts with the cap error drop to only the out-of-scope ones within an hour or so; on the next UTC day, posts are still processed after 00:12 UTC (`processing_attempts` with `docType = 'post'` by hour).

One PR.

## Left to the builder

- Exact spec shapes and where the "more than 250 calls" case lives.
- Whether `postCallsSince` stays in the repository only for the status endpoint (expected: yes).
