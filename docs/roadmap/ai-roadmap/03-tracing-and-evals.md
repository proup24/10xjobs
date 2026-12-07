# 03: Tracing and eval datasets

Status: Brief (2026-12-07). Not brainstormed.

## Goal

Every model call and every retrieval in the engine is traced in Langfuse, and the existing golden sets run as Langfuse datasets with their scores recorded per run.

## Why now

Evals and observability are what "LLMOps" means in the postings. Tracing goes in before the copilot (05), so the agent is observable from its first run.

## What exists

- The `claude -p` wrapper (`apps/xjobs/src/modules/processor/models/claude/`: runner, stream, turns), with cost and usage recorded per `ProcessingAttempt`.
- The processor golden sets and their scoring (`apps/xjobs/src/modules/processor/golden/`, `processor:eval`), with reports per model.
- `db:analyze` for processor quality.

## In scope

- Langfuse: Cloud free tier or self-hosted on the box; this slice decides by measurement and data rules.
- A tracing layer around the `claude -p` wrapper and around search (02): inputs, outputs, cost, latency, model, prompt version.
- The golden sets and 02's retrieval eval as Langfuse datasets; `processor:eval` and the retrieval eval record their runs and scores there.
- One LLM-as-judge evaluator through `claude -p`, checked against a few hand-labelled cases before it's trusted.

## Out of scope

- Replacing `processor:eval`'s own report: it stays the bar for merging processor changes.
- Prompt management in Langfuse.

## What the owner learns

Tracing LLM apps (traces, spans, generations), dataset-driven evals, LLM-as-judge and how to validate the judge, and comparing prompt or model versions by their eval runs.

## Learning

### Concepts

- Observability for LLM apps: traces, spans and generations; what to record (input, output, model, prompt version, tokens, cost, latency) and what not to (personal data).
- Datasets and experiments: a fixed set of cases, a run per prompt or model version, scores compared across runs.
- Kinds of evaluators: deterministic checks (schema, exact match, regex), reference-based metrics, LLM-as-judge, human labels.
- LLM-as-judge pitfalls: position and verbosity bias, self-preference, drift; validating a judge against human labels (agreement, precision and recall on failures).
- Offline vs online evals; regression gates in CI; error analysis before metrics (read the traces first).

### Sources

- [Langfuse: observability overview](https://langfuse.com/docs/observability/overview) and [evaluation overview](https://langfuse.com/docs/evaluation/overview).
- [Langfuse: LLM-as-a-judge](https://langfuse.com/docs/evaluation/evaluation-methods/llm-as-a-judge).
- [Langfuse: self-hosting](https://langfuse.com/self-hosting): what it needs, for the cloud-or-self-host decision.
- [Hamel Husain: Your AI product needs evals](https://hamel.dev/blog/posts/evals/).
- [Eugene Yan: Evaluating the effectiveness of LLM-evaluators](https://eugeneyan.com/writing/llm-evaluators/).
- [Eugene Yan: Patterns for building LLM-based systems](https://eugeneyan.com/writing/llm-patterns/): evals, guardrails, caching, feedback.

### Interview questions

1. What do you log for each LLM call in production, and what do you deliberately leave out?
2. How do you know a prompt change made things better, not just different?
3. When do you trust an LLM-as-judge? How did you validate yours?
4. Name three biases of LLM judges and how you counter each.
5. What's the difference between your golden set and online monitoring, and why do you need both?
6. A user reports a bad extraction. Walk through how you find the cause using traces.
7. How would you put evals in CI without making every PR slow and expensive?

## Open questions

- Cloud or self-hosted? Self-hosting Langfuse v3 needs ClickHouse, Redis and object storage: likely too heavy for the box. The cloud free tier has a monthly event limit; does the processor's volume fit, or are only eval runs and owner requests traced?
- What may leave the box: job postings are public, but resumes, emails and profiles are not. Masking, or no tracing of personal data at all?
