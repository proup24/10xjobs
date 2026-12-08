# Job embeddings and a relevance gate (AI roadmap slice 01)

Date: 2026-12-08
Status: approved by the owner (2026-12-08)
Brief: [01: Job embeddings](../../roadmap/ai-roadmap/01-job-embeddings.md)

## Intent

Two aims, as for the whole AI roadmap:

- **Save the Claude subscription limit** _(owner)_. Today the prefilter skips only hybrid and onsite listings in countries no profile wants; every other job goes to `claude -p`, however far it is from every profile (a "Magento Developer" for a profile that wants AI engineering). Embeddings can score each new job against every published profile and, later, skip the clearly wrong ones before enrichment.
- **Learn embeddings** on real data: local models in Node, pgvector, HNSW, chunking, keeping a derived index in sync, and using similarity as a filter.

This slice builds the embeddings and the gate **in shadow mode**: every job is scored, nothing is skipped, and a report shows what a cutoff would save and what it would lose. Turning the gate on is a later step.

## Goals

- Every new listing and LinkedIn post is embedded locally, with no API spend, and stored in pgvector, kept current as jobs change.
- Every published profile has vectors: one from its own fields, plus its recent qualified jobs.
- Every new listing and post gets a relevance score against every published profile: its best score and which profile gave it.
- A read-only report sets the scores against the matcher's verdicts, per profile and in total.
- Measurements of the model on the hosted box: embed time, memory, index size.

## Non-goals

- Skipping any job. The gate stays in shadow mode.
- Search and its UI: postponed to slice 02 _(owner)_.
- Gating posts: posts are scored for the report only _(owner)_.
- Embedding resumes (slice 07 decides).

## Anti-goals

- **Missing right jobs.** Every design choice errs toward passing a job: a job would be skipped only below every profile's cutoff; a profile without enough history has no cutoff; a missing score means pass.
- **Stalling the pipeline.** In shadow mode, nothing waits on embeddings. A down embed worker must never delay processing.
- **Leaking between users.** Scores and vectors are engine-only; no user sees another user's profile vectors, history or scores.

## Constraints

- No API spend: the model runs locally _(owner, 2026-12-08: local over a hosted embedding API)_. A bigger Hetzner box is allowed if the measurement asks for one.
- Cloud (hundreds of profiles) and self-hosted (one profile) alike _(owner)_.
- Multi-tenancy: new tables are engine-only (RLS on, no policies). Personal data stays out of git: no profile text or job text in fixtures from production.
- The Prisma contract is the only schema source. Prisma 8 has a pgvector extension pack, `@prisma/orm-extension-pgvector` (8.0.0-rc.21, the installed RC): registered in `libs/database/prisma.config.ts`, it lets the contract declare `pgvector.Vector(length: 384)`. The HNSW index goes in through a `rawSql` migration step if the contract can't declare it. Similarity queries use raw SQL.

## Approaches considered (where the embedding runs)

1. **Inside the existing worker process.** No new container, but the model (~130–300 MB loaded) shares memory with the processor on a 4 GB box, and a burst of embeddings slows every other worker.
2. **Its own worker container, on its own BullMQ queue.** Picked _(owner)_. Memory is separate and measurable, it restarts alone, and self-hosters run one more container.
3. **A separate embedding HTTP service.** Overkill now; it would pay off only if the Python service (06–08) shared the model, and it can load its own.

Also decided against: a hosted embedding API (spend, and every self-hoster would need a key) _(owner)_.

## Design

### Embedding worker

