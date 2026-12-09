# AI roadmap

Date: 2026-12-07
Status: all slices briefed, none brainstormed

## Intent

A one-month track, at about 4 hours a day (about 120 hours), that builds the GenAI / LLM engineering stack into 10xjobs as real features. It has two aims, equal in weight:

- **10xjobs gets better at finding and applying:** semantic search over jobs, a copilot that explains and acts on the pipeline, and Phase 6's tailored resumes.
- **The owner learns the stack that GenAI / LLM engineering roles ask for**, by building it in a real product with real data, not a tutorial.

The stack was chosen from 1,053 GenAI / LLM Ops postings in the owner's job database (career hub, 2026-12-07), as a share of postings that mention each skill:

| Skill                    | Share | Here                      |
| ------------------------ | ----- | ------------------------- |
| Python                   | 64%   | slices 06–08              |
| TypeScript               | 49%   | slices 01–05              |
| RAG / retrieval          | 41%   | slices 01–02, 07          |
| Agents / agentic         | ~25%  | slices 05, 07             |
| Evals                    | 22%   | slices 02, 03, 08         |
| MCP                      | 19%   | slice 04                  |
| LangChain / LangGraph    | 18%   | slices 05, 07 (LangGraph) |
| Vector databases         | 14%   | slice 01 (pgvector)       |
| Tool calling             | 14%   | slices 04–05              |
| FastAPI                  | 9%    | slice 06                  |
| Observability (Langfuse) | 7%    | slice 03                  |

## How this folder works

Same as the phases: each slice is a short brief covering the goal, what exists, what's in and out of scope, what the owner learns, and the open questions. When a slice's turn comes, it gets its own brainstorm and spec in `docs/superpowers/specs/`, then a plan and PRs. Because the clock is short, a slice's brainstorm should be quick: the briefs already settle the stack.

A slice's Status moves through `Brief`, `Concepts done`, `Spec written`, `Plan written`, `Building`, `Built, interview check pending` and `Done (interview check passed <date>)`, updated at the end of each stage; the `ai-roadmap-slice` skill (`.claude/skills/ai-roadmap-slice/`) starts or resumes a slice from it.

Each brief also has a **Learning** section: the concepts to understand before reviewing the slice's code, a few checked sources (official docs, original papers, well-known posts), and interview-style questions.

## How the month works _(user, 2026-12-07)_

- **Claude builds every slice; the owner reviews and understands all of it.** Nothing merges until the owner can explain the code in the PR.
- **Each slice, in order:**
  1. **Concepts first:** the owner reads the slice's Learning section; Claude explains the concepts on 10xjobs's own data and answers questions.
  2. **Build:** brainstorm, spec, plan and PRs, as for any slice. Claude writes the code.
  3. **Review:** the owner reads every PR, asks why for anything unclear, and runs it locally.
  4. **Interview check:** the owner answers the slice's interview questions in their own words, in writing or out loud with Claude acting as interviewer. Claude points out gaps and wrong answers; a slice is done when every answer holds.
- **The hour budgets in the table are the owner's time**: learning, review and the interview check, about 4 hours a day.

## Slices

| #   | Slice                                                  | Week | Budget | Status                         |
| --- | ------------------------------------------------------ | ---- | ------ | ------------------------------ |
| 01  | [Job embeddings](01-job-embeddings.md)                 | 1    | ~14 h  | Built, interview check pending |
| 02  | [Semantic job search](02-semantic-job-search.md)       | 1    | ~14 h  | Brief                          |
| 03  | [Tracing and eval datasets](03-tracing-and-evals.md)   | 2    | ~8 h   | Brief                          |
| 04  | [10xjobs MCP server](04-mcp-server.md)                 | 2    | ~8 h   | Brief                          |
| 05  | [Job copilot agent](05-job-copilot.md)                 | 2    | ~14 h  | Brief                          |
| 06  | [Python service foundation](06-python-service.md)      | 3    | ~14 h  | Brief                          |
| 07  | [Resume tailoring graph](07-resume-tailoring-graph.md) | 3–4  | ~28 h  | Brief                          |
| 08  | [Tailoring evals and rollout](08-tailoring-evals.md)   | 4    | ~14 h  | Brief                          |
|     | Buffer                                                 |      | ~6 h   |                                |

The slices are built in order. 03 comes before 04 and 05 so the agent is traced from its first run. 06 to 08 are Phase 6's resume tailoring (see [the roadmap](../README.md)); this track replaces that part of Phase 6, and form filling stays in Phase 6.

## The stack

**TypeScript (weeks 1–2), in the engine (`apps/xjobs`) and the web app (`apps/web`):**

