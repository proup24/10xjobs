# Stack reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reject .NET, Rails, Spring, Laravel (and other language-implying framework) jobs for profiles without the framework's language, and read platform jobs (Twilio Flex, NetSuite) with the platform as `main` so rule 1 rejects them.

**Architecture:** Two independent PRs, each branched from `main`, never stacked. PR 1 (Tasks 1–3) changes rule 2 in the matcher's `checkStack` to treat a framework by the languages it `implies`, adds `--implies` to `db:vocab techTags approve`, and bumps `MATCHER_VERSION`. PR 2 (Tasks 4–5) adds one sentence to the listing prompt's `techStack` section, makes the golden scorer compare uncoded mains by text, and adds two golden cases. No schema, migration or reading-version change.

**Tech Stack:** TypeScript (nodenext, strict), NestJS engine `apps/xjobs`, Vitest, Prisma Next ORM, `claude -p` for the paid eval.

**Spec:** `docs/superpowers/specs/2026-12-14-stack-reading-design.md`

## Global Constraints

- Schema stays v5: `importance`, `domain` and `years` are untouched; no extraction schema or `FACTS_VERSION` change; nothing is reread.
- No "1 to 3 main" sentence and no retry check on the number of mains.
- No migration in either PR.
- A missing `implies` link may only miss a reject, never cause one; an uncoded member keeps a unit out of rule 2.
- Rule 2 counts only `implies` entries that are languages (`TechInfo.languages`); `nestjs → rest, nodejs, typescript` counts through `typescript` only.
- Reason wording: framework `"requires dotnet (csharp), which is not in your skills"`; language unchanged `"requires java, which is not in your skills"`; plural `"…, which are not in your skills"`.
- `MATCHER_VERSION` 18 → 19.
- Platform sentence, verbatim: `When the job is built on a platform or product (Twilio Flex, NetSuite, Salesforce, Shopify, SAP), that platform is \`main\`; JavaScript or React used to customise it is \`must\`.`
- Automatic sending stays off until #250 and PR 2 have merged; then one `processor:eval -- --posts` run prints the new `EMAIL_SENDING_KEY` (owner).
- Never stack PRs: PR 2's branch starts from `main`, not from PR 1's branch.

## Review Focus

