# 07: Resume tailoring graph

Status: Brief (2026-12-07). Not brainstormed.

## Goal

For a qualified job, the Python service drafts a tailored one-page resume from the user's own resume and fact bank: it picks and rewords what's true and relevant, and never adds a claim the user didn't make.

## Why now

This is Phase 6's first half ("tailor a personalized one-page resume per qualified job"), and it's where agentic patterns in Python earn their keep: drafting, critiquing and checking against rules.

## What exists

- Profiles with an uploaded resume file (`Profile.resumeKey`) and skills (`ProfileSkill`), job facts (`JobFacts`), match reasons. There is no resume text in the database and no fact bank.
- The service from 06.
- Personal data rules: resumes and the fact bank live in `private/` and the database, never in git.

## In scope

- A LangGraph (Python) graph: read the job's requirements, retrieve the relevant bullets from the user's resume and fact bank (sentence-transformers embeddings, the same retrieval ideas as 02), draft, critique against the job, revise, then a truth check that every claim traces to a source line.
- Structured output throughout (Pydantic models), with the truth check as a hard gate: a claim with no source fails the draft.
- The engine asks for a tailored resume for one job; the result is a draft the user sees in the web app, with each line's source.
- Rendering to a one-page PDF: in this slice or 08, decided in its brainstorm.

## Out of scope

- Sending or applying with it: drafts only, owner-only.
- Form filling (stays in Phase 6).
- Cover letters.

## What the owner learns

LangGraph in Python (cycles, conditional edges, reflection), retrieval for generation, grounding and citation checks, and guardrails that hold under a language model's pressure to please.

## Open questions

- What tailoring works from: the text of the uploaded resume only, or a fact bank of confirmed claims (like the career hub's) with its own table, edit page and import? A fact bank adds several days to this slice. Decided in this slice's brainstorm, as part of 10xjobs's Phase 6 direction.
- How strict is "true": reworded bullets allowed, numbers only as written, skills only if listed?
- One-page fit: who measures it, the graph or the renderer?
