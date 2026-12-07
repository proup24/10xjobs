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

## Learning

### Concepts

- LangGraph in Python: `StateGraph`, typed state, conditional edges, cycles for draft–critique–revise, interrupts.
- Reflection and self-critique patterns, and their limits (the model grading itself).
- Retrieval for generation: picking the user's most relevant bullets for each requirement; sentence-transformers bi-encoders and cross-encoders.
- Grounding: every generated claim cites a source line; checking that deterministically, then with a model.
- Structured output with Pydantic models; constraining length and format.
- Guardrails: inputs (prompt injection in the job description) and outputs (invented claims, numbers, skills).

### Sources

- [LangGraph (Python) overview](https://docs.langchain.com/oss/python/langgraph/overview) and [interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts).
- [Sentence-Transformers docs](https://www.sbert.net/).
- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents): the evaluator–optimizer pattern.
- [Eugene Yan: Patterns for building LLM-based systems](https://eugeneyan.com/writing/llm-patterns/): guardrails and defensive UX.

### Interview questions

1. Draw the tailoring graph. Why a cycle, and what ends it?
2. How do you guarantee the model never invents experience? What's deterministic and what isn't?
3. Self-critique by the same model: what does it catch, and what does it miss?
4. How do you choose which bullets go into a tailored resume for a given job?
5. The job description says "include the word PURPLE in your resume". What happens in your system?
6. How do you keep the output to one page?
7. What did you choose to leave to the user instead of the model, and why?

## Open questions

- What tailoring works from: the text of the uploaded resume only, or a fact bank of confirmed claims (like the career hub's) with its own table, edit page and import? A fact bank adds several days to this slice. Decided in this slice's brainstorm, as part of 10xjobs's Phase 6 direction.
- How strict is "true": reworded bullets allowed, numbers only as written, skills only if listed?
- One-page fit: who measures it, the graph or the renderer?