- A new worker role `embed` (`WORKER_ROLE=embed`, an `npx nx worker-embed xjobs` target, and an `embed` service in `deploy/engine/compose.yaml`). The hosted `worker` (role `all`) does not load the model; `worker-all` for local and self-hosted use includes it.
- Model: transformers.js (`@huggingface/transformers`) running an ONNX model on the CPU, loaded once per process. **Start with `bge-small-en-v1.5`** (384 dimensions, 512 tokens). _(Claude's call.)_
- A BullMQ `embed` queue. Ingest enqueues a job id when a listing or post is created or its normalized version changes. A sweeper catches anything missed (no embedding for the job's current version), the same way the processor's sweeper does.
  - _Amended 2026-12-08 (builder ruling):_ the sweeper looks only at open jobs first seen within the last 30 days. Older or closed jobs are never re-embedded, so retention can't start a delete-and-re-embed loop, and the first sweep doesn't embed the whole history.
- Embedded jobs: `NormalizedJob` with `kind IN ('job','post')`, `status = 'active'`, that the processor would read (its channels, `PROCESSOR_CHANNELS`): the gate can only save calls on those. Ashby- and Greenhouse-only listings never reach `claude -p` and are not embedded. Post roles (`post_role`) are not embedded. _(Claude's call.)_
- Indeed listings go to Claude and are matched like LinkedIn listings (`hasLinkedInSourceSql` tests every `PROCESSOR_CHANNELS` channel, Indeed included), so they count like any listing. _(Corrected 2026-12-08: the builder check had read an old comment.)_

### What text is embedded

- The gate runs before enrichment, so there are no extracted facts: **title, company, location and `descriptionText`** only.
- Descriptions are long: in the owner's career database (23.5k jobs) the median is about 580 tokens, the top quarter over 870, the top tenth over 1,400; more than half exceed 512.
- **Chunks** of about 300 tokens with about 50 tokens of overlap; each chunk starts with the title and company. A job's similarity to a target is its **best chunk's** similarity. _(Claude's call; the model comparison below also measures truncation and a long-context model.)_

### Storage

- `CREATE EXTENSION vector` (in Supabase's `extensions` schema).
  - _Amended 2026-12-08 (builder ruling):_ the Prisma pgvector pack creates the extension in `public`, so the app migration moves it into `extensions` when that schema exists (Supabase), and keeps `extensions` on the search path.
- `job_embeddings` (engine-only): job id, the normalized version it was built from, model name, chunk index, text hash, `vector(384)`, created at. Unique on (job, model, chunk index). Chunk index `-1` holds the **job vector**: the normalized mean of the job's chunk vectors. An HNSW index with `vector_cosine_ops` over the job vectors only (partial index); distance is cosine (`<=>`).
- `profile_embeddings` (engine-only): profile id, the profile's `matchVersion` it was built from, model name, text hash, `vector(384)`.
- `job_relevance` (engine-only): job id, model, best score, best profile id, the score per kind (from profile text, from qualified jobs), scored at. One row per job and model; the profile id is engine-only data.
- A changed job version or a new model makes the rows stale; the worker replaces them. Old models' rows are deleted by a command once a new model is chosen.

### Retention _(owner, 2026-12-08)_

The embeddings tables must stay near one month of jobs, whatever the user base. A daily sweep on the `embed` worker:

- **Chunk vectors:** deleted 30 days after the job was first seen (the report's window).
- **Job vectors:** kept while the job is open and active, or while any profile's B uses it; deleted otherwise once older than 30 days.
- **Closed, expired or merged jobs:** their chunk vectors go at once; the job vector stays only while a B uses it.
- `job_relevance` rows follow their job vector. `profile_embeddings` rows of deleted or unpublished profiles go at once.
- _Amended 2026-12-08 (builder ruling), replacing the closed-jobs bullet above:_ the report scores every job first seen in the last 30 days, closed ones included, so the sweep follows the 30-day window, not the job's status:
  - Nothing of a job first seen within the last 30 days is deleted, whatever its status.
  - Past 30 days, its chunk vectors go.
  - Past 30 days, its job vector and its `job_relevance` row go, unless the job is open and active or in some profile's B.
  - `profile_embeddings` rows of deleted or unpublished profiles still go at once.
  - Cost: closed jobs keep their rows for up to 30 days instead of losing their chunks at once.
- The report and the backfill never reach past 30 days, so nothing they need is swept. Size check: about 9 KB a job (5 chunks and the job vector), so 100k jobs would be about 900 MB without this sweep.

### Profile vectors (A and B) _(owner: both)_

- **A, profile text:** built from the profile's `position`, seniorities and skills (ordered by importance, then mastery), embedded once, and again when `matchVersion` changes.
- **B, qualified jobs:** the profile's `JobMatch` rows with outcome `qualified` or `review` and `profileVersion` equal to the profile's current `matchVersion` (older verdicts describe an old profile), the most recent 200 by `decidedAt`. Their job embeddings are already stored; nothing new is embedded.
- A job's score for a profile = the higher of: its similarity to the profile text (the job's best chunk against the profile vector), and its similarity to the nearest of the profile's B jobs (**job vector against job vector**, never chunk against chunk, so shared boilerplate such as benefits or equal-opportunity text can't pair unrelated jobs). _(Claude's call.)_
- B holds listings only. A qualified post role has no vector of its own and its parent post mixes several roles, so it is left out of B. _(Claude's call.)_
- Scale: B is answered with one exact query: the job's vector against the job vectors of every profile's B (at most 200 per profile), grouped by profile, keeping each profile's best. Exact, not the HNSW index, because a filtered approximate search can come back short; at 200 per profile this is a few milliseconds even for hundreds of profiles. The HNSW index stays for slice 02's search. A is a brute-force comparison against every profile vector (under 1 ms for hundreds). _(Claude's call.)_

### Relevance score

- After a job is embedded, it is scored against every published profile, and `job_relevance` stores the best score and profile.
- The score is never read by the prefilter or the processor in this slice.

### Proposed cutoff (computed by the report, not enforced)

- Per profile: the lowest score among that profile's B jobs, minus a margin (start at 0.05). Each B job's own score is computed **without itself** in B (leave-one-out); otherwise its nearest B job is itself and every score is 1.0. _(Claude's call.)_
- A profile with fewer than 20 B jobs has no cutoff: any job it might want passes.
- A job would be skipped only when it is below the cutoff of **every** published profile and no profile is without a cutoff.
- When the gate goes live (later), a random 2% of would-be-skipped jobs still go to Claude, so a gate that drifts narrower shows up as skipped-but-qualified jobs. _(Recorded here for the later step; not built now.)_

### Shadow report

A read-only command, `pnpm --filter @xjobs/xjobs db:gate-report -- [--days <n>] [--model <name>] [--margin <m>]` (default 30 days), like `db:analyze`:

- Per kind (listings, posts) and in total: jobs scored, jobs that would be skipped, Claude calls that would be saved.
- **Lost jobs:** would-be-skipped jobs that any profile's matcher qualified or sent to review. The bar is zero; each one is listed with its scores.
- Per profile: B size, cutoff, would-be skips.
- Historical scoring must not cheat. For a job first seen at time T, everything is computed **as of T**: its B neighbours, each profile's B, its cutoff and the 20-job minimum use only verdicts decided before T, and never the job itself. Early jobs in the window will mostly fall under "no cutoff"; the report says how many. _(Claude's call.)_
- Posts have no verdict of their own (the matcher decides post roles only). A post counts as **lost** when any of its roles was qualified or sent to review for any profile. _(Claude's call.)_

### Model comparison

- The report runs for `bge-small-en-v1.5` (chunked), the same model truncated to 512 tokens, `e5-small-v2` (with its `query:` / `passage:` prefixes), and `gte-small` (mean pooling). All four are 384 dimensions, so they share the `vector(384)` column; a long-context model (512 or 768 dimensions) would need its own column and is left out. _(Claude's call, 2026-12-08.)_. The pick is the model with the most calls saved at zero lost jobs. The comparison runs on the backfilled history with each model's rows stored side by side (the model name is part of every key).

### Backfill

- A one-off command embeds and scores the listings and posts first seen in the last 30 days, oldest first, so the report has history from day one. Remote use needs `XJOBS_ALLOW_REMOTE_DB=1`, like the other `db:` commands.

### Measurements

On the hosted box: model load time and resident memory of the `embed` container, embed time per job (median, p95), jobs per minute during the backfill, and `job_embeddings` table and index size. Recorded in the PR and in `deploy/engine/README.md`; if memory leaves too little headroom, the box is resized (allowed).

## Left to the builder

- The exact chunker (token counting with the model's own tokenizer).
- The queue and sweeper intervals, concurrency of the `embed` worker.
- How the report prints (follow `db:analyze`).
- How the model files are cached in the container (baked into the image or downloaded to a volume on first start).

## Testing

- Unit tests for chunking, profile text building, scoring (A and B, best of), the cutoff rule and the no-cheat history rule, with a fake embedder.
- One integration test that loads the real model and checks that a related pair of job texts scores higher than an unrelated pair.
- Migration tests as for other migrations; RLS on with no policies for the new tables.
