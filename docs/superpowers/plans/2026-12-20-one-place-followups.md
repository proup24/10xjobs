# One place rule follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compute the top-level `arrangement` from the openings in code, close four prompt wording gaps, give role kind one shared rule with an eval check, and ship it all as one prompt change with one passing post eval and one new `EMAIL_SENDING_KEY`.

**Architecture:** A pure `deriveArrangement` in `processor/rules/arrangement.ts` replaces Claude's `arrangement`. `FactAssembler.assemble` runs it after `checkQuotes`, and that one place covers listings and post roles. The prompt edits stay in `prompts/system.prompt.ts` (shared by listings and posts) and remove one section from `prompts/post-system.prompt.ts`. A `roleKindCheck` case marker mirrors #267's `locationCheck` in both evals.

**Tech Stack:** TypeScript (strict, nodenext), NestJS, Zod, Vitest, `claude -p` 2.1.314.

**Spec:** `docs/superpowers/specs/2026-12-20-one-place-followups-design.md` (approved 2026-12-20). Read it before starting.

## Global Constraints

- One branch, one PR to `main`. Branch `feat/one-place-followups` in a new worktree `.worktrees/one-place-followups`, from `docs/one-place-followups-spec` (so the spec and this plan ship in the same PR; that branch is never opened as a PR of its own). Never `git switch` the main checkout, because other sessions share it.
- `EXTRACTION_SCHEMA_VERSION` stays 5. The stored document shape does not change. The computed fact keeps `decidedBy: 'generator'`, the only value `decidedBySchema` allows.
- Arrangement order, least flexible first: `onsite`, then `hybrid`, then `remote`. `unstated` only when every opening is `["unstated"]`.
- Paid evals run only with the owner's OK, given for each run (post ≈ $4.5, listing ≈ $3; the first calls after a hash change write the cache). Run them from the main checkout's `apps/xjobs` with this worktree's `tsx`, `tsconfig.app.json` and `src/scripts/processor-eval.ts`, using a pinned `claude` 2.1.314 and `DISABLE_AUTOUPDATER=1`.
- Only the post eval gates. The listing eval informs and is judged against #267 run 2: openingPlaces 0.99, arrangement 0.96, openingScope 0.95, sure contradicted 2.0%, mainStack **0.889**.
- No golden label changes without the owner, except post #173, which is approved in the spec.
- Run commands from the worktree. Prettier runs on edited files by itself.

## Review Focus

1. An opening `["unstated", "remote"]` next to others: `unstated` never wins while any opening states an arrangement. Test in Task 1.
2. The deciding opening's quote was cleared by `checkQuotes`. The derived fact then has quote `""` and that opening's (now unsure) confidence, and the quote counts as a failure only once. Test in Task 1.
3. A post with several roles: each role's arrangement comes from its own openings, never from a sibling's. Test in Task 1 (post assembler).
4. A labelled `roleKindCheck` post role that the extraction never produced must fail the check and must not be skipped. Test in Task 2.
5. A posting that is a full job ad posted as a LinkedIn post (duties given) goes by the duties, not the title. This is prompt-level only. Task 4 asserts the wording, and Task 5 adds one such post role to the post check list if the golden posts have one.

---

### Task 1: Top-level `arrangement` computed in code

**Files:**

- Create: `apps/xjobs/src/modules/processor/rules/arrangement.ts`
- Create: `apps/xjobs/src/modules/processor/rules/arrangement.spec.ts`
- Modify: `apps/xjobs/src/modules/processor/schema/model-output.ts` (drop `arrangement` at line ~84)
- Modify: `apps/xjobs/src/modules/processor/rules/resolve-facts.ts` (`arrangement: generated(output.arrangement)`)
- Modify: `apps/xjobs/src/modules/processor/rules/validate.ts`: take `arrangement` out of the `checkQuotes` facts map, and remove the first rule in `checkConsistency` (top-level arrangement not among the openings)
- Modify: `apps/xjobs/src/modules/processor/services/fact-assembler.service.ts` (`assemble`)
- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts`: remove `\`arrangement\``from the "The top-level keys are …" list and remove the bullet "The top-level`arrangement` is the overall arrangement …" under "### arrangements"
- Modify tests and fixtures that set `arrangement` on model output: `testing/generator-output.ts`, `rules/validate.spec.ts` (the three tests at lines ~231–261 go), `rules/resolve-facts.spec.ts`, `services/post-assembler.service.spec.ts`, plus any others that `grep -rn "arrangement: mf\|output.arrangement" apps/xjobs/src` finds

