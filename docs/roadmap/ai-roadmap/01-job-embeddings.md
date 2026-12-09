# 01: Job embeddings

Status: Built, interview check pending ([plan](../../superpowers/plans/2026-12-08-job-embeddings-relevance-gate.md)).

## Goal

Every in-scope job has a vector embedding of its text, computed locally on the engine with no API spend, stored in pgvector and kept current as jobs arrive or change. A relevance gate scores each new job against every published profile, in shadow mode, to show how many `claude -p` calls it could save before enrichment without losing a right job.

## Why now

Semantic search (02), the copilot (05) and tailoring (07) all retrieve by meaning. Embeddings come first, and so does the measurement that decides whether a local model fits the Hetzner box at all.

The owner's pain today is the Claude subscription limit _(owner, 2026-12-08)_: the prefilter skips only hybrid and onsite jobs in countries no profile wants, so every other job, however far from any profile, goes to `claude -p`. A gate on embeddings can skip the clearly wrong ones.

## What exists

- Jobs: `NormalizedJob` with its versions (`NormalizedVersion`), sources and facts (`JobFacts`, `JobExtraction`) in Supabase Postgres, under the Prisma contract (`libs/database/src/contract/contract.prisma`).
- Workers on Redis queues (`docs/redis-jobs.md`); ingest and the processor run as workers on the hosted engine (`deploy/engine/compose.yaml`).
- No embeddings, no pgvector, no vector column anywhere.

## In scope

- Enable `pgvector` in Supabase and add an engine-only embeddings table (RLS on, no policies) keyed by job and its normalized version, with the model name and dimensions recorded.
- An embedding worker on the existing queue setup: embeds new and changed jobs, and a one-off backfill command for the existing ones.
- transformers.js with a small open model (bge-small or e5-small class, 384 dimensions); pick it by a short comparison on the gate's shadow report (how well scores separate qualified from rejected jobs).
- What text is embedded: title, company, facts and description, and whether the description is chunked. Measure, don't guess.
- An HNSW index; a measurement of embed time per job, memory and index size on the Hetzner box.
- **Relevance gate, shadow mode** _(owner, 2026-12-08)_, for the cloud and self-hosted alike: each published profile's target is embedded (again when it changes); each new job is scored against every profile before the processor, and keeps its best score and that profile. Nothing is skipped yet. A report sets the scores against `JobMatch` verdicts: the calls a cutoff would save, and the qualified jobs it would lose (the bar is none).
- Proposed cutoff, per profile: the lowest score among that profile's qualified jobs, minus a margin; a profile with too few verdicts has no gate. A job would be skipped only below every profile's cutoff. Turning the gate on is a later step, once the report shows it safe.
- The gate runs before enrichment, so its job text has no extracted facts: title, company, location and description only.

## Out of scope

- Search itself and its UI (02), postponed there _(owner, 2026-12-08)_.
- Skipping jobs for real: the gate stays in shadow mode in this slice.
- Hosted embedding APIs.
- Embedding users' resumes or profiles (07 decides).

## What the owner learns

Embedding models and their trade-offs (size, dimensions, max tokens, query vs document prefixes), chunking, pgvector types and HNSW vs IVFFlat indexes, running ML models in Node, and keeping a derived index in sync with its source.

## Learning

### Concepts

- What an embedding is: a fixed-length vector where closeness means similar meaning; why it beats keywords for paraphrase and loses on exact terms (a version number, a rare acronym).
- Similarity measures: cosine, dot product and L2 distance; why normalized vectors make cosine and dot product equal; pgvector's operators (`<=>`, `<#>`, `<->`).
- Bi-encoders vs cross-encoders; model size, dimensions, max input tokens; query and document prefixes (e5's `query:` / `passage:`, bge's query instruction); how to read the MTEB leaderboard.
- Chunking: whole document vs chunks, chunk size and overlap, and what a long job description loses when it's truncated to 512 tokens.
- Approximate nearest neighbour indexes: HNSW (graph layers, `m`, `ef_construction`, `ef_search`) vs IVFFlat (lists, probes); recall vs speed vs memory.
- Keeping a derived index in sync: versioning vectors by model and text, re-embedding, backfills.
- Similarity as a filter: thresholds, calibrating a cutoff on labelled verdicts, the cost of a false skip vs a wasted call, shadow mode before enforcing.

### Sources

- [pgvector README](https://github.com/pgvector/pgvector): types, operators, HNSW and IVFFlat.
- [Supabase: HNSW indexes](https://supabase.com/docs/guides/ai/vector-indexes/hnsw-indexes).
- [Pinecone: HNSW explained](https://www.pinecone.io/learn/series/faiss/hnsw/).
- [Transformers.js docs](https://huggingface.co/docs/transformers.js/index): running models in Node.
- [bge-small-en-v1.5 model card](https://huggingface.co/BAAI/bge-small-en-v1.5): prefixes, dimensions, limits.
- [MTEB leaderboard](https://huggingface.co/spaces/mteb/leaderboard): comparing embedding models.

### Interview questions

1. Explain what an embedding is to a backend engineer who has never used one. When does keyword search beat it?
2. Cosine similarity vs dot product: when are they the same, and why do many pipelines normalize vectors?
3. How do you choose an embedding model for a product? Name four criteria and how you'd test the choice on your own data.
4. HNSW vs IVFFlat: how does each work, and what do you trade when you raise `ef_search`?
5. Your job descriptions average 900 tokens and your model takes 512. What are your options, and what does each cost?
6. You switch embedding models in production. Walk through the migration without downtime or mixed results.
7. Why did you run embeddings locally instead of calling an API? What would make you switch?
8. You use embeddings to skip jobs before an LLM reads them. How do you set the cutoff, and how do you prove it never drops a right job?

## Open questions

- Does the Prisma contract express a `vector` column and its index, or does this need raw SQL in a migration (Prisma 8's handling of unsupported types)?
- Which jobs are in scope: all normalized jobs, or only those that passed the prefilter, to bound the backfill?
- Is the model loaded in its own worker or inside an existing one, given the box's memory?
- When the model changes, how are old vectors replaced: a version column and a re-embed command, like `db:renormalize`?
