# Matcher

The matcher is the fourth stage of the pipeline (Collect → Ingest → Process → **Match**). For each processed job (a listing from the LinkedIn job board or Indeed, or a role read from a LinkedIn hiring post) it decides, for every published profile, whether the job is `qualified`, `rejected` or sent to `review`, and stores every check it ran with the values it compared. No model is called: the matcher reads the job's combined facts (`job_facts`, built by `src/modules/facts` from the extraction and the listing), which use the same codes as the profile, so matching compares codes.

Design: `docs/superpowers/specs/2026-11-08-matching-design.md`; post roles: `docs/superpowers/specs/2026-11-25-posts-qualify-design.md`.

## Flow

1. **Trigger.** When the processor finishes a job as `processed` with a current extraction (or reuses one), it enqueues the job on the `match` queue; after a post is processed, it enqueues the post's processed active role jobs. A job finished with no extraction (a closed job) is not matched. Everything else that changes a decision writes a line to `match_requests`, which the hosted match worker reads (see When it runs). So a newly published profile is backfilled at once, a few jobs at a time. A role is decided for every published profile, like a listing: the search switches gate only what is shown and sent.
2. **One job.** The worker calls `MatcherService.matchJob(jobId)`:

   | Step | Does                                                                                                                                                                                                                                                                                                                                                           |
   | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | 1    | `loadCandidate`: the matchable job's current extraction and kind, and for a role its post (below), or `not_matchable`.                                                                                                                                                                                                                                         |
   | 2    | `FactsService.build`: builds and stores the job's facts; an extraction of an old version is `not_matchable`, one that does not parse is `unreadable`, and closed facts return `closed` (rows kept).                                                                                                                                                            |
   | 3    | `listPublishedProfiles`: the published profiles; only those with a row missing or stale, unless `force`.                                                                                                                                                                                                                                                       |
   | 4    | `decide` (pure): runs every check for each profile, with no early exit, so the whole picture is stored (the checks are listed under Rules).                                                                                                                                                                                                                    |
   | 5    | `upsertMatches`: one row per `(profile, job)`, with the `factsHash` it read. Refused as `outdated` when an input changed since it was read (below). `decidedAt` moves only when the outcome changes. A qualified row first drops its user's `location` dismissal of the job when a fitting place is one the user never saw (`drop_unseen_location_dismissal`). |

An older run never overwrites a newer one. Saving facts or decisions first locks the job row (for a role's decisions, its post before it) and is refused when the job's `factsInputVersion` or extraction, or the post's extraction or author keys, are no longer the ones the run read. A decision is also refused when the stored `job_facts.factsHash` is missing or not the one the run built (a new city can change the facts without raising `factsInputVersion`), or when a stored row has a higher `profileVersion` or `eligibilityVersion`. Nothing is written then, and `matchJob` starts again on fresh inputs, at most 3 times (`MAX_RESTARTS`), after which it throws.

For a role job, `loadCandidate` also reads its post: the verdict confidence of the parent post job's current `post` extraction (a null one counts as `unsure`), the authors of the parent's `postSources` (each source's `author` and each share's `original.author`, deduplicated by their lowercased key; an author with no key is left out) and the role job's `postedAt` (the original post's date, set by the processor). `matchJob` turns `postedAt` into `ageDays` on the matcher clock at decision time (null when `postedAt` is). `listPublishedProfiles` loads each profile's user's `blocked_authors` keys (lowercased).

## Code map

- `rules/`: pure functions, one per criterion (`position.ts`, `seniority.ts`, `location.ts` with `places.ts`, `stack.ts`, `salary.ts` with `convert.ts`, `contract.ts`, `languages.ts`, `posting-language.ts`, `work-authorization.ts`, and `post.ts` for the post role checks) and `decide.ts`. They take everything as arguments, so they run with no database.
- `repositories/`: every read and write (`matcher.repository.ts`). `testing/memory-matcher.repository.ts` is the in-memory fake.
- `requests/`: every read and write of `match_requests` (claim, finish, expand) and how often it is read.
- `check/`: the reads and comparisons behind `db:match-check`, and the scheduled checks that act on them (below).
- `services/matcher.service.ts`: the entry point. It keeps the place hierarchy, the `implies` map and the exchange rates for up to 10 minutes, and reads them again at once when the cities changed (`citiesSignature`, also used by the facts service for its own place list) or the approved technology tags did (`tagsSignature`).
- `config/matcher.config.ts`: `MATCHER_VERSION`, `POST_MAX_AGE_DAYS`, the years margin, the backfill window and the fallback sweep's settings.
- `controllers/`: the testing endpoints below (served by the API app only).
- The `match` queue's jobs, the run of a claimed line and the fallback sweep live in `src/infrastructure/jobs/steps/match/`; the check jobs in `steps/match-check/`; the worker and its 5 s read in `src/infrastructure/worker/` (`match.service.ts`, `match-requests.poller.ts`).