**Interfaces:**

- Produces: `deriveArrangement(openings: readonly Opening[], model: string): Fact<string>`, exported from `rules/arrangement.ts`. `Opening` and `Fact` come from `../schema`.
- Produces: `ModelOutput` without an `arrangement` key. `ExtractionDocument` still has `arrangement`.

- [ ] **Step 1: Write the failing tests** in `rules/arrangement.spec.ts`:

```ts
describe('deriveArrangement', () => {
  it('takes the least flexible arrangement of one opening', () => {
    expect(deriveArrangement([op(['remote', 'onsite'], 'Join us remotely or in one of our offices')], M).value).toBe('onsite');
    expect(deriveArrangement([op(['hybrid', 'remote'], 'q')], M).value).toBe('hybrid');
  });
  it('looks across openings and quotes the deciding one', () => {
    const f = deriveArrangement([op(['remote'], 'Remote (US)'), op(['onsite', 'remote'], 'Denver office')], M);
    expect(f).toMatchObject({ value: 'onsite', quote: 'Denver office', decidedBy: 'generator', model: M, score: null });
  });
  it('ignores unstated next to a stated arrangement', () => {
    expect(deriveArrangement([op(['unstated'], 'a'), op(['remote'], 'b')], M).value).toBe('remote');
    expect(deriveArrangement([op(['unstated', 'remote'], 'b')], M).value).toBe('remote');
  });
  it('is unstated, sure, with no quote when no opening states one', () => {
    expect(deriveArrangement([op(['unstated'], 'Location: Lyon')], M)).toMatchObject({ value: 'unstated', quote: '', confidence: 'sure' });
  });
  it("carries the deciding opening's confidence", () => {
    expect(deriveArrangement([op(['hybrid'], 'q', 'unsure')], M).confidence).toBe('unsure');
  });
});
```

(`op(arrangements, quote, confidence = 'sure')` is a local helper. It builds an `Opening` with empty places, an unstated scope and `decidedBy: 'generator'`. `M = 'claude-sonnet-5-5'`.)

Add to `services/fact-assembler.service.spec.ts` (create it if missing, using the existing fixtures in `testing/`):

- `derives arrangement from the openings, not the model`: model output with openings `[["remote"], ["onsite"]]` → `doc.arrangement.value === 'onsite'`.
- `uses the checked opening quote`: the onsite opening's quote is not in the input → `doc.arrangement.quote === ''`, `doc.arrangement.confidence === 'unsure'`, and `quoteFailures` counts that quote once.

