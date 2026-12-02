# Email language and neutral wording Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Short list, label and hashtag lines stop voting on a posting's language, and the email writer and translator stop writing gendered or alternative forms about the applicant.

**Architecture:** Part 1 changes one function in the posting-language detector (`paragraphs()` skips short non-prose lines before it joins short lines into a run), bumps `FACTS_VERSION` so the matcher sweep rebuilds facts by itself, and adds a read-only comparison script the owner runs against dev before merging. Part 2 adds one rule to each of two system prompts. These are two independent PRs, both branched from `main` (never stacked).

**Tech Stack:** TypeScript (nodenext, strict), Vitest, `franc` 6.2.0 (pinned), NestJS scripts run with `tsx`, `claude -p` through `createClaudeExtractionModel`.

**Spec:** `docs/superpowers/specs/2026-12-02-email-language-and-neutral-wording-design.md`

## Global Constraints

- A line is left out only when it is shorter than `MIN_PARAGRAPH` (50 characters, trimmed) and is a list item, a label line or a hashtag line. A line of 50+ characters votes on its own as today, whatever it starts with.
- List item: starts with one of `•` `-` `*` `·` `▪` `✓` `→` `–` `◦` `►`, an emoji (`\p{Extended_Pictographic}`), or digits followed by `.` or `)`.
- Label line: `Label: value` (or `Label :` with a space before the colon), the label being one to three words with no colon inside.
- Hashtag line: every whitespace-separated word starts with `#`. Joined words without `#` get no rule.
- Every other threshold is unchanged: `MIN_TEXT` 200, `MIN_SHARE` 0.25, `MIN_MARGIN` 0.06, the groups, sentence pieces.
- `FACTS_VERSION` goes from 8 to 9.
- Existing detector tests keep their expectations. If one changes, stop and report it; do not edit the expectation.
- Prompts: the writer never turns the applicant's position into a gendered noun about them; neither prompt ever writes `ravi(e)`, `ravi·e`, `ravi/e`, `ravi-e`, `(ne)` or `·ne`. There are no code checks for these forms (owner, 2026-12-02); they are prompt rules only.
- Saved templates are not re-translated.
- The comparison script is read-only (SELECTs only), writes only under the `--out` folder, and refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1`.
- Branch from `main` in a worktree (other sessions share the main checkout). Push only with `git push -u origin <branch>`. Open the PRs with `gh pr create`; the human merges.

## Review Focus

1. **A short prose line that looks like a label or list item.** "Note: we hire across Europe" and "2.5 years with Go" are short prose that the rules leave out. That is acceptable only because they are short; a long one ("Note: we hire across Europe and support relocation for the right person") must still vote. Pinned in Task 1 by `isShortNonProse` cases on both sides of 50 characters.
2. **The send-time language check.** `email-send.service.ts` runs the same detector on the rendered email body and holds `wrong_language` on a confident mismatch. A rendered template must still read as its own language, or a correct French email would be held (or a wrong one let through). Pinned in Task 1 by the rendered-email tests.
3. **French with space before the colon** (`Lieu : Paris`, `Contrat : CDI`). This is the common French label form, so a label rule that misses it leaves French labels voting. Pinned in Task 1.
4. **Text from `htmlToPlainText`.** It writes `<li>` items as ` * item`, so `*` must count as a bullet, and long Spanish `<li>` sentences must still vote (Lesvexa). Pinned by the existing Lesvexa tests and the `*` case in Task 1.
5. **A comparison run on the wrong rows.** Facts built from text that changed after they were built (`n."updatedAt" > f."builtAt"`), or facts already at version 9, would show differences the detector did not cause. Pinned in Task 2 by the query's filter and by the `compareLanguages` test on unchanged rows.

---

## PR 1: `fix/posting-language-short-lines`

### Task 1: Short non-prose lines do not vote

**Files:**

- Modify: `apps/xjobs/src/modules/facts/rules/posting-language.ts` (`paragraphs()`, a new exported `isShortNonProse`, the doc comments)
- Modify: `apps/xjobs/src/modules/facts/rules/posting-language.fixtures.testing.ts` (add `EWEBWORLD`, `FRENCH_BULLETS`, `BILINGUAL_BULLETS`, `RENDERED_EN`, `RENDERED_FR`)
- Modify: `apps/xjobs/src/modules/facts/config/facts.config.ts` (`FACTS_VERSION = 9`, and extend its comment: "or which lines vote on the posting language")
- Modify: `apps/xjobs/src/modules/matcher/README.md:85` (posting language paragraph)
- Test: `apps/xjobs/src/modules/facts/rules/posting-language.spec.ts`

**Interfaces:**

- Produces: `export function isShortNonProse(line: string): boolean` in `posting-language.ts`. It takes a trimmed line and returns true only when `line.length < MIN_PARAGRAPH` and the line is a list item, label line or hashtag line. `detectPostingLanguages(text: string): PostingLanguages` keeps its signature.

- [ ] **Step 1: Add the fixtures**

  `EWEBWORLD`: the stored `descriptionText` of post role `01a23634-0c76-75bd-8c05-f463707b1da7` on dev, verbatim with its `\n` line breaks. It begins `Hello LinkedIn!\n\neWebWorld is Hiring!\n\n1. Full-Stack Engineer (.NET)\nExperience: 5+ Years…` and ends `…remotejobs eWebWorld`. Read it with the read-only `supabase-dev` MCP: `select "descriptionText" from normalized_jobs where id = '01a23634-0c76-75bd-8c05-f463707b1da7'`. Doc comment: the post that read `["fr", "en"]` on 2026-12-02.

  `FRENCH_BULLETS`: one or two French prose paragraphs (≥ 250 characters in all) about a backend role, then `Missions :`, five short French bullets (`• Concevoir des API REST`…), `Stack :`, five short tool bullets (`• Node.js, TypeScript`, `• PostgreSQL`…), and `Lieu : Paris` and `Contrat : CDI`.

  `BILINGUAL_BULLETS`: the spec's `FRENCH` and `ENGLISH_FR` prose with short tool bullets between them.

  `RENDERED_EN` and `RENDERED_FR`: the default template (`DEFAULT_TEMPLATE` in `libs/email/src/template.ts`) rendered for "Senior Backend Engineer" at "Acme": the fit line "With 6 years of experience building services in TypeScript and PostgreSQL, I can take on your payments platform from day one.", a LinkedIn URL and the name "Sam Doe". `RENDERED_FR` is its French version with the neutral wording ("Avec 6 ans d'expérience…", "Ce serait un plaisir d'échanger…").

- [ ] **Step 2: Write the failing tests** in `posting-language.spec.ts`

```ts
it.each(['• HTML, CSS & JavaScript', '- Go', '* React', '▪ Kafka', '✓ Remote', '→ Paris', '🚀 Join us', '1. Full-Stack Engineer (.NET)', '2) Backend', 'Experience: 5+ Years', 'Required Skills:', 'Lieu : Paris', 'Contrat : CDI', 'https://example.com/jobs', '#hiring #remote #dotnet'])('leaves out the short line %j', (line) => {
  expect(isShortNonProse(line)).toBe(true);
});

