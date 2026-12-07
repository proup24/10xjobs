# 01: Job embeddings

Status: Brief (2026-12-07). Not brainstormed.

## Goal

Every in-scope job has a vector embedding of its text, computed locally on the engine with no API spend, stored in pgvector and kept current as jobs arrive or change.

## Why now

Semantic search (02), the copilot (05) and tailoring (07) all retrieve by meaning. Embeddings come first, and so does the measurement that decides whether a local model fits the Hetzner box at all.

## What exists

- Jobs: `NormalizedJob` with its versions (`NormalizedVersion`), sources and facts (`JobFacts`, `JobExtraction`) in Supabase Postgres, under the Prisma contract (`libs/database/src/contract/contract.prisma`).
- Workers on Redis queues (`docs/redis-jobs.md`); ingest and the processor run as workers on the hosted engine (`deploy/engine/compose.yaml`).
- No embeddings, no pgvector, no vector column anywhere.

## In scope

- Enable `pgvector` in Supabase and add an engine-only embeddings table (RLS on, no policies) keyed by job and its normalized version, with the model name and dimensions recorded.
- An embedding worker on the existing queue setup: embeds new and changed jobs, and a one-off backfill command for the existing ones.
- transformers.js with a small open model (bge-small or e5-small class, 384 dimensions); pick it by a short comparison on the retrieval eval set that slice 02 starts.
- What text is embedded: title, company, facts and description, and whether the description is chunked. Measure, don't guess.
- An HNSW index; a measurement of embed time per job, memory and index size on the Hetzner box.

## Out of scope

- Search itself and its UI (02).
- Hosted embedding APIs.
- Embedding users' resumes or profiles (07 decides).

## What the owner learns

Embedding models and their trade-offs (size, dimensions, max tokens, query vs document prefixes), chunking, pgvector types and HNSW vs IVFFlat indexes, running ML models in Node, and keeping a derived index in sync with its source.

## Open questions

- Does the Prisma contract express a `vector` column and its index, or does this need raw SQL in a migration (Prisma 8's handling of unsupported types)?
- Which jobs are in scope: all normalized jobs, or only those that passed the prefilter, to bound the backfill?
- Is the model loaded in its own worker or inside an existing one, given the box's memory?
- When the model changes, how are old vectors replaced: a version column and a re-embed command, like `db:renormalize`?