Add to `services/post-assembler.service.spec.ts`: `each role's arrangement comes from its own openings`. Two roles, one `["remote"]` and one `["onsite"]`, give `remote` and `onsite`.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run apps/xjobs/src/modules/processor/rules/arrangement.spec.ts apps/xjobs/src/modules/processor/services --config apps/xjobs/vitest.config.mts` (or `npx nx test xjobs -- <paths>`)
Expected: FAIL (`deriveArrangement` is not defined; the assembler still uses the model's value).

- [ ] **Step 3: Implement**
  - `deriveArrangement`: pick the first of `onsite`, `hybrid`, `remote` that any opening offers. If none of them, use the first stated code that is not `unstated`. If there are none at all, use `unstated`. Quote and confidence come from the first opening that offers the chosen code. For `unstated`, the quote is `""` and confidence `sure`.
  - `resolveFacts`: `arrangement: deriveArrangement(openings, generatorModel)`, using the openings it has just built.
  - `checkQuotes`: drop `arrangement` from the `facts` map. Its quote is an opening quote, and `checkOpeningQuotes` already checks it.
  - `assemble`: after `checkQuotes`, set `quoted.doc.arrangement = deriveArrangement(quoted.doc.openings, meta.model)`, then call `checkConsistency`.
  - `checkConsistency`: delete the arrangement-vs-openings block. Keep the rest.
  - Model output schema and the prompt key list and bullet: drop `arrangement`. The existing test "mentions every top-level key of the model output" in `prompt.spec.ts` must still pass.
  - Fixtures: remove `arrangement` from model-output fixtures. Delete the three `checkConsistency` arrangement tests.

- [ ] **Step 4: Run the processor tests and typecheck**

Run: `npx nx test xjobs -- src/modules/processor && npx nx typecheck xjobs`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add -A apps/xjobs/src/modules/processor
git commit -m "feat(processor): compute the top-level arrangement from the openings"
```

---

### Task 2: Role-kind check in both evals

**Files:**

- Create: `apps/xjobs/src/modules/processor/golden/role-kind-check.ts`
- Create: `apps/xjobs/src/modules/processor/golden/role-kind-check.spec.ts`
- Modify: `golden/golden.ts` (`GoldenCase`), `golden/posts/golden-posts.ts` (`PostGoldenRole`), `golden/score.ts` (`FactScores`, `EvalReport`, `summarize`, the per-case scorer that sets `location`), `golden/posts/score-posts.ts` (`roleCase`, the missed-role path at line ~218, `roleFacts.pass`), `src/scripts/processor-eval.ts` (print)

**Interfaces:**

- Produces: `GoldenCase.roleKindCheck?: true` and `PostGoldenRole.roleKindCheck?: true`.
- Produces: `interface RoleKindCheckResult { caseId: string; pass: boolean; want: string; got: string | null }`.
- Produces: `checkRoleKind(doc: ExtractionDocument, c: GoldenCase): RoleKindCheckResult | null` (null when unmarked or when `expected.roleKind` is undefined) and `missedRoleKind(c: GoldenCase): RoleKindCheckResult | null` (`pass: false`, `got: null`).
- Produces: `FactScores.roleKindCheck: RoleKindCheckResult | null`. `EvalReport.roleKindCheck: { checked: number; failed: RoleKindCheckResult[]; pass: boolean }`. `EvalReport.pass` also requires `roleKindCheck.pass`, and so does the post `roleFacts.pass`.

