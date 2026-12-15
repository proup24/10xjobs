# 26: Friday rollout checks

Date: 2026-12-15
Status: planned for Friday 2026-12-18, on `10xjobs-dev`

## Why

On Tuesday 2026-12-15 three changes went live on dev together:

- **Slice 25, matcher** ([PR 254](https://github.com/proup24/10xjobs/pull/254), matcher v19). Rule 2 now counts a required framework by the language it implies: `dotnet → csharp`, `rails → ruby`, `spring → java`, `nodejs → javascript`, and so on. The v19 sweep re-decided every match.
- **Slice 25, reading** ([PR 255](https://github.com/proup24/10xjobs/pull/255), deployed 11:08 UTC). A job built on a platform (Twilio Flex, NetSuite, Salesforce, Shopify, SAP) reads the platform as `main`. Only jobs read after the deploy have it; nothing was reread.
- **Automatic sending back on** (13:15 UTC). The key is `729d8d41187cb472` (claude-sonnet-5-5). It covers #250's quote folding and #255's prompt. Sending had been off since #246.

By Friday there are three weekdays of new jobs and posts. These checks look for the anti-goals: wrong jobs let through, right jobs rejected, and wrong emails sent. Every read is read-only, through the `supabase-dev` MCP or the read-only `db:*` reports.

Reference ids:

- **Owner's fullstack profile:** `9074f82b…`. Its 11 stack dismissals are listed in [slice 25](25-stack-reading.md#what-the-11-show).
- **Python-only profiles:** `789aad57…` and `80114dbf…`. From v19 these reject every Node.js, NestJS, Rails, .NET, Spring and Laravel job, so they carry the risk of wrong rejects.

## A. Matcher v19 (PR 254)

| Check                                                                                                                        | Pass                                                                                                                                                                                                                       | If it fails                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The sweep finished.** Count `job_matches` by `"matcherVersion"`.                                                           | No current match left below 19. Only archived or expired jobs may keep an older version.                                                                                                                                   | A backlog: read the match worker log before reading the checks below.                                                                                       |
| **The 11 dismissals.** Re-read the stack check of each job in slice 25's table on the fullstack profile.                     | The four .NET jobs (`01a25f72…`, `01a25b5a…`, `01a25b59…`, `01a25607…`) and Rails (`01a1e518…`) reject by rule 2, with a reason like `requires dotnet (csharp), which is not in your skills`. The other six are unchanged. | One of the five still qualifies: look at its `main` and `must` units. A missing `implies` link or an uncoded member keeps the unit out of rule 2 by design. |
| **Review share.** `db:match-shares -- --days 3`, stack rule.                                                                 | The stack review share is not above the 12-14 level (about 850 of 3,028 reviews).                                                                                                                                          | Look at which units come out unsure.                                                                                                                        |
| **Framework rejects.** Count them by framework and profile (SQL below), then read 10 by eye, the Python-only profiles first. | Every one is a job that really needs that language.                                                                                                                                                                        | A wrong reject, for example a Node.js tooling mention read as `must`. Note the job: the fix is a reading change or an `implies` link, not this rule.        |

```sql
select m."profileId", substring(c->>'reason' from 'requires (.*), which') as missing, count(*)
from job_matches m, jsonb_array_elements(m.checks) c
where m."matcherVersion" = 19 and c->>'rule' = 'stack'
  and c->>'reason' like '%(%)%which %not in your skills%'
group by 1, 2 order by 3 desc;
```

## B. Platform reading (PR 255)

Only jobs read after 2026-12-15 11:08 UTC count here.

| Check                                                                                                                                               | Pass                                                                                      | If it fails                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Platform jobs reject by rule 1.** Find new Twilio Flex, NetSuite, SharePoint, Salesforce, ServiceNow and SAP jobs (by title or main requirement). | The platform is `main`, and on the owner's profiles the job rejects by rule 1.            | The platform is still `must`: note the posting; it may need a golden case.                                                                                                           |
| **No false platforms.** Every new reading with a platform as `main`.                                                                                | Each is a job built on the platform.                                                      | A Shopify-app or Salesforce-integration job read as platform-built: list them. If this recurs, the boundary sentence from the spec's rejected approach comes back as its own change. |
| **Mains make sense.** 20 recent readings, any profile.                                                                                              | The mains are what the job is built on.                                                   | Note the pattern.                                                                                                                                                                    |
| **New uncoded technologies.** `db:vocab -- techTags list`.                                                                                          | Nothing worth approving is left proposed. Approve frameworks with `--implies <language>`. | Approve them, or alias them (for example `aspnet --to dotnet`).                                                                                                                      |

## C. Sending (key `729d8d41187cb472`)

| Check                                                                                              | Pass                                                                                                                              | If it fails                                                                  |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Still on.** `email_runtime`.                                                                     | `sendingOn` is true and the gate hash starts with `283659e3`.                                                                     | Off: a deploy changed the prompt or model. A new key needs a `--posts` eval. |
| **Sends since 13:15 UTC on 12-15.** `email_sends`, by `status` and `reason`.                       | Mostly `sent`, nothing stuck in `pending` past its `dueAt`, and no `failed`. `old_extraction` skips fade out after the first day. | Read `lastError`; a Gmail failure means reconnecting the Google account.     |
| **No tier-3 role.** Join `email_sends` to `job_matches` on `"matchId"`.                            | No sent email has `"locationTier" = 3`.                                                                                           | Stop sending (unset the key) and look at the match.                          |
| **Read 5 sent emails by eye** (`subject`, `body`, `attachmentFilename`).                           | Each fits its role and language, and none goes to a platform or framework job the profile lacks.                                  | Unset the key if any is wrong, then note which check missed it.              |
| **Quote failures.** `db:analyze`, the processor's `verdict.quote` generation failures since 12-14. | Fewer than before #250. No baseline exists: record the count here as the baseline.                                                | Read a few rejection texts.                                                  |

## D. Close-out

- All of A and B pass: mark slice 25 **Done** in the [README](README.md) and its own page.
- Record the results below, with the date and any follow-ups.

## Results
