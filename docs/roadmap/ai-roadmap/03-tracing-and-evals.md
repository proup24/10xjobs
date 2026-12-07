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

## Open questions

- Cloud or self-hosted? Self-hosting Langfuse v3 needs ClickHouse, Redis and object storage: likely too heavy for the box. The cloud free tier has a monthly event limit; does the processor's volume fit, or are only eval runs and owner requests traced?
- What may leave the box: job postings are public, but resumes, emails and profiles are not. Masking, or no tracing of personal data at all?
