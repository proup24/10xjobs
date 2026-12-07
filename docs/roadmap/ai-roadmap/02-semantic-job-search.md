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

## Learning

### Concepts

- Lexical search: Postgres `tsvector`, `ts_rank`, BM25's ideas (term frequency, inverse document frequency, length normalization).
- Hybrid search: why lexical and semantic fail on different queries; reciprocal rank fusion (RRF) and its `k` constant vs weighted score blending.
- Pre-filtering vs post-filtering with metadata, and how an approximate index interacts with a `WHERE` clause (filtered results coming back short).
- Retrieve-then-rerank: a cheap bi-encoder recall step, then a cross-encoder that reads query and document together; top-k sizes and latency.
- Retrieval metrics: precision@k, recall@k, MRR, nDCG; building a labelled query set; why you evaluate retrieval separately from generation.
- RAG as a whole: retrieval, context assembly, generation; "lost in the middle"; contextual retrieval.

### Sources

- [Supabase: hybrid search](https://supabase.com/docs/guides/ai/hybrid-search): full-text plus vectors with RRF in Postgres.
- [Cormack et al., Reciprocal Rank Fusion (2009)](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf): the original RRF paper, short.
- [SBERT: retrieve and re-rank](https://www.sbert.net/examples/applications/retrieve_rerank/README.html).
- [bge-reranker-base model card](https://huggingface.co/BAAI/bge-reranker-base).
- [Anthropic: contextual retrieval](https://www.anthropic.com/news/contextual-retrieval): hybrid search plus reranking, measured.
- [Lewis et al., Retrieval-Augmented Generation (2020)](https://arxiv.org/abs/2005.11401) and [Liu et al., Lost in the Middle (2023)](https://arxiv.org/abs/2307.03172).
- [Pinecone: NLP for semantic search](https://www.pinecone.io/learn/series/nlp/): background reading.

### Interview questions

1. Design search for 100k job postings where users type natural language. Walk through ingestion, retrieval, ranking and evaluation.
2. How does reciprocal rank fusion work, and why use it instead of adding normalized scores?
3. Why not just use the cross-encoder on every document?
4. A user filters "remote, Europe" and gets only 3 results, though there are 40 matches. What's going on with the vector index, and how do you fix it?
5. Define recall@10 and MRR. Which matters more for a job search page, and why?
6. How did you build your eval set, and how do you keep it from overfitting to your own queries?
7. Your RAG answers are wrong. How do you tell whether retrieval or generation is at fault?

## Open questions

- Search across all of a user's matched jobs, or every in-scope job, including rejected ones (to find wrong rejections, an anti-goal)?
- Is the reranker fast enough on the box per query, or does it rerank only the top 20–50?
- Where does the eval live: a script like `processor:eval`, a Langfuse dataset (03), or both?
