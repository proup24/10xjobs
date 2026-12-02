# AI search terms and vocabulary

Date: 2026-12-02
Status: approved 2026-12-02
Size: small change

## Intent

The owner is adding AI Engineer and LLMOps profiles (gateways, evals, tracing; not GPU serving) and wants AI-flavoured fullstack and product roles to match his fullstack profile. Most of that is profile settings, kept outside the repo. Two gaps can't be fixed with settings:

1. **Unmatched AI tools.** The processor finds AI tools that have no approved tech tag, so the stack check can't compare them with a profile's skills. From 30 days of job requirements on dev:

   | Tool     | Jobs | Of which AI or ML roles | State today                                                                         |
   | -------- | ---- | ----------------------- | ----------------------------------------------------------------------------------- |
   | Bedrock  | 141  | 72                      | `bedrock` is approved, but 136 came in as proposed `aws_bedrock` / `amazon_bedrock` |
   | Langfuse | 83   | 77                      | proposed                                                                            |
   | LLMOps   | 31   | 25                      | proposed (`llmops`, `mlops_llmops`)                                                 |

2. **Unsearchable AI tools.** A technology is searched only if `TECHNOLOGY_TERMS` gives it a search wording. Langfuse, Bedrock and LLMOps have none, so a profile listing them collects nothing extra for them.

## Goals

- **Vocabulary (dev data, with `db:vocab`):** approve `langfuse` and `llmops`. Alias `aws_bedrock` and `amazon_bedrock` to `bedrock`, and `mlops_llmops` to `llmops`. The seed also gains `langfuse` and `llmops` _(found while planning)_: every searchable term must be a seeded tag. The seed never changes an existing row's status, so dev still needs `db:vocab`.
- **Search wording (code):**

  | Tag        | Search wording                                                                                                        |
  | ---------- | --------------------------------------------------------------------------------------------------------------------- |
  | `langfuse` | `langfuse`                                                                                                            |
  | `bedrock`  | `aws bedrock`, `amazon bedrock` (bare "bedrock" was dropped on 2026-11-21 as ambiguous; the longer wordings fix that) |
  | `llmops`   | `llmops`                                                                                                              |

## Non-goals

- No new position. A Forward Deployed position was considered and dropped _(user)_: 189 of 345 Forward Deployed jobs are already labelled `ai_engineer` and 62 `fullstack_engineer`, which the owner's AI and fullstack profiles cover, and he is unsure he wants FDE roles specifically.
- No change to how the matcher compares roles: a profile still has one position. Accepting nearby role labels when a job's stack is clearly AI is a possible later slice, decided on evidence.
- "Evals" is not searched: only 11 jobs in 30 days list it as a technology.
- LlamaIndex, CrewAI, LangSmith and LiteLLM are not made searchable here. Nobody's profile needs them yet; approving them as vocabulary is fine on its own.

## Anti-goals

- A term that pulls in non-engineering jobs, or splits a profile's LinkedIn keyword into more runs and so costs more Apify spend. The rollout checks both.

## Approaches

- **Settings, vocabulary and a few search wordings _(picked)_.** Covers most of the gap with no change to matching.
- Settings only: no code, but Bedrock jobs never match and the LLMOps tools are never searched.
- Also accepting nearby role labels in the matcher: wins back the roughly 40% of AI-titled jobs labelled backend, fullstack or ml, but changes every user's decisions and goes against one position per profile. Deferred.

## Rollout

1. Run the `db:vocab` steps on dev (owner, with the main `.env`) before or with the merge, because a profile can only list approved tags.
2. `QUERY_SEARCH_RECIPE_VERSION` goes from 14 to 15.
3. After the engine deploys, `db:regenerate` on dev. Compare builder counts per channel before and after: an extra LinkedIn run per tick is the cost signal.
4. A week later, `db:spellings -- --days 7`: drop a wording that brings in almost nothing, with another version bump.

## Left to the builder

- Whether an approval or alias also codes requirements in jobs already extracted, or only new extractions. If only new ones, say so in the PR. Old jobs are not reprocessed for this _(user)_.
- Tests: the spellings and packer specs that list searchable terms, and the web value-list `searchable` flag.
