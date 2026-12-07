---
name: ai-roadmap-slice
description: Use when starting, resuming or continuing an AI roadmap slice in 10xjobs (docs/roadmap/ai-roadmap/, slices 01–08: embeddings, semantic search, tracing and evals, MCP server, copilot, Python service, resume tailoring), such as "brainstorm slice 02", "resume slice 05", "where are we on the AI roadmap", or /ai-roadmap-slice <n>.
---

# AI roadmap slice

The AI roadmap is a one-month track in which the owner learns the GenAI / LLM engineering stack by having Claude build it into 10xjobs. Each slice teaches as much as it ships: **Claude builds, the owner reviews and must understand all of it, and a slice is done only when the owner passes its interview check.**

## Write briefly _(owner, 2026-12-07)_

The owner has a reading disability and learns from what Claude writes. Every reply, in every stage:

- Short and straight to the point. One idea at a time.
- No preamble, no recap, no "what happens next" unless asked.
- Short sentences, plain words, bullets over paragraphs.
- A small example beats an explanation.
- At most one check question at a time.
- Don't pre-empt questions: the owner asks when something is unclear.

## 1. Find where the slice stands

1. Find the roadmap. It may exist only on the branch `docs/ai-roadmap` until that merges: `git branch --list 'docs/ai-roadmap'`, `git log --oneline -3 docs/ai-roadmap`. Work on that branch, or on a branch made from it, until it's on `main`.
2. Read `docs/roadmap/ai-roadmap/README.md` (decisions, constraints, "How the month works") and the slice's brief `docs/roadmap/ai-roadmap/NN-*.md`.
3. Read the slice's **Status** line and pick up at its stage:

| Status                                 | Pick up at                                                |
| -------------------------------------- | --------------------------------------------------------- |
| `Brief`                                | Stage A: concepts                                         |
| `Concepts done`                        | Stage B: recon, then the brainstorm                       |
| `Spec written (<link>)`                | Stage C: get the spec approved if it isn't, then the plan |
| `Plan written (<link>)`                | Stage D: build                                            |
| `Building (PRs …)`                     | Stage D: continue; check the PRs' state with `gh pr list` |
| `Built, interview check pending`       | Stage E: review, then the interview check                 |
| `Done (interview check passed <date>)` | Nothing; say so and offer the next slice                  |

4. Check that the slices before it are at least `Built`. If one isn't, say which, and offer to go back to it first (the slices are built in order; each depends on the one before).
5. Open with one short message: which slice, its stage, what happens now. Then do it.

**Update the Status line and the slice's row in the README table each time a stage ends**, and commit, so the next session resumes from the docs alone. Use the values in the table exactly.

## Stage A: Concepts (about 1 hour)

- Teach the brief's **Learning → Concepts** list, one concept at a time, using 10xjobs's own data and code wherever possible (real job titles, real query plans, real numbers from the database), not textbook examples.
- Point to the matching **Sources** in the brief as you go; the owner reads them.
- After each group of concepts, ask the owner one or two short questions to check understanding. Correct mistakes plainly.
- Don't run the interview questions here: they come in Stage E, after the slice is built.
- End: set the status to `Concepts done`.

## Stage B: Recon and brainstorm

- **Recon first.** Answer every open question in the brief that the repo, the database or the docs can answer: read the code, the Prisma contract, `deploy/engine/`, and the earlier slices' specs. Report what you found in a few lines.
- Then use the `superpowers:brainstorming` skill for what's left. Keep it short: the brief settles the stack. Ask only questions whose answer changes what gets built, one at a time.
- Write the spec in `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`, link it from the brief, and set the status to `Spec written (<link>)`.

## Stage C and D: Plan and build

- After the owner approves the spec, write the plan with `superpowers:writing-plans`, then build it with the usual skills, following the repo's `CLAUDE.md`. Claude writes all the code.
- Each PR description explains the slice's concepts as they appear in that PR (where the rank fusion happens, why this index, what the graph's edges mean), so the review is also learning.
- Status: `Plan written (<link>)`, then `Building (PRs #a, #b)`, then `Built, interview check pending`.

## Stage E: Review and interview check

1. **Review.** The owner reads each PR and runs it locally. Answer every "why" fully. Nothing merges until the owner can explain the PR; the owner merges.
2. **Interview check.** Ask the brief's **Interview questions** one at a time, as a real interviewer would: no hints first, then follow-up questions on the answer. Grade each answer:
   - **Holds:** correct, in the owner's own words, with a 10xjobs example. Move on.
   - **Gap:** name exactly what's missing or wrong, teach it briefly, and ask the question again later in the session.
3. When every answer holds, set the status to `Done (interview check passed YYYY-MM-DD)`, update the README row, commit, and offer the next slice.

## Settled: never reopen

These are the owner's decisions (README, "Decided" and "How the month works"). Don't offer alternatives to them in any stage:

- Everything is built inside 10xjobs. TypeScript slices first (01–05), then Python (06–08).
- **No API spend.** Every model call goes through the engine's `claude -p` wrapper. Don't propose provider SDKs (Vercel AI SDK, OpenAI, Bedrock) or hosted embedding APIs; the owner already knows them.
- Embeddings and reranking run locally. pgvector. Langfuse for tracing and evals.
- **A bigger Hetzner box is allowed** if the models don't fit; hosting cost is fine. Don't design around 4 GB as a hard limit.
- Cut order if the month slips: shrink 05 first, then cut 04. Protect 01–03 and 06–08.
- The scheduled processor keeps priority on the Claude subscription. The copilot and tailoring are owner-only until the API-key gate.
- Claude builds; the owner reviews. Don't ask the owner to write the code.

When the owner asks to change one of these, or to skip a stage: name the recorded decision it changes, and once they confirm, do it and record the change (with the date) in the README's "Decided" section, so later sessions follow the new rule.

## Repo guardrails (from `CLAUDE.md`)

- `.env*` (except `.env.example`) and `private/` are off-limits. Personal data never goes in git, fixtures or eval datasets.
- Push only feature branches (`git push -u origin <branch>`) and open PRs with `gh pr create`; never push `main`. Ask before the first push of a session.
- No Linear or ticket tracker in this repo.

## Common mistakes

| Mistake                                             | Instead                                               |
| --------------------------------------------------- | ----------------------------------------------------- |
| Starting the brainstorm before the concepts session | Stage A first, unless the status says `Concepts done` |
| Asking the owner what the repo can answer           | Recon first; ask only what changes the build          |
| Updating the status only when the slice is done     | Update and commit at the end of every stage           |
| Raising settled choices as options                  | Check "Settled" above before offering any choice      |
| Accepting a vague interview answer                  | Grade it a gap, teach, and ask again                  |
| Marking a slice done after merging                  | Done only after the interview check passes            |
