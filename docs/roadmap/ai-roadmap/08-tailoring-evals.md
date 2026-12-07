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

## Open questions

- Where do eval cases with personal data live, given `private/` stays out of git: Langfuse only, or a local file under `private/`?
- What score lets the owner use a draft as is, and what sends it back for edits?
