# 02: Semantic job search

Status: Brief (2026-12-07). Not brainstormed.

## Goal

A user can search their jobs in plain language ("remote TypeScript roles building AI agents that accept Morocco") and get the right jobs first, through hybrid retrieval, filters and reranking, with a retrieval eval that proves it.

## Why now

This is the core of RAG, the skill in 41% of the GenAI postings, and the copilot (05) uses it as its main tool.

## What exists

- Embeddings from slice 01.
- The web app's job pages, built from `components/ui` and theme tokens (`apps/web/DESIGN.md`), reading matches through the engine API.
- `JobMatch` and `JobDecision` (applied, not for me, expired): the owner's own labels, the ground truth for a retrieval eval.

## In scope

- An engine endpoint: full-text search (Postgres `tsvector`) plus vector search, fused with reciprocal rank fusion, filtered by the user's profile scope and facts (arrangement, seniority, place), then reranked by a local cross-encoder (bge-reranker class, transformers.js).
- A search box on the web app's jobs page, with each result showing why it ranked.
- A retrieval eval: queries written by the owner, with the jobs that should come back, drawn from `JobDecision`; reports recall@k and MRR for keyword only, vector only, hybrid and hybrid with reranking. The eval data holds no personal data and is reproducible from the database.

## Out of scope

- Query rewriting with an LLM (the copilot does it in 05).
- Changing how matching qualifies jobs: search ranks what exists, the matcher still decides.

## What the owner learns

Hybrid retrieval, rank fusion, metadata filtering under RLS, cross-encoder reranking, and retrieval metrics: the part of RAG that decides answer quality.

## Open questions

- Search across all of a user's matched jobs, or every in-scope job, including rejected ones (to find wrong rejections, an anti-goal)?
- Is the reranker fast enough on the box per query, or does it rerank only the top 20–50?
- Where does the eval live: a script like `processor:eval`, a Langfuse dataset (03), or both?