- [ ] **Step 1: Write the failing tests**
  - `role-kind-check.spec.ts`:
    - `null for an unmarked case`
    - `passes when roleKind matches`: case `{ roleKindCheck: true, expected: { roleKind: 'tech_lead' } }`, doc roleKind `tech_lead` → `pass: true`
    - `fails on a different kind`: doc `fullstack_engineer` → `{ pass: false, want: 'tech_lead', got: 'fullstack_engineer' }`
    - `missedRoleKind fails with nothing read` → `{ pass: false, got: null }`
  - `score.spec.ts`: `summarize fails the run when a marked case misreads its role kind`: one marked case that misses → `report.roleKindCheck.pass === false`, `report.pass === false`, `checked === 1`.
  - `score-posts.spec.ts`:
    - `a marked role with no extracted pair fails the role-kind check` (Review Focus 4)
    - `a marked role that misreads its kind fails roleFacts.pass`

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx nx test xjobs -- src/modules/processor/golden`
Expected: FAIL (module and fields missing).

- [ ] **Step 3: Implement**, mirroring `location-check.ts` and how `score.ts` and `score-posts.ts` carry `locationCheck`:
  - `roleCase` copies `roleKindCheck` from the role.
  - The missed-role path calls `missedRoleKind` next to `missedLocation`.
  - `processor-eval.ts` gains `printRoleKindCheck(rc, indent)`, printed after each `printLocationCheck` call. Its format is `roleKindCheck: PASS|FAIL (n cases)`, then one line per failure: `<caseId> <want> → <got ?? 'not read'>`.
  - Overall `roleKind` accuracy is already in the facts table. Leave it as it is.

- [ ] **Step 4: Run the golden tests**

Run: `npx nx test xjobs -- src/modules/processor/golden src/scripts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A apps/xjobs/src
git commit -m "test(processor): role-kind check over marked golden cases"
```

---

### Task 3: Four wording gaps in the shared prompt

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` ("### timezones" paragraph and bullets; the company-offices paragraph under "### scope"; the Leidos bullet under "### Writing openings")
- Modify: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts` (`describe('one place rule')`: the assertions at lines ~390, ~395–397 and ~443 change)

- [ ] **Step 1: Check the CST example on dev (read-only).** Use the `supabase-dev` MCP `execute_sql` to find the posting text that contains `flexibility to shift hours toward US CST` (search `normalized_job`'s description and the post texts; the builder finds the table from the contract). If the text **offers** the flexibility, keep the example as the offered one. Otherwise, replace it with "flexible hours" offered as a perk. Note the result in the PR body.

- [ ] **Step 2: Write the failing assertions** in `prompt.spec.ts`, `describe('one place rule')`:

```ts
it('reads a required flexibility as a time zone condition', () => {
  expect(SYSTEM_PROMPT).toContain('a flexibility the role offers');
  expect(SYSTEM_PROMPT).toContain('"must be flexible to work US hours"');
  expect(SYSTEM_PROMPT).not.toContain('A duty or a flexibility is not a condition');
});
it("reads hours named after a city as that city's offset", () => {
  expect(SYSTEM_PROMPT).toContain('"Dubai hours"');
  expect(SYSTEM_PROMPT).toContain('"Work Timings: 1 PM – 10 PM"'); // still sets nothing
});
it('places a role by offices in two or more countries', () => {
  expect(SYSTEM_PROMPT).toContain('offices in two or more countries');
  expect(SYSTEM_PROMPT).toContain('"Remote, Koblenz oder Wecker (Luxemburg)" -> `{ ["remote", "onsite"], [city Koblenz, DE, city Wecker, LU], scope stated [city Koblenz, DE, city Wecker, LU] }`');
});
it('gives the Leidos example its full opening', () => {
  expect(SYSTEM_PROMPT).toContain('-> `{ ["remote", "hybrid"], [city Scott AFB, US, city Fort Meade, US], scope stated [city Scott AFB, US, city Fort Meade, US] }`');
});
```

Update the old assertions at lines ~390, ~397 and ~443 to the new text.

- [ ] **Step 3: Run and confirm they fail**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: FAIL on the four new tests.

- [ ] **Step 4: Edit the prompt**, following spec section 3:
  - Flexibility: a duty, or a flexibility the role offers the candidate, is no condition. A required flexibility ("must be flexible to work US hours", "willing to work EST hours") fills `timezones` and sets no place.
  - City hours: hours named after a city ("Dubai hours", "London business hours", "overlap with Bangalore hours") take that city's offset and set no place. Hours with no zone, country or city ("Work Timings: 1 PM – 10 PM") still set nothing.
  - "offices in two countries" → "offices in two or more countries".
  - The Koblenz and Leidos examples get the full openings asserted above.

- [ ] **Step 5: Run the prompt tests**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git commit -am "fix(processor): required flexibility, city hours, offices in two or more countries, full examples"
```

---

### Task 4: One role-kind rule

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` ("## `position`")
- Modify: `apps/xjobs/src/modules/processor/prompts/post-system.prompt.ts` (delete "### Role kind in a post")
- Modify: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts` (new `describe('one role-kind rule')`; move any role-kind assertions on `POST_PROMPT_HEAD` to `SYSTEM_PROMPT`)

- [ ] **Step 1: Write the failing tests**

