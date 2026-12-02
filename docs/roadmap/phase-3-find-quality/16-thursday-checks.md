# 16: Thursday checks

Date: 2026-12-02
Status: planned for Thursday 2026-12-03, on `10xjobs-dev`

## Why

On 2026-12-02 the owner reworked his fullstack profile and added an AI Engineer profile. The AI search terms from [PR 193](https://github.com/proup24/10xjobs/pull/193) (`langfuse`, `aws bedrock` / `amazon bedrock`, `llmops`, recipe v16) went live the same day. Until now only his LinkedIn post search was on, so there is no data on what the job board and Indeed bring for these profiles. On Thursday he turns the LinkedIn job board and Indeed on for both profiles, for one full weekday of collection. These checks read that day's results and look for gaps against the anti-goals: wrong jobs let through, and right jobs missed.

The owner's profiles on 2026-12-02 (setup kept outside the repo):

- **Fullstack** (`9074f82b…`): 6 years, 11 skills, post search on.
- **AI Engineer** (`575ab2e9…`): 6 years, 19 AI-focused skills, post search on.
- Both: junior to staff, remote in Europe/EMEA/UK, US, CA, LATAM, Africa, Middle East and MENA; hybrid and onsite in Morocco.
- The app has no per-skill "don't search" control: every listed skill is searched.

Schedules (Morocco is UTC+0): job board hourly 09:00 to 21:00 on weekdays; Indeed at 09, 12, 15, 18 and 21 on weekdays; posts hourly every day. Every read here is read-only, through the `supabase-dev` MCP.

## Before 09:00 (owner)

| Check                                                                                                                                                                                                                | Pass                                                                                                                        | If it fails                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Apify credit.** On 2026-12-02 Apify refused job-board runs with "You've used the $5.00 of…": the new account's one-off $5 is spent.                                                                                | Credit or a usage limit that covers a full day. Rough need: job board $1.25 to $3, Indeed under $0.10, posts up to its cap. | No data at all. Add credit, or move the checks to the first day with credit.                                                                                    |
| **Daily budgets on the hosted `.env`.** `COLLECTION_DAILY_BUDGET_USD` (job board, set to $0.01 on 2026-11-27), `COLLECTION_DAILY_BUDGET_USD_INDEED` (0.5), `COLLECTION_DAILY_BUDGET_USD_LINKEDIN_POSTS` (default 3). | Values written here for the day, high enough that no channel stops before 21:00.                                            | At $0.01 the job board stops after its first run. A budget that stops a channel early leaves the day's numbers for that channel incomplete; note the stop time. |
| **Post search cost.** The two profiles run 14 post searches an hour (fullstack 6, AI 8; 4 this morning). At about $0.023 a run (2026-12-02), that is about $7.70 a day.                                              | The posts budget is either raised, or accepted as a stop at about 10 hours, and written here.                               | Posts stop mid-day; later hours have no posts.                                                                                                                  |
| **Switches.** Job board and Indeed on for both profiles.                                                                                                                                                             | `profiles.boardSearch` and `indeedSearch` true for both, `searchesVersion` current.                                         | Turn them on in preferences.                                                                                                                                    |

## Right after switching on

| Check                                                                                                                                        | Pass                                                                                                                                                                                                 | If it fails                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Searches built.** Active builders per profile and channel (`profile_query_search_builders` joined to `query_search_builder`, not deleted). | Job board: each profile's skills packed into as few keywords as fit (319 characters, 25 terms). The AI profile likely needs two. Indeed: one search per searchable skill per market. Posts: 6 and 8. | A missing channel: the switch didn't attach builders. Read the engine log for the switch.                        |
| **Indeed search count.** The AI profile has about 14 searchable skills, so about 14 Indeed searches per market per run.                      | The count fits the Indeed budget for 5 runs.                                                                                                                                                         | Many more searches than budget: Indeed stops early. Note it; it is an input to the "don't search" control below. |

## After the first two or three ticks

| Check                                                                                                               | Pass                                                       | If it fails                                                                          |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Runs per tick and channel**, by `status` and `error`; `capped` runs; runs with `costMicroUsd` null after an hour. | Every builder ran once per tick, none failed, none capped. | Refusals: Apify credit or limit. Anything else: read the error before the next tick. |
| **Spend per channel so far** against its budget.                                                                    | On course to last until 21:00.                             | Raise the budget, or note the expected stop time.                                    |

## After the 21:00 tick, once the processor backlog has drained

### A. Collection

- Rows and new jobs per channel, and cost per new job.
- Overlap: jobs seen on more than one channel, and jobs only one channel found.
- Per profile: new jobs from that profile's own searches, against jobs it got from other users' searches.

### B. Processing

- Jobs still `pending` at the end of the day, failures by error, and listings skipped by the prefilter.

### C. Matching, per profile

- Qualified, review and rejected, with the first failing rule. Review must stay the exception (`db:match-shares -- --days 1`).
- Qualified per channel: which channel brought the jobs worth applying to.

### D. Quality: are the qualified jobs right?

- Up to 20 qualified jobs per profile, listed with title, company, place, arrangement and stack score. The owner marks each one as right or wrong. For each wrong one, name the check that should have caught it.

### E. Gaps: right jobs missed

1. **Role labels.** AI-titled jobs that the AI profile rejected only on role (labelled backend, fullstack, ml or platform), with the rest of their checks passing. This is the evidence for or against accepting nearby role labels (deferred on 2026-12-02).
2. **Stack.** On the AI profile, the requirements most often uncovered in stack failures, and whether they are skills he has but didn't list, or tags still only proposed (`db:vocab`).
3. **Location.** Remote-in-one-country jobs qualified through a region, and hybrid or onsite jobs still getting through as remote.
4. **Search terms.** Per searched technology: new jobs, and qualified jobs it alone found. A term with none is a candidate to drop (`db:spellings` runs on 2026-12-09 for a full week).
5. **Seniority and years.** Rejections on years asked against the profile's 6.

## Decisions this feeds (owner)

- Drop LATAM, and keep or drop the US (pending since 2026-12-02).
- Create the LLMOps profile (`platform_engineer`, AI skills), or not.
- A per-skill "match only, don't search" control, sized by the posts and Indeed search counts above.
- Accepting nearby role labels on AI profiles (gap 1).
- Keep or drop junior and the Africa / Middle East regions.

## Results

Written here on 2026-12-03 (or the day the checks run), with numbers under each section.