it.each([
  'Hello LinkedIn!',
  'eWebWorld is Hiring!',
  '5 years of experience with Go',
  'Interested candidates can share: x', // four words before the colon
  'hiring fullstackdeveloper dotnetdeveloper', // joined tags, no #
  '#hiring and more', // not every word is a tag
  '• Concevoir et développer des API REST pour nos clients', // 50+ chars
  'Note: we hire across Europe and support relocation for the right person', // 50+ chars
])('keeps the line %j', (line) => {
  expect(isShortNonProse(line)).toBe(false);
});

it('eWebWorld (English labels and tool lists) is not confident', () => {
  expect(detectPostingLanguages(EWEBWORLD)).toEqual({ codes: [], closeCalls: [], confident: false });
});

it('a French post with short bullets and labels keeps French', () => {
  expect(detectPostingLanguages(FRENCH_BULLETS)).toEqual({ codes: ['fr'], closeCalls: [], confident: true });
});

it('a bilingual post with short bullets gives both', () => {
  const r = detectPostingLanguages(BILINGUAL_BULLETS);
  expect(r.confident).toBe(true);
  expect([...r.codes].sort()).toEqual(['en', 'fr']);
});

it('long bullet sentences still vote', () => {
  // four Spanish sentences of 50+ chars, each a "• " bullet, ≥ 200 chars in all
  expect(detectPostingLanguages(SPANISH_LONG_BULLETS)).toEqual({ codes: ['es'], closeCalls: [], confident: true });
});