```ts
describe('one role-kind rule', () => {
  const ROLE_KIND_WORDS = ['roleKind', 'tech_lead', 'qa_manual', 'ai_engineer', 'ml_engineer', 'fullstack_engineer', 'backend_engineer'];
  it('keeps no role-kind rule in the post head', () => {
    for (const w of ROLE_KIND_WORDS) expect(POST_PROMPT_HEAD).not.toContain(w);
    expect(POST_PROMPT_HEAD).not.toMatch(/^#+ .*role kind/im);
  });
  it('decides by duties when given, else by the title kind word', () => {
    expect(SYSTEM_PROMPT).toContain('"Forward Deployed Engineer"');
    expect(SYSTEM_PROMPT).toContain('"AI Engineering Backend Senior"');
    expect(SYSTEM_PROMPT).toContain('"Full Stack Tech Lead"');
  });
  it.each([
    ['tech lead', '"Technical Lead"'],
    ['AI/ML', '"AI/ML"'],
    ['manual QA', '`qa_manual`'],
    ['product consultant', 'Denodo, IBM MQ'],
  ])('has the %s rule once, in the shared prompt', (_n, s) => {
    expect(SYSTEM_PROMPT.split(s).length - 1).toBe(1);
  });
  it('no longer says "never from the title" without the title fallback', () => {
    expect(SYSTEM_PROMPT).not.toContain('never from the title');
  });
});
```

- [ ] **Step 2: Run and confirm it fails**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: FAIL.

- [ ] **Step 3: Edit the prompts**, following spec section 4:
  - Rewrite the first paragraph of "## `position`" as one rule. When the posting describes the work, the duties decide. When it gives only a title and a few lines of skills, the title's kind word decides, and the short text does not override it. With neither, read the skills; `unstated` only when nothing is given.
  - Keep the Forward Deployed / Solutions Engineer examples, the "hesitating between kinds is not unsure" sentence and the unsure rule. Bring the post head's examples across.
  - Add the four rules (tech lead, AI/ML, manual QA, product consultant) as worded in the spec.
  - The AI-training paragraph stays as it is.
  - Delete "### Role kind in a post" from the head.
  - Keep the head's "where 'posting' means the post" sentence, because the shared rule is worded for a posting.

- [ ] **Step 4: Run the processor tests**

Run: `npx nx test xjobs -- src/modules/processor`
Expected: PASS, including `describe('one location rulebook')`.

- [ ] **Step 5: Commit**

```bash
git commit -am "fix(processor): one role-kind rule for listings and posts"
```

---

