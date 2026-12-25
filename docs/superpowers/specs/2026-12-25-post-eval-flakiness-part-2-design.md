# Post eval flakiness, part 2

Status: draft, 2026-12-25. Revises `2026-12-21-post-eval-flakiness-design.md` (built as #284 and #286).

## Why

#275 (ML engineer or AI engineer by main duties) needs one passing post eval to print its email key. On 2026-12-25 two full runs on the same code both passed every ML/AI check, but failed on unrelated cases:

- Run 1: roleKindCheck on #117 (since accepted either kind, commit 6e8889e0 on #275).
- Run 2: roleKindCheck on #38 "Tech Lead Fullstack" (2 of 3 reads `tech_lead`), and owner-reviewed hiringKept 93.7% against a 95% bar.

The owner's goal is only to make the eval steady enough for #275 to land. The production side is out of scope: about 12% of real hiring posts get an unsure verdict on dev and go to review.

## What the investigation found ($0)

- **hiringKept:** the four misses (#41, #96, #156, #180) all got the right verdict, `hiring`, but with confidence `unsure`. hiringKept counts only a sure `hiring` as kept. In run 1, on the same prompt, #41, #96 and #156 were sure. Only #180 was unsure both times. Earlier runs had 1–2 owner-reviewed misses out of 63; the bar allows 3. Run 2 had 4: chance landing just over the line.
- **#38:** this is the case the 12-21 spec named. The prompt's example is "Full Stack Tech Lead" → `fullstack_engineer`, but a lead title with no kind word → `tech_lead`. With the kind word after "Tech Lead", the model sometimes takes the second rule. The owner left it to the retries on 12-21. Today it failed even with retries (1 right of 3).

## Approaches

**hiringKept**

|                                     | What                                                                                                                                                   | Trade-off                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| **A. Retry the misses (picked)**    | A hiring-labelled, non-borderline post that comes out `hiring (unsure)` gets two more reads. It counts as kept only if both retries are sure `hiring`. | A few cents a run. Same shape as #286's role-kind retries. A post that is always unsure still fails. |
| B. Mark repeat offenders borderline | #180 to borderline                                                                                                                                     | $0, but the next run another post flips.                                                             |
| C. Lower the bar                    | e.g. 93%                                                                                                                                               | Hides a real regression as well as noise; the 12-21 spec rejected tolerance.                         |

**#38**

|                                    | What                                                                                                                                 | Trade-off                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **A. Accept either kind (picked)** | Take #38 off roleKindCheck. Label `fullstack_engineer` kept and still scored in the roleKind accuracy line. Same as #64, #117, #187. | $0. Production keeps today's behaviour: such a title may read `tech_lead`.                                                         |
| B. Prompt fix "in either order"    | Wording change in the role-kind rule                                                                                                 | Fixes production too, but it is a prompt change inside #275 that may move other cases: the risk this work removes. Left for later. |

## Design

1. **hiringKept retries** (a PR to `main`, from `feat/post-eval-hiring-retries`):
   - Only in a full `--posts` run. A `--case` subset gets no retries, as for role kinds.
   - Which posts: verdict label `hiring`, not borderline, first read `hiring` with confidence `unsure`. A first read of `not_hiring`, `junk` or a failed read is not retried: that is a real miss.
   - Kept if both retries are sure `hiring`. Otherwise it stays a miss.
   - Only hiringKept changes. wrongSends, contactEmailExact and the role fact bars still use the first read only, as the 12-21 spec decided.
   - The report prints each retried post's reads, like the role-kind lines: `#180 hiring: unsure, sure ✓, unsure ✗ → miss`. Their cost goes in the existing `retries:` line.
   - A limit or provider stop during retries is reported as for role-kind retries ("hiring retries not run"), and an unrun retry is a miss.
2. **#38 label** (a commit on #275's branch `feat/ml-vs-ai-role`): remove `roleKindCheck` from #38's Tech Lead Fullstack role, add an owner note dated 2026-12-25, and lower the pinned count in `golden-posts.spec.ts` from 22 to 21.
3. **Then:** #275 takes `main` and runs one paid post eval (about $5). If it passes, the key goes in the PR body; if it fails, report to the owner before any further run.

## Builder's calls

- If a post needs both a role-kind retry and a hiring retry, one pair of retry reads may serve both, or they may stay separate. Either is fine; sharing saves cost.
- How the retry reads are threaded through `run-posts.ts` and `score-posts.ts` follows #286's `role-kind-retry.ts`.

## Out of scope

- The 12% unsure rate on dev and the #38 prompt wording (production quality, not eval steadiness).
- Any change to bars, thresholds or other labels.