it.each([
  ['en', RENDERED_EN],
  ['fr', RENDERED_FR],
] as const)('a rendered %s email body still reads as its language (send-time check)', (code, body) => {
  expect(detectPostingLanguages(body)).toEqual({ codes: [code], closeCalls: [], confident: true });
});
```

`SPANISH_LONG_BULLETS` is a local constant in the spec file.

- [ ] **Step 3: Run the tests and see them fail**

Run: `npx nx test xjobs -- posting-language`
Expected: FAIL. `isShortNonProse` is not exported, and eWebWorld returns `{ codes: ['fr', 'en'], … confident: true }`.

- [ ] **Step 4: Implement `isShortNonProse` and use it in `paragraphs()`**

Three module-level regexes (`/u`): the list-item start from Global Constraints, `^[^\s:]+(?:\s+[^\s:]+){0,2}\s*:` for labels, and `^#\S+(?:\s+#\S+)*$` for hashtag lines. In `paragraphs()`, a line under `MIN_PARAGRAPH` for which `isShortNonProse` is true is skipped: it is not added to the run, and it does not flush the run. Update the `paragraphs()` doc comment and the threshold comment at the top of the file ("bump FACTS_VERSION") to name these rules. Also correct the `MIN_MARGIN` comment: "a bare list of tool names" now refers to a long line only, since short ones are left out.

- [ ] **Step 5: Bump `FACTS_VERSION` to 9 and update the matcher README**

In `matcher/README.md:85`, after "(a line of 50+ characters, or a run of shorter lines)", add that short list items, `Label: value` lines (a label of up to three words) and hashtag-only lines are left out first. Then `grep -rn "FACTS_VERSION\|factsVersion.*8" apps/xjobs/src --include=*.spec.ts` and update any test that pins the literal 8.

- [ ] **Step 6: Run the tests and see them pass**

Run: `npx nx test xjobs -- posting-language facts matcher`
Expected: PASS, including every existing detector test unchanged. If a fixture you wrote in Step 1 fails, rewrite the fixture's text (a franc quirk), never the expectation. Then `npx nx affected -t lint test build typecheck`: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/xjobs/src/modules/facts apps/xjobs/src/modules/matcher/README.md
git commit -m "fix(facts): short list, label and hashtag lines do not vote on the posting language"
```

### Task 2: `db:language-compare`, the merge gate

**Files:**

- Create: `apps/xjobs/src/scripts/language-compare-report.ts` (pure: args, grouping, samples)
- Create: `apps/xjobs/src/scripts/language-compare-report.spec.ts`
- Create: `apps/xjobs/src/scripts/language-compare.ts` (the DB read and the file writes, modelled on `post-sample.ts`)
- Modify: `apps/xjobs/package.json` (add the `db:language-compare` script, the same `tsx --conditions=@xjobs/source --tsconfig tsconfig.app.json` form as its neighbours)
- Modify: `CLAUDE.md` (Commands: a line after `db:post-sample`)

**Interfaces:**

- Consumes: `detectPostingLanguages`, `PostingLanguages` (Task 1), `FACTS_VERSION`.
- Produces:

```ts
export interface CompareRow {
  jobId: string;
  kind: 'job' | 'post_role';
  text: string;
  stored: PostingLanguages;
}
export interface CompareGroup {
  key: string;
  count: number;
  samples: Array<CompareRow & { detected: PostingLanguages }>;
}
export interface CompareReport {
  compared: number;
  unchanged: number;
  groups: CompareGroup[];
} // groups by count, descending
export function languageLabel(l: PostingLanguages): string;
export function compareLanguages(rows: Iterable<CompareRow>, samplesPerGroup?: number): CompareReport; // default 20
export function parseLanguageCompareArgs(argv: string[]): { days: number; out: string }; // defaults 14, 'tmp/language-compare'
export const LANGUAGE_COMPARE_USAGE: string;
```

The script streams rows to `compareLanguages`. A row whose detection deep-equals `stored` (codes, closeCalls, confident) counts as `unchanged`.

- [ ] **Step 1: Write the failing tests** in `language-compare-report.spec.ts`

```ts
expect(languageLabel({ codes: ['fr', 'en'], closeCalls: [], confident: true })).toBe('fr+en');
expect(languageLabel({ codes: [], closeCalls: [], confident: false })).toBe('not confident');
expect(languageLabel({ codes: [], closeCalls: [], confident: true })).toBe('none');
expect(languageLabel({ codes: ['nb'], closeCalls: [['da', 'nb']], confident: true })).toBe('nb (da/nb)');