### Task 5: Golden labels (owner gate)

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/cases.json` (post index 173; `roleKindCheck` on the chosen roles)
- Create: about 8–10 files in `apps/xjobs/src/modules/processor/golden/cases/<jobId>.json`
- Modify: any existing case the owner relabels

- [ ] **Step 1: Relabel post #173** (`rawItemId` `01a20d01-6857-728b-87eb-ea65a6bdbd61`). The roles "Application Support Software Engineer" and "Senior Business Analyst" get `arrangement: "onsite"` and openings `[{ "arrangements": ["onsite"], "places": [{ "kind": "city", "name": "Canberra", "countryCode": "AU" }], "scope": { "kind": "unstated", "places": [] }, "timezones": [] }]`. Append to the note: `"[Canberra only]" next to "[Remote or Canberra]" means no remote: onsite Canberra, scope unstated (owner approved 2026-12-20).`

- [ ] **Step 2: Draft the new listing cases from dev (read-only, `supabase-dev` MCP).** Pick active listings with a full description, one per slot in spec section 4:
  - 3 with title and duties in conflict;
  - 1 "Technical Lead" whose duties are mostly leading, and 1 lead title with a kind word;
  - 2 "AI/ML" titles, one building AI features and one training models;
  - 1 manual tester and 1 product consultant or administrator.

  Use the file shape of `cases/01a284ba-7a7a-77d5-a0c2-61a388202c51.json`: `id`, `input.{title, description}`, `expected.{roleKind}` (draft), `drafted.isSoftwareEngineeringRole` `{ value, reviewed: false }`, `roleKindCheck: true`. No `locationCheck`. Do not add `expected.openings` or `mainStack` labels, so the cases do not move the location, arrangement or mainStack numbers.

- [ ] **Step 3: Choose the post role-kind list.** In `posts/cases.json`, find the reviewed roles labelled `tech_lead`, `qa_manual` or `ml_engineer`, roles whose title joins "AI/ML", product consultants labelled `other`, and the head's old examples where present. Also include one post that is a full job ad with duties (Review Focus 5) if one exists. Mark them `roleKindCheck: true` only after the owner's OK.

- [ ] **Step 4: List the existing labels the new rule would change.** Look for reviewed listing cases whose title has a lead, "AI/ML", QA or consultant word, and reviewed post roles whose label the shared rule would read differently. Write each one as `case → label now → label under the new rule, why`.

- [ ] **Step 5: Owner review.** Publish one label sheet (a private claude-artifacts page, as #267 did) with three sections:
  - (a) the new cases, with a description excerpt and the drafted `roleKind` and `isSoftwareEngineeringRole`;
  - (b) the proposed post check list;
  - (c) the existing labels that would change.

  Wait for the owner. Apply their labels, mark every label of a new case `reviewed: true`, and apply only the relabels they approve.

- [ ] **Step 6: Run the golden tests**

Run: `npx nx test xjobs -- src/modules/processor/golden`
Expected: PASS (the shape checks in `golden.spec.ts` and `review.spec.ts`).

- [ ] **Step 7: Commit**

```bash
git add -A apps/xjobs/src/modules/processor/golden
git commit -m "test(processor): role-kind golden cases and the Canberra-only relabel (owner labels)"
```

---

### Task 6: Verify, evals, PR

- [ ] **Step 1: Run what CI runs**

Run: `npx nx affected -t lint test build typecheck --base=origin/main`
Expected: all green.

- [ ] **Step 2: Post eval (gate). Ask the owner first** (≈ $4.5). From the main checkout's `apps/xjobs`:

```bash
DISABLE_AUTOUPDATER=1 PATH=<dir of claude 2.1.314>:$PATH \
  <worktree>/node_modules/.bin/tsx --conditions=@xjobs/source --tsconfig <worktree>/apps/xjobs/tsconfig.app.json \
  <worktree>/apps/xjobs/src/scripts/processor-eval.ts --posts 2>&1 | tee <scratchpad>/eval-posts.log
```

Expected: `overall PASS`, `roleFacts.locationCheck: PASS`, `roleFacts.roleKindCheck: PASS`, and an `EMAIL_SENDING_KEY=… (model claude-sonnet-5-5)` line. Check `claude --version` prints 2.1.314 before the run. A miss means a prompt fix and a rerun, each with the owner's OK.

- [ ] **Step 3: Listing eval (informs). Ask the owner first** (≈ $3). Same command without `--posts`.

Expected: `locationCheck: PASS` and `roleKindCheck: PASS`. Compare the 100 old cases against #267 run 2 (openingPlaces 0.99, arrangement 0.96, openingScope 0.95, sure contradicted 2.0%, mainStack 0.889). Heritage, Madeira, Evolve and Leidos should now read the right `arrangement`. Report Atlanta `01a284ba…` and parity-2. If either still misses, show the owner its openings before any change.

- [ ] **Step 4: Open the PR.** Run `git push -u origin feat/one-place-followups`, then `gh pr create --base main`. The body holds:
  - what changed, per spec section;
  - the eval tables against #267;
  - `EMAIL_SENDING_KEY=<key>`, set only after the deploy is live;
  - the CST example finding;
  - the relabels;
  - the spec's rollout checks;
  - the attribution line.

- [ ] **Step 5: Update the memory note** `one-place-rule-build`: PR number, key, rollout checks open.