- Embeddings computed locally, with transformers.js and a small open model (bge-small or e5-small class), in an engine worker.
- pgvector on Supabase Postgres, next to Postgres full-text search: hybrid search, fused, then reranked by a local cross-encoder.
- LangGraph.js for the copilot: graph state, routing, a tool loop, checkpointing, a human approval step.
- The Model Context Protocol TypeScript SDK for the 10xjobs MCP server.
- Langfuse for tracing and eval datasets.

**Python (weeks 3–4), a new service in the monorepo:**

- uv, FastAPI, Pydantic, pytest.
- LangGraph (Python) for the tailoring graph.
- sentence-transformers for matching resume bullets to a job's requirements.
- Langfuse (Python SDK), the same project as the engine.
- Its own Docker container on the Hetzner box, called by the engine through the Redis queue.

## Decided _(user, 2026-12-07)_

- **Everything is built inside 10xjobs**, not in a separate repo. Python is a second service in the monorepo.
- **TypeScript first, then Python.** Weeks 1–2 build on the owner's strengths; weeks 3–4 add Python, the most-requested language in the postings.
- **No new API spend.** Every model call goes through the engine's existing `claude -p` wrapper on the owner's subscription (slice 02b of Phase 3 stays in force). Provider SDKs (Vercel AI SDK, OpenAI, Bedrock) and model switching are left out: the owner already knows them and they cost money.
- **About 4 hours a day for a month**, alongside applying to jobs.
- **A bigger Hetzner box is allowed** if slice 01's measurement shows the local models don't fit in 4 GB next to the workers. Hosting cost is fine; API spend is not.
- **Cut order if the month slips:** the Python half (06–08) and the retrieval core (01–03) are protected. The copilot (05) shrinks first, to a simpler agent (fewer steps, read-only tools). The MCP server (04) is cut next, with the copilot calling the same tool code in-process.

## Decided _(my proposals, agreed in the brainstorm)_

- **Slice 01 adds a relevance gate** _(owner, 2026-12-08)_: embeddings score new jobs against every published profile before `claude -p`, to save the subscription limit, cloud and self-hosted. Shadow mode first; search stays in slice 02. The owner reopened slice 01's choices for its brainstorm; any change is recorded here.
- **Embeddings and reranking run locally and free**, because a hosted embedding API is spend. Quality is checked by slice 02's retrieval eval, not assumed.
- **LangGraph's model calls go through `claude -p`**, returning JSON that the graph validates. The graph runs the tool loop itself instead of relying on a provider's native tool calling. This is more work than a ready-made chat model, but it's free and teaches how an agent loop works.
- **Langfuse** is the one tracing and evals tool, shared by both languages.
- **The scheduled processor keeps priority on the Claude subscription.** Copilot and tailoring requests wait for it, never the reverse, and the processor's weekly stop (`PROCESSOR_WEEKLY_STOP_AT`) and usage-limit pause apply to them too.
- **Retrieval eval labels:** slice 02 uses the owner's `JobDecision` rows; if there are too few applied jobs to show a difference, it imports the owner's labels from the career hub.
- **Left out:** provider SDKs, Bedrock, Azure, CrewAI, AutoGen, LlamaIndex, fine-tuning, model serving, Databricks. Each appears in under 6% of the postings, or needs spend, or both. Azure (21%) is the one worth a later day if the owner aims at Microsoft-heavy roles.

## Constraints

- **The subscription is for dogfooding.** Anything that calls `claude -p` on a user's request (the copilot, tailoring) is owner-only (`ADMIN_USERS`) until the roadmap's API-key gate is passed.
- **Multi-tenancy holds.** Embeddings of jobs are engine-only data; anything a user owns (their searches, copilot threads, tailored resumes) carries `userId` and RLS, as the conventions require. The copilot's tools act only within the asking user's data.
- **Personal data stays out of git.** Resumes and the fact bank live in `private/` and in the database, never in fixtures or eval datasets committed to the repo.
- **The anti-goals apply.** Search and the copilot must not hide right jobs; tailoring must never invent experience or send anything by itself.
- **The Hetzner box is small (4 GB).** Slice 01 measures whether the local models fit next to the workers before anything else depends on it; if not, the box is resized (allowed, above).

## Exit criteria

- Semantic search is live on the web app, with a retrieval eval showing it finds the owner's applied jobs better than keyword search alone.
- The owner uses the copilot and the MCP server in daily job hunting, with every run traced in Langfuse.
- The Python service tailors a resume for a qualified job, passes its eval set with no invented claim, and runs on the hosted engine.
- Each slice leaves something the owner can show in an interview: a trace, an eval report, a graph diagram, a PR.
