# 08: Tailoring evals and rollout

Status: Brief (2026-12-07). Not brainstormed.

## Goal

Tailoring is measured before it's trusted: an eval set scores relevance and truthfulness, the bar is zero invented claims, and the service runs on the hosted engine for the owner.

## Why now

The postings ask for evals more often than for any framework but LangChain and LangGraph, and a tailored resume that invents experience breaks the project's anti-goals.

## What exists

- The tailoring graph (07), Langfuse datasets and judges (03), the deploy path (06).

## In scope

- An eval set of jobs paired with the owner's resume, stored outside git (personal data), with expected must-cover requirements.
- Scores: coverage of the job's must-haves, invented claims (deterministic check first, judge second), length and one-page fit, and a judge for relevance validated on hand-labelled drafts.
- pytest for the deterministic parts; Langfuse dataset runs for the rest; a report comparing prompt versions.
- Deploying the service on the hosted engine, traced, owner-only, with a kill switch.

## Out of scope

- Opening tailoring to other users (the API-key gate).
- Auto-applying with tailored resumes.

## What the owner learns

Designing eval sets and metrics for generation, deterministic vs judge-based scoring, regression testing prompts, and rolling out an LLM feature behind a gate.

## Learning

### Concepts

- Designing an eval set for generation: coverage of cases, edge cases, adversarial cases; size vs cost.
- Metrics for generated text: requirement coverage, faithfulness / groundedness, length, format; deterministic first, judge second.
- RAG-style metrics (faithfulness, context precision and recall) and what they assume.
- Validating judges against hand labels; agreement and the failure cases that matter most.
- Regression testing prompts; comparing versions; when a score drop blocks a release.
- Rolling out an LLM feature: gates, kill switches, monitoring after launch, collecting user feedback as labels.

### Sources

- [Ragas: metrics](https://docs.ragas.io/en/stable/concepts/metrics/): what faithfulness and context metrics measure.
- [Hamel Husain: Your AI product needs evals](https://hamel.dev/blog/posts/evals/).
- [Eugene Yan: Evaluating the effectiveness of LLM-evaluators](https://eugeneyan.com/writing/llm-evaluators/).
- [Langfuse: evaluation overview](https://langfuse.com/docs/evaluation/overview).

### Interview questions

1. How did you build the tailoring eval set, and how big is big enough?
2. "Zero invented claims": how do you measure it, and how sure are you that the measurement is right?
3. Faithfulness vs relevance: why do you need both, and which one can you check without a model?
4. Your judge says 95% good, your own reading says 70%. What do you do?
5. A new prompt raises coverage but adds one invented claim in 50 cases. Ship or not?
6. How do you roll out an LLM feature safely to a first user? What do you watch in the first week?
7. How do user edits to drafts flow back into your evals?

## Open questions

- Where do eval cases with personal data live, given `private/` stays out of git: Langfuse only, or a local file under `private/`?
- What score lets the owner use a draft as is, and what sends it back for edits?
