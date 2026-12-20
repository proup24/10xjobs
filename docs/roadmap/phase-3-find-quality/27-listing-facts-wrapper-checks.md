# 27: Monday checks for PRs 266, 267 and 269

Date: 2026-12-20
Status: planned for Monday 2026-12-21, on `10xjobs-dev`

## Why

Three processor changes went live on dev within two days. Their checks share Monday's first collection day and one `db:match-shares` read, so they live in one slice.

- **[PR 266](https://github.com/proup24/10xjobs/pull/266)**, merged 2026-12-19: listing calls answer under one top-level field, `facts`.
  - Before it, about 20% of listing calls (Dec 15–16) returned JSON that could not be parsed, and the model wrote the whole document again in the same call.
  - The golden eval showed the gain: rejected calls went from 18% to 2–3%, and output tokens fell about 25%.
  - It had one known cost: `mainStack` at 0.885 against its 0.90 bar, which the owner accepted.
  - Spec: [listing answers under one `facts` field](../../superpowers/specs/2026-12-17-listing-single-field-design.md).
- **[PR 267](https://github.com/proup24/10xjobs/pull/267)**, merged 2026-12-19: the one place rule.
  - Each opening has one place, and a stated place outside Morocco rejects.
  - Its sending key was set 2026-12-20.
  - Spec: [one place rule](../../superpowers/specs/2026-12-19-remote-place-rule-design.md).
- **[PR 269](https://github.com/proup24/10xjobs/pull/269)**, merged and deployed 2026-12-20 08:36 UTC: the one place rule follow-ups.
  - The top-level `arrangement` is computed from the openings.
  - Four wording gaps are closed: required hours, city hours, offices in two or more countries, and full examples.
  - Role kind has one shared rule.
  - A post-head rule makes an unnamed company behind a personal mailbox junk.
  - Its sending key is set and sending was on at 08:48 UTC.
  - Spec: [one place rule follow-ups](../../superpowers/specs/2026-12-20-one-place-followups-design.md).

All three changed the shared listing prompt, so a shift in decisions may come from any of them. The broken-JSON and token checks belong to PR 266 alone.

Monday is the first weekday with a LinkedIn job-board run after the deploys. Read after the 18:00 tick, once the processor backlog has drained. Every read is read-only: `pnpm --filter @xjobs/xjobs db:analyze` (section 15 covers Claude requests per call and their rejection texts), `db:match-shares` and the `supabase-dev` MCP.

## Checks

### Shared: decisions

| Check                                                                                                              | Pass                        | If it fails                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Decisions.** Share of qualified and review decisions on listings and post roles (`db:match-shares -- --days 1`). | No visible jump either way. | Read 10 of the shifted decisions before deciding. If fewer are qualified with stack as the failing rule, main technologies were lost (the known `mainStack` cost of PR 266). A shift in place or remote decisions points to PR 267 or PR 269. A rise in review for position or role kind points to PR 269: its role kind stays `sure` when the duties overrule the title, and the general "title and description disagree" rule now leaves role kind out. |

### PR 266: listing facts wrapper

Compare listing calls (`processing_attempts`, non-eval, not `post`) made after the deploy with Dec 15–16.

| Check                                                                                   | Pass                           | If it fails                                                                                                              |
| --------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Broken JSON.** Share of listing calls with a "could not be parsed as JSON" rejection. | Under 5% (was about 20%).      | Read the rejection texts. If it is still about 20%, check that the deployed engine includes PR 266.                      |
| **Output tokens.** Average output tokens per listing call.                              | Under 1,550 (was 1,840–1,890). | With broken JSON under 5%, longer documents are the cause, not rewrites. Note it; no action.                             |
| **Failed listings.** Listings that ended `failed`, by error.                            | No jump against Dec 15–16.     | An error naming `facts` (for example `facts: Invalid input`) means the model answers without the wrapper. Revert PR 266. |

### PR 267: one place rule (still open from its rollout)

| Check                                                                                                                                            | Pass                                                  | If it fails                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Office and limited remote.** Application emails sent since 2026-12-20 to roles with an office opening and a remote opening limited to a place. | None, unless the profile is inside the limit.         | Read the extraction. A remote scope missed next to an office is the PR 267 rule failing: unset the key and look. |
| **Listing-field places.** Decisions whose place comes only from the LinkedIn or Indeed location field (147 rows on 2026-12-20).                  | Unchanged: the listing field is never a remote scope. | A rise means the field is read as a scope again. Compare with the spec's decision.                               |
| **City clues.** New extractions where a city clue becomes a limit while a country clue still shows "Likely X".                                   | As designed. Note any odd case.                       | Note it for the next prompt change. No action.                                                                   |

### PR 269: one place rule follow-ups

| Check                                                                                                                                                                 | Pass                                                     | If it fails                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Arrangement.** New extractions where the top-level `arrangement` is not one of its openings' arrangements, and jobs sent to review for an arrangement disagreement. | None of either.                                          | The code path is broken: check `deriveArrangement` runs in `FactAssembler.assemble`.                                                        |
| **Moved role-kind rules.** New listings with "Technical Lead", "AI/ML", QA or tester, and product-consultant titles: their `roleKind`.                                | They read the shared rule. List them for the owner.      | Note each misread with its title and duties, for the next prompt change.                                                                    |
| **Required hours.** Application emails to roles whose required time zone the profile does not cover.                                                                  | None.                                                    | Unset `EMAIL_SENDING_KEY` (sending off) and read the extraction.                                                                            |
| **Gmail recruiter posts.** Posts read as `junk` with reason `no_clear_employer` whose way to apply is a personal mailbox.                                             | Each is an unnamed company or client. No real role lost. | A named employer read as junk means the new post-head sentence over-reaches. Read the post and decide whether to relabel or fix the prompt. |

## Revert rules

- **PR 266:** if the facts get worse, revert it. Nothing stored needs repair: the wrapper never reaches the database, and the email key does not depend on it.
- **PR 267 and PR 269:** a wrong application email first turns sending off: unset `EMAIL_SENDING_KEY` on the hosted engine. Reverting either one changes the prompt hash, so sending stays off until a new post eval passes.

## After the checks

Write the numbers under this slice and set its status to done, or to the follow-ups it needs.
