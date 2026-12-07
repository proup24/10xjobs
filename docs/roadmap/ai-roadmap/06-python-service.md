# 06: Python service foundation

Status: Brief (2026-12-07). Not brainstormed.

## Goal

A Python service lives in the monorepo, is built, tested and deployed like the rest, and takes work from the engine through the Redis queue. It does one real but small task end to end, so slice 07 starts on solid ground.

## Why now

Python is in 64% of the GenAI postings; it's the owner's main gap. Week 3 starts with a few days of the language itself, then this service.

## What exists

- Nx 24 with TypeScript projects only; CI runs `nx affected` (`.github/ci/`).
- Workers on Redis queues; the hosted engine as Docker Compose on Hetzner (`deploy/engine/`).
- The `claude -p` wrapper in TypeScript.

## In scope

- Python warm-up (2–3 days): the language for a TypeScript engineer, typing, async, Pydantic, uv, pytest.
- A new app (for example `apps/tailor`): uv, FastAPI for health and admin endpoints, Pydantic models, pytest, ruff and a type checker; Nx targets for lint, test and build so `nx affected` covers it.
- The queue contract between engine and service: how the engine asks, how the service answers, retries and failures, with the contract tested on both sides.
- Calling `claude -p` from Python, with the same isolation rules as the engine (no tools, no project settings).
- A Docker image and a service in `deploy/engine/compose.yaml`, deployed by the existing workflow.
- Langfuse's Python SDK, in the same project as the engine.

## Out of scope

- The tailoring itself (07).
- Moving any existing TypeScript work to Python.

## What the owner learns

Modern Python tooling, FastAPI and Pydantic, Python in an Nx monorepo, cross-language queue contracts, and shipping a polyglot service.

## Open questions

- Does the service consume BullMQ queues directly (BullMQ has a Python port), or use a plain Redis list or stream contract?
- Does it share the engine's `claude -p` install and token, or have its own?
- Which Nx plugin, if any, for Python, or plain `nx:run-commands` targets?
