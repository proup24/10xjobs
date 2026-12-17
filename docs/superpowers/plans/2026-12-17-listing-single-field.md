# Listing Answers Under One `facts` Field Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop about a fifth of listing calls from writing their whole document twice, by having the model answer under one top-level field.

**Architecture:** The listing schema sent to `claude -p` becomes `{ facts: <today's document> }` and the listing prompt says so. `GenerationService` unwraps `facts` before `FactAssembler`, so nothing stored or matched changes. Posts keep their prompt, schema and hashes.

**Tech Stack:** TypeScript strict (nodenext), NestJS, zod 4, Vitest, Nx.

**Spec:** `docs/superpowers/specs/2026-12-17-listing-single-field-design.md`

## Global Constraints

- `SYSTEM_PROMPT` (`prompts/system.prompt.ts`) stays byte for byte the same: sha256 `1102f5766a028bd88877c4319c2d54b5fc4dda9eebcefd34f9ece50f1327583a`.
- `EXTRACTION_SCHEMA_VERSION` stays 5 and `POST_SCHEMA_VERSION` stays 1.
- `postPromptHash()` stays `afd3aed2724d4c9d226d558762aee2ec294e50580aa820804985963917d8a847`, and the email key for `claude-sonnet-5-5` stays `729d8d41187cb472`. If either moves, email sending turns off.
- The wrapper never reaches the database, the matcher or the web app.
- Work in `.worktrees/listing-single-field`, branch `fix/listing-single-field`. Run `pnpm install` there first (it has no `node_modules`).
- If `main` edits `SYSTEM_PROMPT` before this merges, the hashes here are stale: take the new values from `main`, and tell the owner that the tested prompt has changed.

## Review Focus

1. The model ignores the wrapper and answers with the bare document: expect a retry with feedback, never a crash on `undefined`.
2. The model puts a field beside `facts` (`{ facts, junkFlags }`): expect a rejection, not a silently dropped field.
3. A post's roles: expect the bare shape, with no `facts` inside `roles[]`.
4. Feedback on an invalid answer: expect schema error paths that start with `facts.`, as the prompt describes them.
5. The sentence in `SYSTEM_PROMPT` is reworded later, so the swap finds nothing: expect a loud failure, not a listing prompt that contradicts its schema.

---

All paths below are under `apps/xjobs/src/modules/processor/` unless they start with `apps/` or `docs/`.

### Task 1: Wrap the listing answer and unwrap it

**Files:**

- Modify: `schema/model-output.ts`, `prompts/prompt.ts`, `services/generation.service.ts`, `testing/generator-output.ts`, `apps/xjobs/src/scripts/processor-smoke.ts`, `README.md`
- Test: `schema/model-output.spec.ts`, `prompts/prompt.spec.ts`, `services/generation.service.spec.ts`, `services/extraction-pipeline.service.spec.ts`, `services/processor.service.spec.ts`

**Interfaces:**

- Consumes: `buildModelOutput(options)`, `ModelOutput`, `flattenForStrict` (`schema/model-output.ts`); `generatorOutput(patch)` (`testing/generator-output.ts`).
- Produces:
  - `listingAnswerSchema(options: ListOptions)`: zod strict object `{ facts: buildModelOutput(options) }`, in `schema/model-output.ts`
  - `type ListingAnswer = z.infer<ReturnType<typeof listingAnswerSchema>>`
  - `listingAnswer(patch?: Record<string, unknown>)` returning `{ facts: generatorOutput(patch) }`, in `testing/generator-output.ts`
  - `systemPrompt()` and `promptHash()` keep their signatures and now cover the listing prompt with the wrapper sentence

- [ ] **Step 1: Write the failing schema tests** in `schema/model-output.spec.ts`

```ts
describe('listingAnswerSchema', () => {
  const schema = listingAnswerSchema(OPTIONS);

  it('sends one top-level field, facts, holding the whole document', () => {
    const json = flattenForStrict(z.toJSONSchema(schema)) as {
      properties: Record<string, { properties: object }>;
      required: string[];
      additionalProperties: boolean;
    };
    expect(Object.keys(json.properties)).toEqual(['facts']);
    expect(json.required).toEqual(['facts']);
    expect(json.additionalProperties).toBe(false);
    expect(Object.keys(json.properties.facts.properties)).toEqual(Object.keys(buildModelOutput(OPTIONS).shape));
  });

  it('rejects a bare document and a field beside facts', () => {
    expect(schema.safeParse({ facts: generatorOutput() }).success).toBe(true);
    expect(schema.safeParse(generatorOutput()).success).toBe(false);
    expect(schema.safeParse({ facts: generatorOutput(), junkFlags: [] }).success).toBe(false);
  });
});
```

`OPTIONS` is the one the file already defines. If it lacks a code `generatorOutput()` uses, use `seedOptions()` from `rules/options.testing` in this block.

- [ ] **Step 2: Write the failing prompt tests** in `prompts/prompt.spec.ts`

Replace the test `pins the listing prompt hash (update it with every prompt edit)` with:

```ts
it('pins the prompt hashes (update them with every prompt edit)', () => {
  // The listing prompt measured on 2026-12-17: 0 of 30 broken answers.
  expect(promptHash()).toBe('7ebf9f5d0aa9fe8fefd3638db7aa26d6f38174a9b11c9d4dbedf65b0e0c3c6cb');
  // A new post hash turns automatic email off until a post eval passes.
  expect(postPromptHash()).toBe('afd3aed2724d4c9d226d558762aee2ec294e50580aa820804985963917d8a847');
});

it('only the listing prompt asks for the facts wrapper', () => {
  expect(systemPrompt()).toContain('The answer is `{ "facts": { … } }`');
  expect(systemPrompt()).not.toContain('The top-level keys are');
  expect(postSystemPrompt()).not.toContain('"facts"');
});
```