1. A profile that has the language but not the framework (C# without .NET) must pass with "Missing: dotnet", never fail rule 2. → Task 1 test `language without framework passes`.
2. A must group mixing a framework and a technology with no language (`spring or docker`) must stay out of rule 2. → Task 1 test `a group with a member implying no language stays out of rule 2`.
3. Unsure handling must stay as today for framework units (an unsure framework unit makes the rule 2 fail unsure). → Task 1 test `an unsure framework unit makes the rule-2 fail unsure`.
4. `db:vocab techTags approve x --implies y` with `y` not an approved tag must refuse and change nothing (a wrong link wrongly rejects). → Task 2 test.
5. A golden label's uncoded main must match the reading's uncoded main regardless of case and outer spaces, and must not match a coded requirement with the same text. → Task 4 tests.

---

## PR 1: matcher (branch `feat/stack-framework-languages` from `main`)

### Task 1: Rule 2 reads frameworks by the languages they imply

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/stack.ts` (`checkStack`, `isLanguageUnit`, the `missingLanguages` labels; doc comments on `StackDetail.missingLanguages` and `checkStack`)
- Modify: `apps/xjobs/src/modules/matcher/config/matcher.config.ts:2` (`MATCHER_VERSION = 19`)
- Modify: `apps/xjobs/src/modules/matcher/README.md:76` ("Tech stack": rule 2 now covers frameworks; add rows to the table below it)
- Test: `apps/xjobs/src/modules/matcher/rules/stack.spec.ts`

**Interfaces:**

- Consumes: `TechInfo` (`implies`, `languages`) as loaded today by `matcher.repository.ts:399` and `seedTechInfo()` in tests; no change to either.
- Produces: same `checkStack` signature and `StackDetail` shape. `missingLanguages` entries are now labels where a framework member reads `"<code> (<lang>[, <lang>])"`, members joined by `" or "`.

- [ ] **Step 1: Write the failing tests** in `stack.spec.ts`, a new `describe('rule 2 frameworks', …)` using the existing `owner`, `req`, `stackOf`, `run`, `detail` helpers:

```ts
it('.NET + React fails rule 2 on dotnet', () => {
  const r = run(stackOf([req('dotnet', 'main'), req('react', 'main')]));
  expect(r.check.outcome).toBe('fail');
  expect(r.check.reason).toBe('requires dotnet (csharp), which is not in your skills');
  expect(detail(r).missingLanguages).toEqual(['dotnet (csharp)']);
});
it('Rails + React + JavaScript fails rule 2 on rails', () => {
  const r = run(stackOf([req('rails', 'main'), req('react', 'main'), req('javascript', 'main')]));
  expect(r.check.reason).toBe('requires rails (ruby), which is not in your skills');
});
it('language without framework passes', () => {
  const r = run(stackOf([req('dotnet', 'main'), req('react', 'main')]), [...owner, { technology: 'csharp', isMain: true }]);
  expect(r.check.outcome).toBe('pass');
  expect(r.check.reason).toBe('Missing: dotnet');
});
it('a framework next to its language names both', () => {
  const r = run(stackOf([req('csharp', 'main'), req('dotnet', 'main'), req('react', 'main')]));
  expect(r.check.reason).toBe('requires csharp, dotnet (csharp), which are not in your skills');
});
it('Node.js fails rule 2 for a Python-only profile', () => {
  const py = ['python', 'fastapi', 'react'].map((technology) => ({ technology, isMain: true }));
  const r = run(stackOf([req('nodejs', 'main'), req('react', 'main')]), py);
  expect(r.check.reason).toBe('requires nodejs (javascript), which is not in your skills');
});
it('a framework implying no language is missing, not a rule-2 fail', () => {
  const py = ['python', 'fastapi', 'react'].map((technology) => ({ technology, isMain: true }));
  const r = run(stackOf([req('react', 'main'), req('express', 'must')]), py);
  expect(r.check.outcome).toBe('pass');
  expect(detail(r).missing).toEqual(['express']);
});
it('a framework group passes when you have the language behind one member', () => {
  const r = run(stackOf([req('typescript', 'main'), req('spring', 'must', { group: 'g' }), req('nodejs', 'must', { group: 'g' })], [{ id: 'g', min: 1 }]));
  expect(r.check.outcome).toBe('pass');
});
it('a group with a member implying no language stays out of rule 2', () => {
  const r = run(
    stackOf([req('typescript', 'main'), req('spring', 'must', { group: 'g' }), req('docker', 'must', { group: 'g' })], [{ id: 'g', min: 1 }]),
    owner.filter((s) => s.technology !== 'docker'),
  );
  expect(r.check.outcome).toBe('pass');
  expect(detail(r).missingLanguages).toEqual([]);
});
it('an unsure framework unit makes the rule-2 fail unsure', () => {
  const r = run(stackOf([req('dotnet', 'main', { confidence: 'unsure' }), req('react', 'main')]));
  expect(r.check.outcome).toBe('fail');
  expect(r.check).toMatchObject({ outcome: 'fail', unsure: true });
});
```

Also update the existing test `an uncovered must group with a non-language member is missing, not a rule-2 fail` (line 204): its group `java or kotlin or spring` now fails rule 2 (Spring implies Java). Replace `spring` with `docker` in that group and keep its assertions (`missing` becomes `['java or kotlin or docker']`). `docker` is a seed code with no `implies`.

- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher/rules/stack.spec.ts`. Expected: the new tests FAIL (outcome `pass`, reason `Missing: dotnet`, …).

- [ ] **Step 3: Implement in `stack.ts`.** Inside `checkStack`:

```ts
// The languages a code stands for: itself when it is a language, else the languages it implies.
const languagesOf = (code: string): string[] => (tech.languages.has(code) ? [code] : (tech.implies.get(code) ?? []).filter((l) => tech.languages.has(l)));
// Rule 2 units: every member coded and standing for at least one language.
const isLanguageUnit = (u: Unit) => u.codes.every((c) => c !== null && languagesOf(c).length > 0);
// A member is language-covered when you have it, or any language it stands for.
const languageCovered = (u: Unit) => u.codes.filter((c) => c !== null && (yours.has(c) || languagesOf(c).some((l) => yours.has(l)))).length >= u.min;
const languageFails = uncovered.filter((u) => isLanguageUnit(u) && !languageCovered(u));
const languageLabel = (u: Unit) => u.codes.map((c, i) => (c !== null && !tech.languages.has(c) ? `${u.labels[i]} (${languagesOf(c).join(', ')})` : u.labels[i])).join(' or ');
```

`detail.missingLanguages` = `languageFails.map(languageLabel)`; the rule 2 reason already joins `detail.missingLanguages`. `detail.missing` keeps plain labels. For a pure language unit nothing changes (its `languagesOf` is itself, so `languageCovered` equals `coveredBy`). Update the `checkStack` and `missingLanguages` doc comments: "units made only of languages or of frameworks that imply one, not covered through the language".

Set `MATCHER_VERSION = 19`. In the README's Tech stack paragraph, say rule 2 counts a framework by the languages it implies (one level, languages only), and add rows to its table: `.NET + React (no C#)` → `fail: requires dotnet (csharp)`; `.NET + React, C# in skills` → `pass, Missing: dotnet`.

- [ ] **Step 4: Run** the stack spec, then `npx nx test xjobs`. Expected: PASS. If other matcher specs (decide, postgres, webhooks payload) assert a reason for a framework unit, update them to the new wording; list each in the commit message.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/matcher
git commit -m "feat(matcher): rule 2 counts a required framework by the language it implies"
```

### Task 2: `db:vocab techTags approve --implies`

**Files:**

- Modify: `apps/xjobs/src/scripts/processor-args.ts:40-80` (`VocabCommand`, `parseVocabArgs`)
- Modify: `apps/xjobs/src/scripts/vocab.ts` (header comment, pass `implies`, log line)
- Modify: `apps/xjobs/src/modules/processor/repositories/vocab.repository.ts:39-47, 300-320` (abstract and Prisma `approve`)
- Modify: the memory vocab repository under `apps/xjobs/src/modules/processor/testing/` (same option)
- Modify: `CLAUDE.md` (the `db:vocab` command line: `techTags approve <code> [--language | --implies <code>[,<code>]]`)
- Test: `apps/xjobs/src/scripts/vocab.spec.ts`, `apps/xjobs/src/modules/processor/testing/memory-vocab.spec.ts`, `apps/xjobs/src/modules/processor/repositories/processor.postgres.spec.ts`

**Interfaces:**

- Produces: `VocabCommand` approve variant gains `implies?: string[]`; `approve(list, code, options?: { language?: boolean; implies?: string[] }): Promise<boolean>`.

- [ ] **Step 1: Write failing tests.**
  - `vocab.spec.ts`: `parseVocabArgs(['techTags','approve','phoenix','--implies','elixir'])` → `{ list: 'techTags', action: 'approve', code: 'phoenix', implies: ['elixir'] }`; `'--implies','a,b'` → `implies: ['a','b']`; `--implies` without a value throws; `--language --implies x` throws (`--language and --implies exclude each other`); `--implies` on any list but techTags or on `reject`/`alias` throws `unexpected argument: --implies`.
  - `memory-vocab.spec.ts` and the postgres spec: approving a proposed tag with `implies: ['ruby']` (approved) sets its `implies` to `['ruby']`; with `implies: ['nope']` (missing or not approved) throws `techTags: nope is not an approved term` and leaves the tag proposed with empty `implies`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/scripts/vocab.spec.ts src/modules/processor/testing/memory-vocab.spec.ts`. Expected: FAIL. (The postgres spec needs the processor_test database: see the repo's recipe; run it if available, else say so in the PR.)
- [ ] **Step 3: Implement.** In the Prisma `approve`, inside the same transaction and before changing status: when `options.implies` is non-empty, check every code is an approved `tech_tags` row (else throw as above), then set the tag's `implies` to the given codes alongside `status: 'approved'`. Only techTags take `implies` (throw like `--language` does otherwise). An already-approved tag still returns false, unchanged (same as today). Log `Approved techTags/<code> implying <a, b>`.
- [ ] **Step 4: Run** the specs from Step 2. Expected: PASS.
- [ ] **Step 5: Commit** `feat(vocab): techTags approve --implies links a framework to its language`.

### Task 3: PR 1 open

- [ ] **Step 1:** `npx nx affected -t lint test build typecheck` from the worktree. Expected: green.
- [ ] **Step 2:** Mark roadmap slice 25 (`docs/roadmap/phase-3-find-quality/25-stack-reading.md` and the phase README row) as building, PR 1 number added after opening.
- [ ] **Step 3:** Push and open the PR to `main`. Body carries the rollout:
  - after Deploy engine, the v19 sweep re-decides every match;
  - the 11 dismissals on the owner's fullstack profile (ids in the slice doc): the four .NET jobs (`01a25f72…`, `01a25b5a…`, `01a25b59…`, `01a25607…`) and Rails (`01a1e518…`) reject by rule 2; the other six unchanged;
  - `db:match-shares` stack review share not above today's (~850 of 3,028 reviews);
  - SQL: matches whose stack reason contains `(` and `which is not in your skills`, counted by framework and profile; read a sample for wrong rejects (Node.js against Python-only profiles especially);
  - optional: `db:vocab techTags alias aspnet --to dotnet` (the proposed `aspnet` tag).

---

## PR 2: reading (branch `feat/stack-platform-main` from `main`, opened independently of PR 1)

### Task 4: Golden scorer matches uncoded mains by text

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/score.ts:474-520` (`scoreMainStack`, a new key helper)
- Test: `apps/xjobs/src/modules/processor/golden/score.spec.ts`

**Interfaces:**

- Produces: `mainKeys(requirements, kinds): Set<string>` in `score.ts` (not exported unless the spec needs it): a coded requirement keys as `c:<code>`, an uncoded one as `t:<text trimmed, lower-cased>`. `scoreMainStack` uses it for `want` and `got`; `want`/`got` in the report show the key without its prefix. `docRequirements` gains `text` (from `r.technology.text`); `CodedRequirement` gains `text: string`.

- [ ] **Step 1: Failing tests** in `score.spec.ts` (follow the file's existing case builders):
  - a golden main `{ text: 'Twilio Flex', code: null, kind: 'main' }` and a reading main `{ text: ' twilio flex ', code: null }` → `facts.mainStack` `{ correct: 1, total: 1 }`;
  - the same golden label against a reading where Twilio Flex is `must` → `correct: 0, total: 1`;
  - a golden uncoded main `'React'` against a reading's coded `react` main → `correct: 0` (text keys never match codes);
  - an existing coded-only case scores as before.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor/golden/score.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `mainKeys` and use it in `scoreMainStack` only. `requiredDiff` and `scoreRequirements` keep codes (out of scope).
- [ ] **Step 4: Run** the score spec and `npx nx test xjobs`. Expected: PASS. Then note how many existing golden cases carry an uncoded main label (`grep` the case files for `"code": null` with `"kind": "main"`); these now count toward the main-stack bar. Report the count in the PR.
- [ ] **Step 5: Commit** `test(golden): main stack compares uncoded mains by text`.

### Task 5: Platform sentence and golden cases

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts:189-191` (the `kind: "main"` section; `post-system.prompt.ts` includes `SYSTEM_PROMPT` unchanged, so it needs no edit)
- Test: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts`
- Create: `apps/xjobs/src/modules/processor/golden/cases/01a1f043-1042-762a-be20-963823a051bb.json` (Twilio Flex Solutions Engineer), `apps/xjobs/src/modules/processor/golden/cases/01a1e43b-8a5e-768f-a22b-a993747b5abe.json` (NetSuite Developer)

**Interfaces:**

- Consumes: Task 4's text keys (the platform labels are uncoded).

- [ ] **Step 1: Failing test** in `prompt.spec.ts`: the listing prompt contains the platform sentence verbatim (Global Constraints), inside the `kind: "main"` section (after `### \`kind: "main"\``and before`### \`kind: "must"\``), and the post prompt contains it too.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor/prompts`. Expected: FAIL.
- [ ] **Step 3: Add the sentence** as the last sentence of the `kind: "main"` paragraph. Change nothing else in the section.
- [ ] **Step 4: Run** the prompt specs. Expected: PASS.
- [ ] **Step 5: Create the two golden cases** in the shape of `cases/01a1e474-8a9e-761b-b9a9-d357b8cda468.json` (`id`, `input: { title, description }`, `expected`, `drafted`). Take `title` and `description` from the dev job's raw item (read-only `supabase-dev` SQL on the job's latest raw item, or the job's normalized description). Labels: Twilio Flex: `main` Twilio Flex (uncoded); `must` javascript, typescript, react, plus Twilio TaskRouter (uncoded) as the posting asks. NetSuite: `main` NetSuite and SuiteScript (uncoded, texts as the posting writes them); `must` javascript, nodejs. Fill the other expected facts as the posting states them. Set `drafted.requirements = { value: null, reviewed: false }` so the owner reviews the stack labels before the eval.
- [ ] **Step 6: Run** `npx nx test xjobs` (golden loader specs). Expected: PASS.
- [ ] **Step 7: Commit** `feat(processor): a job built on a platform reads the platform as main` (prompt + spec) and `test(golden): Twilio Flex and NetSuite platform cases` (cases), separately.

### Task 6: PR 2 open and eval

- [ ] **Step 1:** `npx nx affected -t lint test build typecheck`. Expected: green.
- [ ] **Step 2:** Push and open the PR to `main`. Body: the owner reviews the two cases' `requirements` labels (sets `reviewed: true` or corrects them), then the listing eval runs (`pnpm --filter @xjobs/xjobs processor:eval`). Every listing bar must hold, and both new cases must score `mainStack` 1/1. Report the main-stack bar before and after (Task 4's newly counted uncoded mains). The `--posts` run waits until #250 and this PR have merged.
- [ ] **Step 3:** Rollout in the body, after deploy, on jobs read from then on (a few days):
  - new Twilio Flex, NetSuite and SharePoint-type jobs reject by rule 1;
  - every new reading with a platform as `main` spot-checked for being a platform job (Shopify-app or Salesforce-integration jobs read as platform-built);
  - 20 recent readings have sensible mains;
  - `db:vocab techTags list` for new uncoded technologies (frameworks approved with `--implies`);
  - then the owner runs `processor:eval -- --posts` once and sets the new `EMAIL_SENDING_KEY`.
- [ ] **Step 4:** Roadmap slice 25: built once both PRs merge, with the open rollout checks.
