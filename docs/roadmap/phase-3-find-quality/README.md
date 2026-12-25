# Phase 3: Find quality

Date: 2026-11-11
Status: draft

## Intent

Phase 2 made the pipeline run end to end. The first real results were poor:

- 60 jobs were decided for the one published profile on `10xjobs-dev`. All 60 were Moroccan, because the backlog stalled.
- 2 of the 3 matches were jobs the profile doesn't want. They qualified because a dropped fact counts as `unknown`, and `unknown` never rejects.
- Some details shown were wrong, for example "Worldwide" on a Casablanca job.

This phase fixes harvest, enrichment and matching so that the jobs that reach a user are the right ones, with correct details. It follows the anti-goals: don't miss the right jobs, and don't let the wrong ones through.

## How this folder works

Same as Phases 1 and 2: each slice is a short brief covering the problem, the open questions and a suggested path. When a slice's turn comes, it gets its own brainstorm and spec in `docs/superpowers/specs/`, then a plan and PRs.

## Slices

| #   | Slice                                                                          | Area    | Status                                                                                |
| --- | ------------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------- |
| 01  | [LinkedIn source data](01-linkedin-source-data.md)                             | Harvest | Done (PR 52)                                                                          |
| 02  | [Listing facts](02-listing-facts.md)                                           | Enrich  | Done (PRs 53–60)                                                                      |
| 02b | [Models on Claude](02b-claude-models.md) (interim)                             | Enrich  | Done (PRs 62–65)                                                                      |
| 03  | [Processor quality](03-processor-quality.md)                                   | Enrich  | Built (PRs 150, 151, 154, 155, 156, 164); dev checks in 13; open: max-turns fix, cost |
| 04  | [Search precision](04-search-precision.md)                                     | Harvest | Done (PRs 66–70)                                                                      |
| 05  | [Posting language for close languages](05-posting-language-close-languages.md) | Enrich  | Done (PR 84)                                                                          |
| 06  | [One job per apply link](06-one-job-per-apply-link.md)                         | Harvest | Done (PR 86)                                                                          |
| 07  | [Trial LinkedIn actors](07-trial-linkedin-actors.md)                           | Harvest | Built (PRs 94, 95, 96); cheap_scraper off since 2026-11-18; which actor stays is open |
| 08  | [Seniority to LinkedIn level, and paid repeats](08-seniority-levels.md)        | Harvest | Done (PRs 99, 125); split-check later in the week                                     |
| 09  | [Non-remote jobs from remote searches](09-non-remote-leak.md)                  | Match   | Done (PRs 101, 103, 105, 106, 136); check 3 open, see 11                              |
| 10  | [Search yield](10-search-yield.md)                                             | Harvest | Findings; not yet discussed                                                           |
| 11  | [Monday checks](11-monday-checks.md)                                           | Ops     | Checks run 2026-11-24; slice 09 check 3 open                                          |
| 12  | [Activity signals for paused searches](12-activity-signals.md)                 | Harvest | Built (PRs 133, 141); verified on dev 2026-11-26                                      |
| 13  | [Slice 03 rollout checks](13-slice-03-rollout-checks.md)                       | Ops     | Planned; first weekday after the deploys                                              |
| 14  | [Decisive activity signals](14-decisive-activity-signals.md)                   | Harvest | Built (PR 184); pause verified on dev 2026-12-01, wake check open                     |
| 15  | [Paused searches per channel](15-paused-per-channel.md)                        | Harvest | Built                                                                                 |
| 16  | [Thursday checks](16-thursday-checks.md)                                       | Ops     | Planned for 2026-12-03                                                                |
| 17  | [Post send fit](17-post-send-fit.md)                                           | Match   | Built (2026-12-04); dev checks after deploy                                           |
| 18  | [Where you can work from](18-where-you-can-work-from.md)                       | Match   | Idea; brainstorm with 20                                                              |
| 19  | [Engagement and commitment](19-engagement-and-commitment.md)                   | Match   | Idea                                                                                  |
| 20  | [Fit tiers](20-fit-tiers.md)                                                   | Match   | Idea; brainstorm with 18                                                              |
| 21  | [Post location inference](21-post-location-inference.md)                       | Enrich  | Building                                                                              |
| 22  | [Company dismissals](22-company-dismissals.md)                                 | Match   | Data look first                                                                       |
| 23  | [Dismissal report](23-dismissal-report.md)                                     | Ops     | Idea                                                                                  |
| 24  | [Pause after ticks](24-pause-after-ticks.md)                                   | Harvest | Building                                                                              |
| 25  | [Stack reading](25-stack-reading.md)                                           | Enrich  | Built (PRs 254, 255); checks in 26                                                    |
| 26  | [Rollout checks, week of 12-15](26-friday-rollout-checks.md)                   | Ops     | Part 1 done 2026-12-20; part 2 waits for Apify (collection down since 12-17)          |
| 27  | [Monday checks for PRs 266, 267 and 269](27-listing-facts-wrapper-checks.md)   | Ops     | Planned for Monday 2026-12-21                                                         |
| 28  | [Match sweep disk IO](28-match-sweep-disk-io.md)                               | Ops     | PR 1 live on dev, rollout checks pending                                              |
| 29  | [Pending rollout checks](29-pending-rollout-checks.md)                         | Ops     | Ready to spec; run after 2026-12-25                                                   |

## Follow-ups from slice 02

Small items the slice 02 reviews left open. None of them blocks slice 03.

- **Places.**
  - The resolver passes an unmapped LinkedIn region code through when it equals one of our region codes. The spec says an unknown code gives no place.
  - `db:vocab cities alias` doesn't check whether another city already has that spelling.
  - `db:places` skips rows that carry only a city.
- **Matching.**
  - The "closed" check uses the engine's clock, while the sweep uses the database's `now()`. Clock skew causes repeated rebuilds.
  - There is no end-to-end sweep test.
  - `bumpCountryJobs`'s description-place branch is unindexed.
- **Review list.**
  - A decision on rule A, then on rule B, then back to A on the same outcome brings the old A decision back. Two code comments say it doesn't.
  - A user calling PostgREST directly can set `match_reviews."createdAt"`, and can insert `fact_reports` with arbitrary copied values and no length limits.
- **Web.**
  - The matches page repeats the matcher's reason sentences to show labels, with no test that catches drift.
  - Work-authorization kinds (`work-permit`) and the salary rule's currency still show as raw codes.