- [ ] **Step 3: Write the failing generation tests** in `services/generation.service.spec.ts`

Add `listingAnswer` to `testing/generator-output.ts`, use it for the fake's answer in `generate sends the listing prompt and schema`, and add:

```ts
it('generate unwraps facts before assembling', async () => {
  const model = new FakeExtractionModel(() => listingAnswer(), EXT);
  const result = await service(model).generate(input, vocabulary, log);
  if (!result.ok) throw new Error(result.errors.join('; '));
  expect(result.assembled.doc.seniority.value).toBe('senior');
  expect(result.assembled.doc).not.toHaveProperty('facts');
});

it('generate retries a bare document with feedback that names facts', async () => {
  const model = new FakeExtractionModel(sequence<unknown>(generatorOutput(), listingAnswer()), EXT);
  const result = await service(model).generate(input, vocabulary, log);
  expect(result.ok).toBe(true);
  expect(steps()).toEqual([
    ['generation', 'invalid'],
    ['generation_retry', 'ok'],
  ]);
  expect(model.calls[1].req.retryErrors?.join(' ')).toContain('facts');
});
```

- [ ] **Step 4: Run them to see them fail**

Run: `npx nx test xjobs -- src/modules/processor/schema/model-output.spec.ts src/modules/processor/prompts/prompt.spec.ts src/modules/processor/services/generation.service.spec.ts`
Expected: FAIL; `listingAnswerSchema` is not exported, and the listing hash is still `1102f576…`.

- [ ] **Step 5: Implement**

- `schema/model-output.ts`: add `listingAnswerSchema` and `ListingAnswer`. Its comment says why: with the fields at the top level, the model broke the JSON after `techStack` in about a fifth of calls (link the spec). Leave `buildModelOutput`, `modelOutputSchema` and `modelOutputJsonSchema` alone.
- `prompts/prompt.ts`: build the listing prompt once, at module load, by replacing this text in `SYSTEM_PROMPT`:
  - from: ``The top-level keys are `position` ``
  - to: ``The answer is `{ "facts": { … } }`: one top-level key, `facts`, that holds every field. Paths below are inside `facts`. Its keys are `position` ``

  (no space after the closing backtick of `position` in either; `…` is U+2026). Throw at load unless the first text occurs exactly once. `systemPrompt()` returns the result and `promptHash()` hashes it. `postSystemPrompt()` keeps using `SYSTEM_PROMPT`.

- `services/generation.service.ts`, the `listing` spec: `schema` returns `listingAnswerSchema(v.options)`; `assemble` passes `(parsed as ListingAnswer).facts`.
- `apps/xjobs/src/scripts/processor-smoke.ts`: send `listingAnswerSchema(options)`.

- [ ] **Step 6: Move the other listing fakes to the new shape**

In `extraction-pipeline.service.spec.ts` and `processor.service.spec.ts`, answers the fake model gives for a **listing** use `listingAnswer(…)`. Answers for a post's `roles[]` keep `generatorOutput(…)`. Expected retry messages gain the `facts.` prefix only where the schema, not the assembler, rejects the answer. Change no other assertion.

- [ ] **Step 7: Update the README**

In `README.md`, "Models and cost", after the sentence about structured output, add: "A listing's answer has one top-level field, `facts`, which the engine unwraps; with 15 top-level fields the model often broke the JSON and wrote the document again (`docs/superpowers/specs/2026-12-17-listing-single-field-design.md`)."

- [ ] **Step 8: Run the engine's checks**

Run: `npx nx run-many -t lint test typecheck build -p xjobs`
Expected: all pass, with `email-gate`, `post-pipeline` and `post-extraction` specs unedited.

- [ ] **Step 9: Commit**

```bash
git add apps/xjobs/src
git commit -m "fix(processor): listings answer under one facts field"
```

### Task 2: Check it on real calls and open the PR

**Files:**

- Modify: `docs/superpowers/specs/2026-12-17-listing-single-field-design.md` (eval result only)

**Interfaces:**

- Consumes: the branch from Task 1.
- Produces: an open PR to `main`.

- [ ] **Step 1: Ask the owner before spending.** The listing golden set is about 95 cases and runs twice, on `main` and on the branch: roughly $6–8 at API prices on their subscription. It needs `CLAUDE_CODE_OAUTH_TOKEN`, so the owner may prefer to run it with `!`.

- [ ] **Step 2: Run the listing eval on both**

Run, in a checkout of `main` and then in this worktree: `pnpm --filter @xjobs/xjobs processor:eval`
Expected: no bar that holds on `main` fails on the branch. Some bars already fail on `main` because of unreviewed labels, so exit code 1 alone is not a failure: compare the two reports bar by bar, and read the misses that only the branch has. Do not commit the reports unless the repo already tracks them.

If the branch fails a bar that `main` holds, stop and show the owner both numbers.

- [ ] **Step 3: Record the result** in the spec, under Testing: both runs' bars and calls per job, in a few lines. Commit as `docs(spec): listing eval result`.

- [ ] **Step 4: Push and open the PR**

```bash
git push -u origin fix/listing-single-field
gh pr create --base main --title "fix(processor): listings answer under one facts field"
```

The PR body has the cause, the 30-listing table, the eval comparison, a line that the email key stays `729d8d41187cb472`, and this rollout check for the first weekday after the deploy:

- listing calls with a "could not be parsed as JSON" rejection: under 2% (Dec 15–16: 20%);
- average output tokens per listing call: about 1,550 (Dec 15–16: 1,840–1,890);
- failed listings, and the share of qualified and review: no visible jump.

The human merges.
