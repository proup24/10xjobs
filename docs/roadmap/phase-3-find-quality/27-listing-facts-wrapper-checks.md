# 27: Listing facts wrapper checks

Date: 2026-12-20
Status: planned for Monday 2026-12-21, on `10xjobs-dev`

## Why

[PR 266](https://github.com/proup24/10xjobs/pull/266), merged 2026-12-19, has listing calls answer under one top-level field, `facts`. Before it, about 20% of listing calls (Dec 15–16) returned JSON that could not be parsed, and the model wrote the whole document again in the same call. The golden eval showed the gain (rejected calls 18% to 2–3%, output tokens down about 25%) and one known cost: `mainStack` at 0.885 against its 0.90 bar, which the owner accepted. These checks confirm the gain on real listings and catch a drop in fact quality.

Spec: [listing answers under one `facts` field](../../superpowers/specs/2026-12-17-listing-single-field-design.md).

[PR 267](https://github.com/proup24/10xjobs/pull/267) changed the shared listing prompt after PR 266 and deployed with it, so a shift in decisions on Monday may come from either. The broken-JSON and token checks belong to PR 266 alone.

Monday is the first weekday with a LinkedIn job-board run after the deploy. Read after the 18:00 tick, once the processor backlog has drained. Every read is read-only: `pnpm --filter @xjobs/xjobs db:analyze` (section 15: Claude requests per call and their rejection texts) and the `supabase-dev` MCP.

## Checks

Compare listing calls (`processing_attempts`, non-eval, not `post`) made after the deploy with Dec 15–16.

| Check                                                                                               | Pass                           | If it fails                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Broken JSON.** Share of listing calls with a "could not be parsed as JSON" rejection.             | Under 5% (was about 20%).      | Read the rejection texts. Still about 20%: check that the deployed engine includes PR 266.                                                                                                                      |
| **Output tokens.** Average output tokens per listing call.                                          | Under 1,550 (was 1,840–1,890). | With broken JSON under 5%, longer documents are the cause, not rewrites: note it, no action.                                                                                                                    |
| **Failed listings.** Listings that ended `failed`, by error.                                        | No jump against Dec 15–16.     | An error naming `facts` (for example `facts: Invalid input`): the model answers without the wrapper. Revert PR 266.                                                                                             |
| **Decisions.** Share of qualified and review decisions on listings (`db:match-shares -- --days 1`). | No visible jump either way.    | Fewer qualified, with stack as the failing rule: main technologies lost (the known `mainStack` cost of PR 266). A shift in place or remote decisions points to PR 267. Read 10 such rejections before deciding. |

## Revert rule

If the facts get worse, revert PR 266. Nothing stored needs repair: the wrapper never reaches the database, and the email key does not depend on it.

## After the checks

Write the numbers under this slice and set its status to done, or to the follow-up it needs.
