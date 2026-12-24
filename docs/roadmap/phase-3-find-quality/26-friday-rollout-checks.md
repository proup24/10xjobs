# 26: Rollout checks, week of 2026-12-15

Date: 2026-12-15, rewritten 2026-12-20
Status: part 1 done 2026-12-20; part 2 waits for collection to restart (see Blocker), on `10xjobs-dev`

## Why

The page was first written for Friday 2026-12-18, to check slice 25 alone. Friday passed, and more went live on dev that week, so it now covers everything from 12-15 to 12-19:

| Live         | Change                                                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12-15        | **Slice 25, matcher** ([#254](https://github.com/proup24/10xjobs/pull/254)): rule 2 counts a required framework by the language it implies (`dotnet → csharp`, `rails → ruby` …). |
| 12-15 11:08  | **Slice 25, reading** ([#255](https://github.com/proup24/10xjobs/pull/255)): a job built on a platform reads the platform as `main`.                                              |
| 12-16, 12-17 | **Same role, other places** (#258, #259, #261, #262): one role posted in several places is one job. Its renormalize and fold checks were done on 12-17.                           |
| 12-17        | **Remote scope line** (#263, #265), the one-week list (#264), Recent/Top sort (#260).                                                                                             |
| 12-19 08:03  | **Listing facts wrapper** ([#266](https://github.com/proup24/10xjobs/pull/266)): listing calls answer under one `facts` field.                                                    |
| 12-19 13:40  | **One place rule** ([#267](https://github.com/proup24/10xjobs/pull/267)): a place named for the role limits remote too. Matcher now v21; 45 listings and 9 posts re-read.         |
| 12-20        | **Sending key `72f4479358ddf147`** set; gate prompt hash `ff8f583e…`.                                                                                                             |

The checks look for the anti-goals: wrong jobs let through, right jobs rejected, and wrong emails sent. Every read is read-only, through the `supabase-dev` MCP or the read-only `db:*` reports.

Reference ids:

- **Owner's fullstack profile:** `9074f82b…`. Its 11 stack dismissals are listed in [slice 25](25-stack-reading.md#what-the-11-show).
- **Python-only profiles:** `789aad57…` and `80114dbf…`. From v19 they reject every Node.js, NestJS, Rails, .NET, Spring and Laravel job, so they carry the risk of wrong rejects.

## Part 1: today (2026-12-20, done)

Sending and collection, because both are live now and neither needs new data.

| Check                                                                                                  | Result 2026-12-20 02:35 UTC                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sending is on, on the right gate.** `email_runtime`.                                                 | Pass. `sendingOn` true, `claude-sonnet-5-5`, gate hash `ff8f583e…`.                                                                                                                                                                                                                                                                                                                     |
| **Sends since 12-17.** `email_sends` by `status`, `reason`.                                            | 11 `sent`, 1 `skipped` (`old_extraction`), 1 `held` (`needs_answers`), all on 12-17 before 18:00. Nothing since: no `pending`, no `failed`.                                                                                                                                                                                                                                             |
| **What can send next.** Post roles qualified or in review, posted in the last 3 days, not yet emailed. | About 30 roles, all from posts first seen 12-17 09:00–15:00 and read before #267. `email_sweep_enqueue` makes no row for any of them, so `post_email_block` refuses them: their reading is not on the gate hash (`old_extraction`). One of them is tier 3. They leave the 3-day window by 12-20 15:00. **Nothing can go out until new posts are collected and read on the new prompt.** |
| **The six re-read listings flagged after #267** (Applied AI Engineer, CreateFuture, Horizon3).         | No email risk. Automatic emails only go to post roles (`email_enqueue_match` returns nothing for any other kind), so these six only show in Matches for a hand decision. The earlier note calling them "auto-sendable" was wrong.                                                                                                                                                       |
| **Collection is running.** Last `collection_batches` and `search_segment_runs` per channel.            | **Fail.** Every Apify run since 2026-12-17 16:00 UTC is refused with `Too many outstanding invoices`: 826 post runs, 105 job-board runs, 72 Indeed runs. The last ingested batches are job board 12-17 15:14, posts 15:07, Indeed 14:01. Ticks keep firing (posts hourly, every day) with no query done.                                                                                |

### Blocker

Part 2 reads a normal day of new jobs, and there are none until the Apify invoices are paid. Owner action: pay the outstanding Apify invoices. Then part 2 runs on the morning after **the first weekday with a LinkedIn listing run** (a full day of listings and posts under #266 and #267).

## Part 2: after one normal weekday of collection

"The day" below is that weekday, 00:00–24:00 UTC.

### A. Collection and sending, again

| Check                                                                                         | Pass                                                                                         | If it fails                                                                                  |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Every channel ran.** `search_segment_runs` by channel and status for the day.               | Job board, Indeed and posts all `succeeded` on their schedule; no Apify refusals.            | Read `error`; budgets and pauses first.                                                      |
| **Sending is still on.** `email_runtime`.                                                     | `sendingOn` true, gate hash `ff8f583e…`.                                                     | Off: a deploy changed the prompt or model. A new key needs a `--posts` eval.                 |
| **Sends.** `email_sends` for the day, by `status` and `reason`.                               | Mostly `sent`; nothing `pending` past its `dueAt`; no `failed`.                              | Read `lastError`; a Gmail failure means reconnecting the Google account (it expires weekly). |
| **No tier-3 role.** Join `email_sends` to `job_matches` on `"matchId"`.                       | No sent email has `"locationTier" = 3`.                                                      | Unset the key and look at the match.                                                         |
| **No email to a place-limited office + remote role** (#267 check 3).                          | No sent email's role has an office + remote opening with a `"stated"` scope outside Morocco. | Unset the key; note which check let it through.                                              |
| **Read 5 sent emails by eye** (`subject`, `body`, `attachmentFilename`).                      | Each fits its role and language; none goes to a platform or framework job the profile lacks. | Unset the key if any is wrong.                                                               |
| **Quote failures.** `db:analyze`, the processor's `verdict.quote` generation failures (#250). | Record the count here as the baseline (none exists).                                         | Read a few rejection texts.                                                                  |

### B. Listing facts wrapper (#266)

Compare the day with Dec 15–16 in `db:analyze` (Claude requests per call and their rejection texts).

| Check                                                                          | Pass                               | If it fails                                                                                                                                                                |
| ------------------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Broken JSON.** Listing calls with a "could not be parsed as JSON" rejection. | Under 5% (was about 20%).          | Revert #266; no data needs repair.                                                                                                                                         |
| **Output tokens.** Average per listing call.                                   | Under 1,550 (was 1,840–1,890).     | Not a revert on its own: the day's listings are read under #267's prompt too, whose new place rules can lengthen answers. Revert only with a broken-JSON or facts failure. |
| **Failed listings.** Processor errors on listings.                             | No visible jump against Dec 15–16. | Read the errors.                                                                                                                                                           |

### C. Matcher v21 and slice 25 (#254, #255)

| Check                                                                                                                        | Pass                                                                                                                                                                                                     | If it fails                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The sweep finished.** Count `job_matches` by `"matcherVersion"`.                                                           | No current match left below 21. Only archived or expired jobs may keep an older version.                                                                                                                 | A backlog: read the match worker log before the checks below.                                                                                                                      |
| **The 11 dismissals.** Re-read the stack check of each job in slice 25's table on the fullstack profile.                     | The four .NET jobs (`01a25f72…`, `01a25b5a…`, `01a25b59…`, `01a25607…`) and Rails (`01a1e518…`) reject by rule 2 (`requires dotnet (csharp), which is not in your skills`). The other six are unchanged. | One of the five still qualifies: look at its `main` and `must` units. A missing `implies` link or an uncoded member keeps the unit out of rule 2 by design.                        |
| **Framework rejects.** Count by framework and profile (SQL below), then read 10 by eye, the Python-only profiles first.      | Every one is a job that really needs that language.                                                                                                                                                      | A wrong reject, for example a Node.js tooling mention read as `must`. Note the job: the fix is a reading change or an `implies` link, not this rule.                               |
| **Platform jobs reject by rule 1.** New Twilio Flex, NetSuite, SharePoint, Salesforce, ServiceNow and SAP jobs from the day. | The platform is `main`; on the owner's profiles the job rejects by rule 1.                                                                                                                               | The platform is still `must`: note the posting; it may need a golden case.                                                                                                         |
| **No false platforms.** Every reading from the day with a platform as `main`.                                                | Each is a job built on the platform.                                                                                                                                                                     | A Shopify-app or Salesforce-integration job read as platform-built: list them. If it recurs, the boundary sentence from slice 25's rejected approach comes back as its own change. |
| **Mains make sense.** 20 readings from the day, any profile.                                                                 | The mains are what the job is built on.                                                                                                                                                                  | Note the pattern.                                                                                                                                                                  |
| **New uncoded technologies.** `db:vocab -- techTags list`.                                                                   | Nothing worth approving is left proposed. Approve frameworks with `--implies <language>`.                                                                                                                | Approve them, or alias them (for example `aspnet --to dotnet`).                                                                                                                    |

```sql
select m."profileId", substring(c->>'reason' from 'requires (.*), which') as missing, count(*)
from job_matches m, jsonb_array_elements(m.checks) c
where m."matcherVersion" >= 21 and c->>'rule' = 'stack'
  and c->>'reason' like '%(%)%which %not in your skills%'
group by 1, 2 order by 3 desc;
```

### D. One place rule (#267) and remote scope line (#263, #265)

From [the one place rule spec](../../superpowers/specs/2026-12-19-remote-place-rule-design.md), rollout step 4.

| Check                                                                                                        | Pass                                                                                                                                                                                 | If it fails                                                  |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| **Labelled cases.** The 22 labelled cases and the EU-timezone job, on the owner's two profiles.              | Kochi, Pune, USA, Ahmedabad, Canberra and the other limits outside Morocco reject (tier 4); Dubai and Madeira qualify on the time-zone check; Heritage and CreateFuture stay tier 2. | Note the case; it is a golden case already, so a prompt gap. |
| **Re-read jobs.** The 45 listings and 9 posts re-read on 12-19/20, on the owner's profiles.                  | Rejected, except those with remote terms of their own.                                                                                                                               | List them.                                                   |
| **Review share.** `db:match-shares -- --days 1` for the day (also #266's "no jump in qualified and review"). | The stack review share is not above the 12-14 level (about 850 of 3,028 reviews), and the location review share is not up.                                                           | Look at which units or scopes come out unsure.               |
| **Listing-field-only rows.** The 147 rows whose place comes only from the LinkedIn field.                    | Unchanged.                                                                                                                                                                           | The prompt never sees that field: find what touched them.    |
| **Clues.** Re-read clues.                                                                                    | Every city-level clue is a limit; every country or region clue still shows "Likely X"; interview-city clues are unchanged.                                                           | Note the reading.                                            |

### E. Owner, by eye

UI changes from the week, at 360px and on desktop:

- A folded job (same role, other places): each place with its own apply link.
- Matches: the one list of the last 7 days, and the Recent and Top sorts.
- The six re-read listings from part 1 in Matches: decide each by hand.

## Close-out

- C passes: mark slice 25 **Done** in the [README](README.md) and its own page.
- B passes: note it in #266's spec; nothing else to mark.
- D passes: mark the one place rule's roadmap entry done.
- Record the results below, with the date and any follow-ups.

## Results

### 2026-12-20, part 1

- Sending on, gate `ff8f583e…`, key `72f4479358ddf147`. No email since 12-17 17:54 UTC. The ~30 post roles in the 3-day window are blocked as `old_extraction` and age out by 12-20 15:00, so no wrong email can go out before new collection.
- Collection down since 12-17 16:00 UTC: Apify refuses every run (`Too many outstanding invoices`). Part 2 waits for the invoices to be paid.
- Correction: automatic emails only go to post roles, so the six re-read listings are not auto-sendable.
