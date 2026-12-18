# Listing answers under one `facts` field

Date: 2026-12-17
Status: approved by the owner (2026-12-17); the revision at the end waits for approval

## Intent

Cut Claude usage without losing a job. On Dec 14–16, 24% of listing calls (1,439 of 5,892) returned a `StructuredOutput` answer that could not be parsed as JSON, and the model wrote the whole document again inside the same call. A clean call writes about 1,550 output tokens, a call with one rewrite about 2,830. The rewrites were 15–18% of listing output, roughly $8–10 a day at API prices. Posts, on the same model and CLI, do this in under 1% of calls.

This is the first of several usage changes the owner is considering; it comes first because it skips nothing.

## Cause

The listing schema has 15 top-level fields. After the long `techStack` field, the model sometimes writes `,0}` and ends the answer, so the JSON is invalid and the last three fields are missing. Every broken answer captured in the test broke this way. Why the model does it is not known; that the 15-field top level triggers it is measured.

The same 30 listings (all had broken before), with the engine's prompt, schema, pinned CLI (2.1.314), `--effort low` and `--max-turns 3`:

| Shape                                            | Broken first answers | Average output tokens |
| ------------------------------------------------ | -------------------- | --------------------- |
| Today: 15 top-level fields                       | 9 of 30              | 1,924                 |
| `techStack` without its own `quote`              | 8 of 30              | 2,030                 |
| `techStack` with `value` last                    | 9 of 30              | 2,038                 |
| **One top-level field, `facts`, holds the rest** | **0 of 30**          | **1,334**             |

Against today's shape, the `facts` run gave the same role kind and seniority in 29 of 30, the same arrangement in 30 of 30, the same scope kinds in 28 of 30 and 6.2 requirements per document in both. Two runs of the unwrapped shapes differ by the same amounts.

## Goals

- Listing calls with an answer that could not be parsed fall from about 20% (Dec 15–16) to under 2%.
- The extracted facts do not change in quality.

## Non-goals

- Posts. They almost never break.
- Trimming the document (empty fields, repeated `confidence`), the Haiku role check, duplicate reuse and pacing: separate changes.
- Reprocessing old jobs.

## Anti-goals

- **Switching off email sending.** `EMAIL_SENDING_KEY` is derived from the post prompt text, `POST_SCHEMA_VERSION`, `EXTRACTION_SCHEMA_VERSION` and the model. None of them may change here.
- **Changing what is stored.** The wrapper never reaches the database, the matcher or the web app.

## Approaches

1. **Wrap the listing answer in one `facts` field and unwrap it in the engine** _(picked by the owner)_. Measured at 0 of 30. Small, and stored data keeps its shape.
2. **Reshape `techStack` only.** Measured twice; it does not help.
3. **Repair the broken JSON in code.** The broken answer lacks three fields, and the CLI starts the rewrite before the engine sees it.

## Design

- **Schema.** A listing-only output schema, `{ facts: <today's model output> }`, strict. `buildModelOutput` stays as it is, because post roles embed it.
- **Prompt.** The listing prompt says that the answer has one top-level key, `facts`, which holds every field, and that the field paths are inside it. This is the sentence the test used, in place of "The top-level keys are …":

  > The answer is `{ "facts": { … } }`: one top-level key, `facts`, that holds every field. Paths below are inside `facts`. Its keys are `position`, …

  The rest of the listing prompt is unchanged. `SYSTEM_PROMPT`, which the post prompt embeds, stays byte for byte the same.

- **Prompt hash.** `promptHash()` hashes the listing prompt that is really sent, so it changes. `postPromptHash()` does not.
- **Unwrap.** The listing generation spec hands `parsed.facts` to `FactAssembler`. Nothing after it sees the wrapper.
- **Schema versions.** `EXTRACTION_SCHEMA_VERSION` and `POST_SCHEMA_VERSION` stay: the stored document is the same.
- **Every listing caller** gets the new pair of prompt and schema: the worker, the preview endpoint, `processor:eval` and `processor:smoke`.

**Side effect.** Reuse is keyed by the prompt hash, so a listing that comes back with the same text is read once more after the deploy. This is the same as for any prompt change.

## Testing

- Unit: the listing JSON schema has exactly one top-level property, `facts`; the wrapped document assembles to the same result as before; a bare, unwrapped document is rejected and retried; the post prompt and post schema are unchanged.
- The email key printed on `main` and on the branch is the same.
- `processor:eval` (the listing golden set) on `main` and on the branch: no bar that holds on `main` fails on the branch. It uses the Claude subscription, so the owner approves the run.

## Rollout

Merge deploys dev. On the next day with a LinkedIn listing run, compare with Dec 15–16:

- the share of listing calls with a "could not be parsed as JSON" rejection: under 2%, was about 20%;
- average output tokens per listing call: about 1,550, was 1,840–1,890;
- failed listings and the share of qualified and review decisions: no visible jump.

If the facts get worse, revert the PR; no data needs repair.

## Left to the builder

- How the listing sentence is swapped without changing `SYSTEM_PROMPT` (for example, both texts built from one template).
- Names of the new schema and its place in the module.
- The README lines that describe the listing output.

## Revision: wording for main technologies (2026-12-17)

Status: waiting for the owner's approval

### Why

The wrapper alone fails the golden eval. Two runs each of `main` (8519e47f) and the branch (30a0d048), 96 listings per run, pinned CLI 2.1.314:

| Both runs together               | `main`          | Wrapper         |
| -------------------------------- | --------------- | --------------- |
| `mainStack`, bar 0.90            | 0.921 (352/382) | 0.885 (338/382) |
| Technologies wrongly called main | 16              | 14              |
| `openingPlaces`, bar 0.95        | 0.938           | 0.953           |
| `arrangement`, bar 0.97          | 0.927           | 0.938           |
| Calls with a rejected answer     | 35 of 192       | 6 of 192        |
| Average output tokens per call   | 1,811           | 1,365           |
| Cost per job                     | $0.026          | $0.020          |

Four listings lose the same main technologies in both wrapper runs and in neither `main` run. Each names several languages or frameworks without saying which the role is mostly written in. The technology is still extracted, but not as `main`. The matcher rejects a job when none of its main technologies is one of the user's, so a lost `main` can reject a good job.

### Change

The listing prompt gets this text at the end of the first paragraph of `kind: "main"`:

> When the posting asks for several languages or frameworks and does not say which the role is mostly written in, each one it asks for is `main`, in a plain skills list too, unless the rules above leave it out: "Skills: Go, Vue, Redis and Kotlin" -> `main` for Go, Vue and Kotlin; Redis is `must`. Close relatives each count: "Java, Kotlin and Spring" -> three `main` requirements.

- The examples use none of the technologies of the four listings, so the eval tests the rule and not the examples.
- It is added the way the `facts` sentence is: in the listing prompt only, failing at load unless its anchor occurs exactly once. `SYSTEM_PROMPT`, the post prompt and the email key stay the same.
- This replaces "The rest of the listing prompt is unchanged" in Design.

### Test

Two golden runs of the branch, about $4 in total. `main` is not run again. The rule is fixed before the runs, on both together:

- `mainStack` at least 0.90 (344 of 382);
- technologies wrongly called main: at most 20 (`main` had 16). The bar does not count them, so wording that calls everything main would pass it;
- calls with a rejected answer: at most 5% (the wrapper had 3%).

The report also gives `mainStack` without the four listings, to show whether the rule helps beyond them.

This is one attempt. If it fails, the wording is not tuned further against the same listings; the owner chooses between merging the wrapper as it is and dropping it.

### Rollout

The goal for rejected listing calls becomes under 5% instead of under 2%, because the wrapper makes broken JSON rare and does not remove it. The target for average output tokens per listing call becomes under 1,550.

### Result (2026-12-17): failed

Both runs (36bcc108) stopped on the Claude usage limit after 36 scored listings of 96. They were not run again, because the limit on technologies wrongly called main was already broken and could only grow. The same 36 listings, two runs of each:

| Both runs together              | `main` | Wrapper | Wrapper and wording |
| ------------------------------- | ------ | ------- | ------------------- |
| Main technologies found, of 194 | 181    | 180     | 189                 |
| Wrongly called main (limit 20)  | 11     | 11      | 23                  |

2 of 76 calls had a rejected answer, both broken JSON. The four listings behind the revision were not reached. The wording finds more main technologies and wrongly adds about as many, so it is not used. The owner chooses between merging the wrapper alone and dropping it.

### Decision and final run (2026-12-17)

The owner keeps the wrapper alone and accepts its `mainStack` of 0.885 against the 0.90 bar (runs 1 and 2). The wording was reverted. After `main` changed the listing prompt (#265), one run of the branch (75e2ae53, 100 listings, pinned CLI 2.1.314), against #265's own run of `main`:

| Bar                       | `main` (#265) | Wrapper |
| ------------------------- | ------------- | ------- |
| openingPlaces (>= 0.95)   | 0.960         | 0.960   |
| mainStack (>= 0.90)       | 0.935         | 0.925   |
| arrangement (>= 0.97)     | 0.920         | 0.950   |
| sure contradicted (<= 2%) | 2.8%          | 2.2%    |
| Cost per job              | $0.0346       | $0.0261 |

2 of 100 calls had a rejected answer, and output averaged 1,313 tokens per call.