## Rules

The checks, in order: `position`, `seniority`, `location`, `stack`, `salary`, `currency`, `contractType`, `languages`, `postingLanguage`, `workAuthorization`. A post role job (`kind = 'post_role'`) adds three, after these: `hiringVerdict`, `blockedAuthor`, `postAge` (thirteen in all; a listing keeps its ten). A role's facts are built from its role extraction alone: it has no LinkedIn listing, so every listing input (places, workplace type, `expiresAt`, listing salary) is the listing not stating it, and posting language reads the `descriptionText` the processor copied from the post.

The decision for one (profile, job): `rejected` when at least one check fails on a sure value; otherwise `review` when a check fails only on an unsure value (the first such check, in rule order, is recorded as `reviewRule` and `reviewField`); otherwise `qualified`. A qualified decision is `unverified` when at least one check rests on an unsure value; an `unknown` check does not count (owner, 2026-11-26, processor quality spec Part 3). Each check carries `unsure` (and `unsureField`): position on `position` or `isSoftwareEngineeringRole`, seniority on `seniority` or, through the years fallback, `yearsRequired`, location on `openings` (a failing opening is unsure when the part that decided it, its arrangement, places or time zones, came from the description and the opening is unsure; a part from LinkedIn is sure; any unsure failing opening makes the failure unsure, since that opening might fit), stack on `techStack` (the fact is unsure, or a main or must unit that decided the failure has an unsure requirement), salary and currency on `salary`, contract type on `contractType`, languages on `requiredLanguages`, posting language never (the detector's doubt is `unknown`), and work authorization on `workAuthorization` (its requirements and sponsorship share one confidence, so an unsure fact makes both a failure and a pass unsure). The "neither the role nor the stack" failure is sure. An unsure value never rejects. A fact the job does not state (`unstated`, `null`, no places) is `unknown`, never a rejection on its own, except where there is nothing to check: no salary minimum on the profile, no currency stated, no language required, no work authorization requirement stated. Those are a `pass` with that reason, never review or a reject (user decision, 2026-11-12); `unknown` is kept for real doubts. No minimum is always sure; the other three rest on their fact's confidence, so on an unsure fact the pass is unsure and the match unverified.

**Position** (first row that applies decides):

| Job                                                                                                      | Outcome                                               |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `isSoftwareEngineeringRole = false`                                                                      | `fail`                                                |
| same role kind as the profile                                                                            | `pass`                                                |
| `tech_lead` profile with `lead`, engineering kind (not `other`, `engineering_manager`), seniority `lead` | `pass` (`lead-level <roleKind> counts for tech_lead`) |
| `null` or `unstated`                                                                                     | `unknown`                                             |
| any other code                                                                                           | `fail`                                                |

Otherwise only an exact code counts: a backend profile does not see `fullstack_engineer` jobs. A `tech_lead` profile whose seniorities include `lead` also passes any software engineering role kind except `other` and `engineering_manager` whose seniority is `lead` (`staff` and `principal` are individual-contributor levels); the pass rests on `position`, else `seniority`, else `isSoftwareEngineeringRole`, whichever is unsure first. Seniority is not touched: a `tech_lead` profile without `lead` in its seniorities still fails seniority on a lead role.

**Seniority**:

| Job                                        | Outcome        |
| ------------------------------------------ | -------------- |
| in the profile's set                       | `pass`         |
| not in the set                             | `fail`         |
| `null` or `unstated`, with `yearsRequired` | years fallback |
| `null` or `unstated`, no years             | `unknown`      |

Years fallback: `fail` when `yearsRequired.min` is more than the profile's years of experience plus `SENIORITY_YEARS_MARGIN` (2); otherwise `unknown`. It never produces a `pass`.

**Location.** Each opening is checked on its own; the job's outcome is the best of its openings and arrangements (`pass` beats `unknown` beats `fail`), and its tier is the lowest tier among those that reach that outcome. The tier is stored on every row, whatever the outcome (`detail.tier`, and `job_matches."locationTier"`).

1. Arrangements: keep those the profile has a non-empty place list for (`unstated` stands for all three); remote is always kept. None left: the opening `fail`s. Only `unstated`: at best `unknown`.
2. Hybrid and onsite read only their own place lists: the opening's `places` against the profile's list for that arrangement (a job city without a `cityId` is compared by country and gives at best `unknown`); no places is `unknown`. A pass is tier 1, a fail tier 4. The "OK too" places never apply to them.
3. Remote: time zones first (if the opening lists some and none overlaps the profile's `[timezoneMin, timezoneMax]`, `fail`, tier 4), then the opening's hiring scope (`rules/tier.ts`):

| Scope                                                                             | Outcome   | Tier | Label                                                                                                    |
| --------------------------------------------------------------------------------- | --------- | ---- | -------------------------------------------------------------------------------------------------------- |
| `anywhere`, or a stated or hinted scope place sharing a country with a work place | `pass`    | 1    | `open anywhere`, `hires in EMEA, which includes where you live (MA)`                                     |
| `unstated` (the listing field and company location never make a scope)            | `pass`    | 2    | `Region not stated`                                                                                      |
| a scope place the index cannot place, and no place that fits                      | `unknown` | 2    | `Region unclear`                                                                                         |
| a `hinted` scope (a clue) outside the work places                                 | `pass`    | 3    | `Likely United States` (the hinted places, in full names)                                                |
| a `stated` scope outside the work places                                          | `fail`    | 4    | `hires only in Norway, United Kingdom, Ireland, United States or Canada; not where you live or can work` |

Hybrid and onsite results keep their tiers; with no office place the label is `Office not stated`, and a maybe overlap is `May fit: X`. A remote listing place is never a scope: it is kept as the opening's `listedPlaces`, and a hinted scope with no quote is dropped to `unstated` in facts. Tier 3 now means only a clue says where; clue-only roles are never emailed automatically but can be sent by hand.

Within tier 2, a remote result whose opening's `listedPlaces` or the job's company location shares a country with an "OK too" place (`remoteAlsoOk`) gets `locationRank` 1; every other row (any other tier-2 job, and tiers 1, 3 and 4) gets 2. The "OK too" places only rank and shape searches; they never change a tier or an outcome.

The work places are where the user lives and can work (residence plus work authorizations). Tiers 1 to 3 are qualified. Unsure still never rejects: a tier-4 result resting on an unsure description scope goes to `review` (rule `location`, field `openings`), and its tier is stored as 4. Place overlap means one place contains the other in worldwide ⊃ region ⊃ country ⊃ city ("shares a country"). Residence and work authorization are the work authorization rule's (below), not location's.

**Tech stack.** Rule 2 counts a framework by the languages it implies (one level, languages only): a framework implying no language never fails it. A requirement is covered when its tag is one of the profile's skills, or is implied by one (`implies`); a requirement without a code can never be covered, so it counts as missing and shows by its text. Requirements sharing a `group` are one unit (`a or b`), covered when at least `min` members are. The units are the `main` and `must` requirements (required) and the `nice` ones (listed, never counted). The check has no score: it stores a count of missing technologies, the required units not covered (`job_matches.stackMissing`, null unless the check passed), and lists them in `detail.missing` (a stack fail lists them too). `detail` is a `StackDetail`: `mains` (each main unit, whether covered and whether your main skills cover it), `missing`, `missingLanguages` (missing units made only of languages or of frameworks that imply one, a framework read as `dotnet (csharp)`), `niceCovered` and `niceMissing`. A row decided before this has no `mains`; the web app shows no stack lists for it until the matcher re-decides it. When the stack is `unknown` (no main or must requirement), `decide` turns it into a `fail` that rests on `techStack` (unsure), so the match goes to `review` (owner, 2026-11-26, Part 4); if the position is `unknown` too, the position check fails, sure: neither the role nor the stack could be verified.

| Job                                                                 | Outcome                                                                                         |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| no `main` or `must` requirement                                     | `unknown`, missing `null`                                                                       |
| has `main` units and none is covered by your main skills            | `fail`: `built on ...; your main stack is ...`                                                  |
| a missing unit made only of languages or of frameworks implying one | `fail`: `requires ..., which is/are not in your skills`                                         |
| .NET + React, no C# in skills                                       | `fail`: `requires dotnet (csharp), which is not in your skills`                                 |
| .NET + React, C# in skills                                          | `pass`: `Missing: dotnet`                                                                       |
| otherwise                                                           | `pass`: `Missing: ...` (or `your skills cover the required stack`); `stackMissing` is the count |

**Salary** compares the job's average pay (the midpoint of a stated `min` and `max`, else whichever is stated), converted to the profile's currency and period with the daily rates, to the profile's range (`salaryMin`, `salaryMax`, either or both): `fail` more than `SALARY_MARGIN` (10%) below the minimum or above the maximum, `unknown` within the margin just outside either edge, `pass` inside the range (edges included). When the job's currency or period differs, the reason also shows the original average. It is `pass` when the profile sets no range (nothing to check), and `unknown` when the job states no salary or no amount, when the pay can't be converted (no rate, or amounts without a currency), and when the average is 0 or less.

**Currency**: `pass` when the profile accepts any currency (never unsure) or the job's currency is one it accepts, `fail` when not, and `pass` when the job states no currency (nothing to check; amounts without a currency leave the salary check `unknown`).

**Contract type**: `pass` when the job's contract type is in the profile's `contractTypes`, `fail` when not, `unknown` when `null` or `unstated`.

**Required languages**: `pass` when the profile holds every required language at or above its level (`working` < `fluent` < `native`), `fail` when one is missing or held lower, and `pass` when none is required (nothing to check).

**Posting language** reads `postingLanguages`, detected from the description text by code with `franc` (pinned; bump `FACTS_VERSION` on any upgrade or threshold change). Each paragraph (a line of 50+ characters, or a run of shorter lines; short list items, `Label: value` lines with a label of up to three words, and hashtag-only lines are left out first) counts only when franc's runner-up scores at least 0.06 below its winner, so a paragraph mixing languages counts for none; Galician is not detected (franc mistakes European Portuguese for it). A language is kept when its paragraphs hold at least 25% of the recognised characters. The check is `pass` when the profile speaks one of the posting's languages, at any level (`no`, `nb` and `nn` count as one language, as do `hr`, `sr` and `bs`), `fail` when it speaks none, and `unknown` when the detection is not confident: the text, or the part of it recognised with confidence, is under 100 characters, or that part is 100 to 199 characters and does not clearly give one language (two sure languages, any close call, under 100 characters leading every rival by 0.10, or Danish or Norwegian). It is never unsure. A profile with `acceptsOtherPostingLanguages` on passes every post the check would not pass (`fail`, `unknown`, or a close call with a spoken member), with `detail.acceptsOtherLanguages` set; the `languages` rule (what the posting requires) is unchanged.

**Work authorization** reads the user's eligibility (`work_authorizations`, `users.residenceCountry`, `users.acceptsSponsorship`), the same for each of their profiles. Each requirement the job states is met by:

| Requirement   | Met by                                        |
| ------------- | --------------------------------------------- |
| `citizenship` | citizenship                                   |
| `work-permit` | work permit or citizenship                    |
| `residency`   | residency, citizenship, or `residenceCountry` |
| `clearance`   | clearance                                     |

for a place that covers the required one (codes compared upper-cased): a `GLOBAL` or `WORLDWIDE` requirement is covered by any place; the same code; a required country inside the held place; or a required region that shares a country with the held place (a posting naming a region asks for one of its countries, so `FR` or `EU` meets an `EEA` requirement). A two-letter code that is a known region (`EU`) is a region; one is a country only when it is an approved country, so a non-ISO code (`UK`) can't be compared. A required region the index doesn't know can't be compared, so that requirement is `unknown` unless an authorization names the same code.

| Job                                                                                                   | Outcome   |
| ----------------------------------------------------------------------------------------------------- | --------- |
| no requirement (nothing to check)                                                                     | `pass`    |
| every requirement met                                                                                 | `pass`    |
| unmet ones are all `work-permit` or `residency`, `sponsorship: yes`, and the user accepts sponsorship | `pass`    |
| any other unmet requirement (silent sponsorship and `acceptsSponsorship` null count as no)            | `fail`    |
| otherwise (a requirement can't be compared)                                                           | `unknown` |

Only requirements the posting states are checked: a job that offers no sponsorship but states no requirement has nothing to check and passes (a requirement the posting never states is not checked and never rejects). A stated requirement still rejects a tier-3 job.

**Hiring verdict** (post roles): `pass` when the parent post's verdict is `sure`, `fail` on an unsure value (`unsure` on `verdict`) otherwise, so an unsure post is at best `review` (rule `hiringVerdict`, field `verdict`) and never `qualified`.

**Blocked author** (post roles): `fail`, sure, when any author of the post (each sharer or poster in `postSources`, and each share's original author) is in the user's `blocked_authors`; the reason is `you blocked <name>`. Otherwise `pass`. Keys compare lowercased (`profile:<publicIdentifier>` or `company:<universalName>`).

**Post age** (post roles): `fail`, sure, when the original post is more than `POST_MAX_AGE_DAYS` (30) days old at decision time, on the raw age (30.0 days passes, 30.01 fails; a negative age from clock skew counts as 0); the reason is `posted <n> days ago`, with n the whole days. `unknown` when the role has no `postedAt`. Nothing re-decides a role on the day its original turns 30 days old: the rule applies whenever the role is matched. Within the 7-day window a role that old is not expected. Showing more than 7 days, or collecting older posts, needs that re-match back.

## Matchable jobs

One definition (`matchable`, `repositories/staleness.sql.ts`) serves the worker, the check and `db:rematch`: the job is active (`status = 'active'`) and either a listing (`kind = 'job'`) with a LinkedIn job board or Indeed source, or a LinkedIn post role (`kind = 'post_role'`); `processingStatus = 'processed'` (so an `archived` role is never matchable), not closed, `lastSeenAt` within `MATCH_BACKFILL_DAYS` (7, `MATCH_WINDOW_DAYS`), and its current extraction is of a `MATCHABLE_SCHEMA_VERSIONS` version (4 or 5). Older extractions are not matched; `db:reprocess` brings them to the current version. A `post` job itself is never matched: its roles are. Expanding a line, the check and `db:rematch` also leave out a job past `expiresAt`.

Rows of closed jobs (the `closed` flag, distinct from `status`), of expired jobs and of jobs older than the window stay as they are, and may be out of date; a job that comes back is matched again if it is out of date. Merged and archived jobs keep none: the save that merges or archives a job deletes its matches (`src/database/job-matches.ts`), and `upsertMatches` locks the job row first and saves nothing for a job that is merged or archived by then.

## Staleness

`normalized_jobs.factsInputVersion` counts changes to what facts read. A database trigger raises it when a column of `JOB_FACT_INPUT_COLUMNS` (`libs/database/src/matches/match-inputs.ts`) changes, when `places` changes in more than its dates and links, or when an expired job gets an `expiresAt` in the future or none. `job_facts.inputVersion` is the counter the facts were built from. An ordinary sighting raises nothing, and expiry by itself changes no decision. A job folded from several copies takes its place and description from the copy seen last, so it does rise when another of its copies is seen.

A job is out of date when:

- its facts are stale: missing, built from another extraction, by an older `FACTS_VERSION`, or from another `inputVersion`; or
- its facts are open, and a published profile has no row with the current `factsHash`, `extractionId`, `MATCHER_VERSION`, profile version and eligibility version.

A post's new hiring verdict or authors leave its roles' facts and rows current, so they do not look out of date: the post's `job` lines carry `force`. A blocked author change does make them out of date, through the eligibility version.

## When it runs

Three things start a match:

- **After processing:** the processor hands the job to the `match` queue (Redis), so a new job is matched at once.
- **A line in `match_requests`:** the hosted worker reads the table. This covers lost Redis messages and every other change: inputs, extractions, post verdicts and authors, city changes, published and edited profiles, eligibility (blocked authors too), and new `MATCHER_VERSION` or `FACTS_VERSION`.
- **By hand:** `db:rematch`, or the testing endpoints.

Only an engine with `XJOBS_RUN_SCHEDULES=1` and without `MATCH_SWEEP_FALLBACK=1` **reads the table**: it claims, deletes and adds lines, and runs the scheduled checks. Any other engine leaves the lines alone and matches only what comes through Redis.

`MATCH_SWEEP_FALLBACK=1` (with `XJOBS_RUN_SCHEDULES=1`) brings back the sweep that ran before: every 60 s it brings published profiles' searches up to date, deletes the matches of merged and archived jobs, and enqueues up to 200 out-of-date jobs, most recently seen first. See [Match requests](../../../../../deploy/engine/README.md#8e-match-requests) in the runbook.

## The `match_requests` table

The to-do list of the matcher (design: `docs/superpowers/specs/2026-12-24-match-requests-design.md`). Database triggers write it in the same transaction as the change; `db:rematch`, the checks and the worker write it too. It is engine-only (RLS on, no policies).

There is one line per `(kind, target)`. Asking again raises `seq`, keeps the more urgent `priority` and the earlier `position`, keeps `force` once set, and clears the failure (`attempts`, `lastError`, `notBefore`, `failedAt`). A line keeps only its latest `reason`, so counting lines by `reason` undercounts; `seq` says how often it was asked for.

| Written when                                                                                           | `kind`                               | `reason`              |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------ | --------------------- |
| A job enters the matched set (new, processed, or back after being closed, expired, unseen or inactive) | `job`                                | `job_ready`           |
| A job in the set gets a new extraction                                                                 | `job`                                | `job_ready`           |
| A job in the set has its `factsInputVersion` raised (a changed field, a city fix or a new city)        | `job`                                | `job_changed`         |
| A post finishes processing, or a processed post gets a new extraction or its authors change            | `job`, each role in the set, `force` | `post_changed`        |
| A profile is published                                                                                 | `profile` and `searches`             | `profile_published`   |
| A published profile's `matchVersion` rises                                                             | `profile` and `searches`             | `profile_changed`     |
| A user's `eligibilityVersion` rises                                                                    | `profile`, each published profile    | `eligibility_changed` |
| A published profile's `searchesVersion` ends empty or behind `matchVersion`                            | `searches`                           | `searches_behind`     |
| The worker starts with a newer `MATCHER_VERSION` or `FACTS_VERSION` than last requested                | `all`                                | `new_rules`           |
| `db:rematch`                                                                                           | `job`, `force`                       | `rematch`             |
| A scheduled check finds a miss                                                                         | `job` or `searches`                  | `check_*`             |

The triggers' matched set (`job_in_match_set`) reads the job row only: unlike `matchable`, it looks at neither the job's sources nor the extraction's version, and it leaves out expired jobs. The one-row, engine-only `match_rules` table keeps the versions last requested. A lower version in the code (a rollback) is saved and asks for nothing.

### Claiming

- While a slot is free (3 lines at once), the worker reads every 5 s, also while other lines run, and again when a line ends. After a failure it waits the 5 s.
- A line is ready when it has not failed, its `notBefore` has passed and no lease is running. A role's line is not ready while its post is `processing`.
- Lines are claimed by `priority` (0 fresh changes, 1 expanded lines, `db:rematch` and the checks), then `position`, then age. A claim counts an attempt and holds the line for a 5-minute lease (`claimedUntil`), with `FOR UPDATE SKIP LOCKED`.
- When the run ends, the line is deleted only if `seq` is still the one claimed. Otherwise the lease ends and the line runs again, so a change made during the run is not lost.
- A run is given up after 5 minutes, and a claim after 30 s.

| Kind       | What the worker does                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `job`      | `matchJob`, with `force` when the line has it, then hands on the webhook and email ids. A job that is not matchable or is closed just loses its line. An unreadable extraction is a failure. |
| `profile`  | In one transaction, writes a `job` line for every job of the set with stale facts or no current decision for that profile, then finishes the line.                                           |
| `all`      | The same, for every published profile.                                                                                                                                                       |
| `searches` | Brings that profile's searches to its current version. A skipped swap is a failure; an unpublished profile loses its line.                                                                   |

Expanded lines have priority 1 and run most recently seen job first. On a reading engine, the processor's Redis message also uses the job's line: it applies `force` and deletes the line under the same `seq` rule.

**Profile lock rule:** do not lock a profile `FOR UPDATE` and then change something that requests a match: it can deadlock. Use `FOR NO KEY UPDATE`. Engine transactions that touch lines take job rows before lines, several in id order, and are retried on a deadlock.

### Failures

A run that throws keeps its error in `lastError` and is tried again after 30 s, 2 min, 10 min and 30 min. After the fifth attempt the line gets `failedAt`, is logged as an error, and waits until something asks for it again. A lease that runs out counts as an attempt.

Read failed lines in the database (the logs and the check never print `lastError`, which may quote a posting or a profile):

```sql
SELECT kind, target, reason, attempts, "lastError", "failedAt"
FROM match_requests WHERE "failedAt" IS NOT NULL;
```

To run a failed `job` line again: `db:rematch -- --job <id>`. A `profile`, `searches` or `all` line is asked for again by the next such change (for `all`, a version bump), or by hand, as the database owner: `SELECT request_match('all', NULL, 'retry', 0, false);` (or `'profile'` or `'searches'` with the profile id).

## The check

```sh
pnpm --filter @xjobs/xjobs db:match-check
pnpm --filter @xjobs/xjobs db:match-check -- --recompute 500
```

Read-only (one `READ ONLY` transaction); it prints ids and field names. It exits 1 when it finds anything but differences from exchange rates or new cities, or when `--recompute` compared no job. A remote database needs `XJOBS_ALLOW_REMOTE_DB=1`.

- **Stale:** matchable, unexpired jobs that are out of date, and merged or archived jobs with matches left, that no line explains and that did not change in the last 5 minutes; published profiles whose searches are behind with no line. A line explains its target, open or failed: the job, or the profile's jobs or searches. An `all` line explains everything.
- **Lines:** failed lines, and fresh (priority 0) lines ready for more than 15 minutes that nobody took.
- **`--recompute <n>`:** builds the facts and decisions of n random up-to-date jobs again in memory and compares them with the stored ones. It leaves out a job whose line has `force` or has failed.

### The scheduled checks

The reading worker runs the same check from its own queue (`match-check`), one at a time, so it never takes a matching slot: the stale check every hour at minute 45, and every day at 03:30 UTC the same with a recompute of 500 jobs. Then, in one transaction, it acts on what it found and stores the run:

| Found                                    | Then                                   |
| ---------------------------------------- | -------------------------------------- |
| Out-of-date job                          | A `job` line                           |
| A recomputed difference (`new_city` too) | A `job` line with `force`              |
| Exchange-rate difference                 | Nothing                                |
| Searches behind                          | A `searches` line                      |
| Matches left on a merged or archived job | They are deleted                       |
| Failed line, or a waiting line           | Recorded only (the check is not clean) |

A failed line is not asked for again by a check. Each run is a row of `match_check_runs` (engine-only): `kind`, `startedAt`, `finishedAt`, `clean`, `counts`, up to 50 `examples` (ids and field names) and `error`. A run that crashed has an `error`, or no `finishedAt`; it is not a clean run.

### Reading the result

- `new_city` and `rates` differences count as clean. A `new_city` difference is a job whose facts name a city first seen after they were saved. For a listing whose `city` column names that city, the new city should have asked for it: a rising `new_city` count for such listings means that request is broken. A city named only in `places` or location text is expected here.
- Two short false alarms are possible: facts saved while a city is being added, and an old role line in the seconds after its post finishes processing (it shows as waiting).
- Lines that waited before the worker began to read the table (at the first start, after the fallback is removed, or after the worker was stopped) are old, so a check in that time reports them as waiting. Read the next one.
- A failed `all` line explains everything, so nothing is listed as stale while it is there. `db:rematch -- --all` does its work but leaves the line; a new version or `request_match` (above) asks for it again.

## The `job_matches` table

One row per `(profileId, jobId)`, upserted (no history). Columns: `userId`, `profileId`, `jobId`, `extractionId` (the extraction the facts were built from), `factsHash` (the facts the decision read; a row is stale when it differs from `job_facts.factsHash`, or its `extractionId` is not the job's current extraction), `matcherVersion`, `profileVersion` and `eligibilityVersion` (the profile's `profiles.matchVersion` and the user's `users.eligibilityVersion` the decision read; a row is current when `profileVersion >= matchVersion` and its `eligibilityVersion` is not older than the user's, and a null `profileVersion` or `eligibilityVersion` is stale), `outcome` (`qualified` | `rejected` | `review`), `unverified` (only on `qualified`), `reviewRule` and `reviewField` (set exactly on `review`), `stackMissing` (on a stack pass, how many main and must units your technologies miss; null otherwise and on rows decided before the count; shown on the card, it no longer orders Top, and webhooks carry it), `locationTier` (1 to 4, from the location check on every row whatever the outcome; null on rows decided before tiers; the web sorts Matches by it and webhooks carry it), `locationRank` (1 on a tier-2 remote row tied to an OK-too place, 2 on every other row, null on rows decided before ranks; Top sorts by tier, then `locationRank` with null as 3, then date), `checks` (jsonb, one entry per rule: `rule`, `outcome`, `jobValue`, `profileValue`, `reason`, `unsure`, `unsureField`, `detail`), `decidedAt` (when `outcome` last changed), timestamps. The owner can `SELECT` their rows through RLS; only the engine writes.

Triggers bump `users.eligibilityVersion` on any insert, update or delete of the user's `work_authorizations`, and on a change of `residenceCountry` or `acceptsSponsorship`; users cannot write the version themselves (they may update only `name`, `residenceCountry` and `acceptsSponsorship`). `profiles.matchVersion` is bumped by a BEFORE UPDATE trigger on `profiles` and by an AFTER INSERT/UPDATE/DELETE trigger on `profile_skills`. The profiles trigger uses an exclude-list, so a new column bumps by default; only the resume columns, `state`, `publishedAt`, the two version columns (`matchVersion`, `searchesVersion`), `postSearch` and the timestamps leave it alone. Owners can edit published profiles and their skills. `match_reviews.profileVersion` is set from its match when the review is inserted, and `match_details` applies a review choice only when it equals the match's `profileVersion`, so a choice counts only on the profile version it was made on.

## The `blocked_authors` table

One row per `(userId, authorKey)`: the LinkedIn post authors a user never wants roles from, across all their profiles. `authorKey` is `profile:<publicIdentifier>` or `company:<universalName>` (lowercased, the key Prepare writes on `postSources` authors), with an optional `name` and the `profileUrl` the user gave. Owners select, insert and delete their rows through RLS; the engine reads them all. Any insert or delete bumps `users.eligibilityVersion` (trigger), so a `profile` line re-decides that user's rows, listings included (they pass the check and keep their outcome).

## Running it

`WORKER_ROLE=match` (`npx nx worker-match xjobs`) runs the match worker alone. `WORKER_ROLE=all` (`worker-all`) runs it too. It needs no API key. Without `XJOBS_RUN_SCHEDULES=1` it matches only what comes through Redis (see When it runs).

## Testing endpoints

Served by the API (`npx nx serve xjobs`), local only, with `XJOBS_OPERATOR_ENDPOINTS=1`, and the engine key, under `/matcher`:

| Endpoint                        | Does                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /matcher/jobs/:jobId/run` | Matches the job now, in the request, against every published profile (`force`). Returns the outcome plus `matches`; a job that is not matchable returns `{ status: 'not_matchable', matches: [] }`, one whose extraction does not parse `{ status: 'unreadable', matches }`, and an expired one `{ status: 'closed', matches }` with its kept rows. |
| `GET /matcher/jobs/:jobId`      | `{ matches }`: the stored rows of the job.                                                                                                                                                                                                                                                                                                          |

## Rematching

After a rule or threshold change, bump `MATCHER_VERSION` in `config/matcher.config.ts`. When the hosted worker starts with it, it writes the `all` line, which asks for every out-of-date job. A change of exchange rates or `region_countries`, or of a tech tag's `implies`, makes no row out of date: bump the version or run `db:rematch`, because the matcher reads them but the rows do not notice.

A city approve, reject or alias through `db:vocab` needs neither: it raises `factsInputVersion` on the jobs with facts that are listed in the city's country or whose facts name it, which writes their lines. When the processor adds a city, it does the same for the listings in the matched set in that country whose `city` column is that name. A listing that names the city only in `places` (one job posted in several places) or location text keeps its country-level place until something else rebuilds its facts; `db:match-check --recompute` then shows it as `new_city`.

To re-decide by hand:

```sh
pnpm --filter @xjobs/xjobs db:rematch -- --all
pnpm --filter @xjobs/xjobs db:rematch -- --days 3
pnpm --filter @xjobs/xjobs db:rematch -- --job <id> --job <id>
```

`--all` is every matchable, unexpired job; `--days <n>` (1–7) those of them first seen in the last n days; `--job` can repeat. Each job gets a `job` line with `force` (priority 1), which the reading worker runs even if Redis loses the message, and a Redis message (BullMQ id `<jobId>-force`, so a waiting unforced run doesn't swallow it), which any match worker runs, so it also works with a local engine. Either way the job is decided again against every published profile even where its row is current. A remote database needs `XJOBS_ALLOW_REMOTE_DB=1`. With no selector the script exits 1 with its usage.

## Verification

```sh
npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher
```

The PostgreSQL tests (`*.postgres.spec.ts` under `repositories/`, `requests/` and `check/`) need `PROCESSOR_TEST_DATABASE_URL`, with the same disposable `processor_test` database the processor README describes. They skip when it is absent.