// EWEBWORLD stored as fr+en lands in one group; the CLEAN.en row stored as en is unchanged
const r = compareLanguages([
  { jobId: 'a', kind: 'post_role', text: EWEBWORLD, stored: { codes: ['fr', 'en'], closeCalls: [], confident: true } },
  { jobId: 'b', kind: 'job', text: CLEAN.en, stored: { codes: ['en'], closeCalls: [], confident: true } },
]);
expect(r).toMatchObject({ compared: 2, unchanged: 1 });
expect(r.groups).toHaveLength(1);
expect(r.groups[0]).toMatchObject({ key: 'post_role: fr+en → not confident', count: 1 });

// samples are capped per group: 25 changed rows with samplesPerGroup 20 → count 25, 20 samples

expect(parseLanguageCompareArgs([])).toEqual({ days: 14, out: 'tmp/language-compare' });
expect(parseLanguageCompareArgs(['--days', '7', '--out', 'x'])).toEqual({ days: 7, out: 'x' });
expect(() => parseLanguageCompareArgs(['--days', '0'])).toThrow();
expect(() => parseLanguageCompareArgs(['--bogus'])).toThrow();
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs -- language-compare-report`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `language-compare-report.ts`**

- [ ] **Step 4: Implement `language-compare.ts`**

Header comment in the `post-sample.ts` style. Take the same guard order: `captureRemoteOptIn` before the env loads, then `assertLocalDatabase`. Query in keyset pages of 500, ordered by `f."jobId"`:

```sql
SELECT f."jobId", n.kind, n."descriptionText" AS text, f.facts->'postingLanguages' AS stored
FROM job_facts f JOIN normalized_jobs n ON n.id = f."jobId"
WHERE n.kind IN ('job', 'post_role')
  AND f."factsVersion" < ${FACTS_VERSION}
  AND f."builtAt" >= n."updatedAt"        -- same text the stored facts read
  AND f."updatedAt" >= now() - make_interval(days => ${days})
  AND f."jobId" > ${after}
ORDER BY f."jobId" LIMIT 500
```

A null `descriptionText` compares as `''`, as `combine.ts` does. Print `compared`, `unchanged`, then one line per group (`count  key`). Write each group's samples to `<out>/<key slug>.json` (`{ jobId, kind, stored, detected, text }[]`), and write `<out>/summary.json`.

- [ ] **Step 5: Run the script on the local stack** (see the `local-db-commands` note: prefix `DATABASE_URL`)

Run: `DATABASE_URL=<local> pnpm --filter @xjobs/xjobs db:language-compare -- --days 14 --out tmp/language-compare`
Expected: exits 0 and prints counts (the local data may have no changes). Without the prefix against a remote URL it refuses with the remote-database error.

- [ ] **Step 6: Add the CLAUDE.md line and commit**

CLAUDE.md line: ``- `pnpm --filter @xjobs/xjobs db:language-compare -- [--days <n>] [--out <dir>]`: read-only one-off: stored posting languages against the current detector on the same text, for facts older than `FACTS_VERSION` built in the last n days (default 14), grouped by change with 20 sample texts per group under `--out` (default `tmp/language-compare`); run before merging a detector change, while dev still has the old facts (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).``

```bash
git add apps/xjobs/src/scripts/language-compare* apps/xjobs/package.json CLAUDE.md
git commit -m "feat(scripts): db:language-compare, the posting-language change report"
```

- [ ] **Step 7: Open PR 1 and hand the gate to the owner**

Push and open the PR. In the body, include the owner's command, to run **before merge** (after deploy, dev's facts are rebuilt at version 9 and there is nothing left to compare):

```bash
XJOBS_ALLOW_REMOTE_DB=1 pnpm --filter @xjobs/xjobs db:language-compare -- --days 14
```

Also include the expected eWebWorld group (`post_role: fr+en → not confident`). Add what would block the merge: a group of misread long tool-list bullets (for example `job: en → fr`), which means adding the spec's fallback before merge. Add the rollout from the spec: `db:match-shares -- --days 7` before the deploy and again after the sweep has rebuilt the facts (about 200 jobs a minute), then the owner rereads the email language of the next non-English posts.

## PR 2: `fix/email-neutral-wording`

### Task 3: Gender-neutral rules in both prompts

**Files:**

- Modify: `apps/xjobs/src/modules/email/writer/translate.ts` (`TRANSLATE_SYSTEM_PROMPT`)
- Modify: `apps/xjobs/src/modules/email/writer/writer.prompt.ts` (`WRITER_SYSTEM_PROMPT`, the `fit` slot)
- Modify: `apps/xjobs/src/modules/email/README.md` (one line each where the translator and the writer are described)
- Test: `apps/xjobs/src/modules/email/writer/translate.spec.ts`, `apps/xjobs/src/modules/email/writer/email-writer.spec.ts` (its `WRITER_SYSTEM_PROMPT` describe)

These prompts are not part of `EMAIL_SENDING_KEY`, which hashes only the post-extraction prompt (`processor/services/email-gate.ts`), so sending stays on.

- [ ] **Step 1: Write the failing tests**

```ts
// translate.spec.ts
it('asks for wording that does not depend on the writer’s gender', () => {
  expect(TRANSLATE_SYSTEM_PROMPT).toContain("writer's gender is unknown");
  for (const form of ['ravi(e)', 'ravi·e', 'ravi/e', 'ravi-e', '(ne)', '·ne']) expect(TRANSLATE_SYSTEM_PROMPT).toContain(form);
  expect(TRANSLATE_SYSTEM_PROMPT).toContain("Ce serait un plaisir d'échanger");
});
// email-writer.spec.ts, in describe('WRITER_SYSTEM_PROMPT')
it('keeps the fit line free of gendered words about the applicant', () => {
  expect(WRITER_SYSTEM_PROMPT).toContain("applicant's gender is unknown");
  expect(WRITER_SYSTEM_PROMPT).toContain('Ingénieur Fullstack avec 3 ans');
  expect(WRITER_SYSTEM_PROMPT).toContain("Avec 6 ans d'expérience en développement fullstack");
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs -- translate email-writer`
Expected: FAIL on the new `toContain`s.

- [ ] **Step 3: Add the rules (exact copy)**

Translator: a new paragraph after the last one (`…do not add or drop sentences.`):

```text
The writer's gender is unknown. Write the first person so that no word depends on it: never an alternative or inclusive form such as ravi(e), ravi·e, ravi/e, ravi-e, (ne) or ·ne, and never a form that assumes one gender. Rephrase instead: "Ce serait un plaisir d'échanger…", not "Je serais ravi(e) d'échanger…".
```

Writer: append to the `fit` bullet, after `Null if you cannot write it from these facts.`:

```text
The applicant's gender is unknown. In a language whose nouns or adjectives about the applicant change with gender, write the fit so that no word about the applicant depends on it: do not turn the applicant's position into a noun about them (not "Ingénieur Fullstack avec 3 ans d'expérience…"), never write an alternative form such as ingénieur(e) or ravi·e, and speak of the experience instead ("Avec 6 ans d'expérience en développement fullstack…").
```

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx nx test xjobs -- translate email-writer`, then `npx nx affected -t lint test build typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/email
git commit -m "fix(email): wording that does not depend on the applicant's gender"
```

### Task 4: The manual run, its outputs in the PR

**Files:**

- Create, untracked and deleted after the run: `apps/xjobs/src/scripts/neutral-wording-sample.ts`

The script builds the model the way `email.module.ts` does (`createClaudeExtractionModel` with `PROCESSOR_EXTRACTION_MODEL`, `PROCESSOR_EFFORT`, `PROCESSOR_CALL_TIMEOUT_MS`, `claudeBin(process.env)`). It calls `translateTemplate(model, DEFAULT_TEMPLATE, l)` for `fr`, `es`, `it`, `pt`, `de`, twice each, and `new EmailWriter(model).write(...)` in `fr` for three French post roles, twice each: 16 calls. It writes the outputs to `apps/xjobs/tmp/neutral-wording/outputs.md`. For the three posts, use the `descriptionText` and extracted title of three `post_role` jobs whose facts read `["fr"]`, read through the `supabase-dev` MCP and saved under `apps/xjobs/tmp/neutral-wording/` (ignored by git). For the writer input, use position "Fullstack Engineer", 6 years, and two technologies each post names.

- [ ] **Step 1: Write the script and the inputs**
- [ ] **Step 2: Run it**

Run: `pnpm --filter @xjobs/xjobs exec tsx --conditions=@xjobs/source --tsconfig tsconfig.app.json src/scripts/neutral-wording-sample.ts`
It needs `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` in the shell. If neither is set, stop and ask the owner to run it with `! <command>`; never read `.env`.
Expected: 16 outputs. Check each one yourself: no `(e)`, `·e`, `/e` or `-e` forms, no gendered noun or adjective about the writer, every placeholder kept. Any failure goes in the PR as a finding; do not tune the prompt silently.

- [ ] **Step 3: Delete the script, open PR 2** with the outputs in its body for the owner to read. The PR merges on the owner's reading; nothing runs after deploy (the next translation and the next draft use the new prompts).
