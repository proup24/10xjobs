# Markdown emphasis in quote matching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The processor's quote checks ignore markdown `*` and `#` on both sides, so golden post #80 (and real markdown posts) stop losing their verdict quote. Then one pinned post eval runs, and if it passes, its key turns automatic sending back on.

**Architecture:** `quoteFinder` in `processor/rules/validate.ts` gets an opt-in `ignoreEmphasis` option that removes `[*#]` from the text and the quote before `normalizeForQuote`. Listing `checkQuotes` and the post assembler's quote checks opt in. The email writer and the post assembler's employer-name check keep the default (strict).

**Tech Stack:** TypeScript (strict, nodenext), Vitest, Nx; `claude -p` 2.1.314 for the eval.

**Spec:** `docs/superpowers/specs/2026-12-14-post-quote-markdown-design.md`

## Global Constraints

- Work only in the worktree `/home/lab/apps/10xjobs/.worktrees/post-quote-markdown` (branch `docs/post-quote-markdown`). Never touch the main checkout, except to `cd` there for the eval in Task 4.
- One PR to `main`, never stacked. Push only as `git push -u origin docs/post-quote-markdown`, and open the PR with `gh pr create --base main`. The human merges.
- Never open, read, cat or grep a `.env*` file.
- `normalizeForQuote` does not change. `email/writer/check-draft.ts` does not change.
- Fold only `*` and `#`. Never `_` or backticks.
- The verdict check stays hard: it still throws `verdict.quote`.
- No prompt, schema, `FACTS_VERSION` or other version change. No migration, no reprocessing.
- The eval runs with `claude` 2.1.314 (`CLAUDE_CODE_VERSION`), and only after the owner says yes to spending about $3.85.

## Review Focus

1. A quote made only of markers (`**`, `###`) is empty after folding. Expect: not found, because `includes('')` would otherwise pass the hard verdict check. Test in Task 1.
2. An employer name written with markers (`**Joblet-AI**`) when the post has `**Company:** Joblet-AI`. Expect: the name is dropped and counted, because the name becomes `companyName` word for word. Test in Task 2.
3. An email quote with markers and an underscore address (`**Email:** first_last@acme.io`, quoted as `Email: first_last@acme.io`). Expect: it passes, and the address is still found. Test in Task 2.
4. The email writer given `**Joblet-AI**` as the company against `**Company:** Joblet-AI`. Expect: refused (strict). Test in Task 3.
5. A listing title or description in markdown (`**Salary:** $120k`, quoted as `Salary: $120k`). Expect: the quote is kept and the fact is not downgraded. Test in Task 1.

---

### Task 0: Install dependencies in the worktree

The worktree has no `node_modules` yet.

- [ ] **Step 1:** In the worktree root, run `pnpm install --frozen-lockfile`. Expected: it exits 0, and `apps/xjobs/node_modules/.bin/tsx` and `vitest` exist.

### Task 1: The folding finder and the listing quote checks

**Files:**

- Modify: `apps/xjobs/src/modules/processor/rules/validate.ts` (`quoteFinder` at lines 21–25; `checkQuotes` at about line 163)
- Test: `apps/xjobs/src/modules/processor/rules/validate.spec.ts`

**Interfaces:**

- Produces: `quoteFinder(text: string, options?: { ignoreEmphasis?: boolean }): (quote: string) => boolean`. The default is `ignoreEmphasis: false`, which is exactly today's behaviour.
- Produces (not exported, or exported for tests only): `stripEmphasis(s: string): string`, which removes every `*` and `#`.

- [ ] **Step 1: Write the failing tests** in `validate.spec.ts`. Add `quoteFinder` to the import. Then add:

```ts
describe('quoteFinder ignoreEmphasis', () => {
  const cases: [string, string, boolean][] = [
    ['**Company:** Joblet-AI', 'Company: Joblet-AI', true],
    ['**REMOTE OPPORTUNITY | FORWARD DEPLOYED ENGINEER (FDE) **', 'REMOTE OPPORTUNITY | FORWARD DEPLOYED ENGINEER (FDE)', true],
    ["### What You'll Do", "What You'll Do", true],
    ['**Company:** Joblet-AI', '**Company:** Joblet-AI', true],
    ['We are #hiring now', 'We are hiring now', true],
    ['Company: Joblet-AI', 'Company: Acme', false],
    ['email first_last@acme.io', 'first_last@acme.io', true],
  ];
  it.each(cases)('%j holds %j: %s', (text, quote, found) => {
    expect(quoteFinder(text, { ignoreEmphasis: true })(quote)).toBe(found);
  });

  it('does not fold by default (rows 1-3 are not found today)', () => {
    expect(quoteFinder('**Company:** Joblet-AI')('Company: Joblet-AI')).toBe(false);
    expect(quoteFinder("### What You'll Do")("What You'll Do")).toBe(false);
  });

  it('does not fold _ or backticks', () => {
    const found = quoteFinder('use __bold__ and `code`', { ignoreEmphasis: true });
    expect(found('use bold and code')).toBe(false);
  });

  it('never finds a quote that is empty after folding', () => {
    const found = quoteFinder('**Company:** Joblet-AI', { ignoreEmphasis: true });
    expect(found('**')).toBe(false);
    expect(found(' ### ')).toBe(false);
  });
});
```

In the existing `describe('checkQuotes', ...)`, add:

```ts
it('keeps a quote that drops the markdown markers of the input', () => {
  const doc = quietDocument();
  doc.seniority.quote = 'Salary: $120k';
  const r = checkQuotes(doc, input('**Salary:** $120k\n### Requirements'));
  expect(r.quoteFailures).toBe(0);
  expect(r.doc.seniority.quote).toBe('Salary: $120k');
});
```

- [ ] **Step 2: Run them and check they fail.** Run `cd apps/xjobs && npx vitest run src/modules/processor/rules/validate.spec.ts`. Expected: the `ignoreEmphasis` rows 1–3 and 5, and the new `checkQuotes` test, fail. The "default" and "empty after folding" tests may already pass.

- [ ] **Step 3: Implement.**
  - Add `stripEmphasis(s) = s.replace(/[*#]/g, '')`.
  - Give `quoteFinder` the options parameter. With `ignoreEmphasis`, apply `stripEmphasis` before `normalizeForQuote`, on both the haystack and the quote.
  - With `ignoreEmphasis` only, a quote whose normalized form is `''` returns `false`. The default path stays byte-for-byte as today.
  - Update the doc comment.
  - In `checkQuotes`, call `quoteFinder(..., { ignoreEmphasis: true })`.

- [ ] **Step 4: Run them and check they pass.** Run the same command. Expected: every test in `validate.spec.ts` passes.

- [ ] **Step 5: Commit.** Run `git add` on both files, then `git commit -m "feat(processor): listing quote checks ignore markdown * and #"`.

### Task 2: Post assembler: fold the quotes, keep the employer name strict

**Files:**

- Modify: `apps/xjobs/src/modules/processor/services/post-assembler.service.ts` (about line 70, `inText`; `checkEmployer`)
- Test: `apps/xjobs/src/modules/processor/services/post-assembler.service.spec.ts`

**Interfaces:**

- Consumes: `quoteFinder(text, { ignoreEmphasis: true })` from Task 1.

- [ ] **Step 1: Write the failing tests** in `post-assembler.service.spec.ts`. Import `loadPostGolden` from `../golden/posts/golden-posts`, then add:

```ts
describe('markdown posts', () => {
  // Golden post #80 (index 80): bold labels and ### headings.
  const case80 = loadPostGolden()[80];
  const text80 = case80.sources[0].text;
  const input80: PostingInput = { jobId: 'j', title: null, description: text80, truncated: false };
  const noLinks = { emails: [], linkedinJobIds: [], urls: [] };

  it('is golden post #80', () => {
    expect(case80.rawItemId).toBe('01a2020e-82e4-716c-a3d6-bb071505c668');
    expect(text80).toContain('**Company:** Joblet-AI');
  });

  it('assembles #80 with a verdict quote written without the markers', async () => {
    const o = output();
    o.verdict.quote = 'Company: Joblet-AI';
    await expect(run(o, input80, noLinks, text80)).resolves.toBeDefined();
  });

  it('still throws on a verdict quote of markers only', async () => {
    const o = output();
    o.verdict.quote = '**';
    expect(await invalidPath(o, input80, noLinks, text80)).toBe('verdict.quote');
  });

  it('drops an employer name that carries markers', async () => {
    const o = output(role({ email: null, emailQuote: '', kinds: [], quote: '' }));
    o.verdict.quote = 'Company: Joblet-AI';
    o.roles[0].employer = { name: '**Joblet-AI**', quote: 'Company: Joblet-AI' };
    const out = await run(o, input80, noLinks, text80);
    expect(out.doc.roles[0].employer).toEqual({ name: null, quote: 'Company: Joblet-AI' });
    expect(out.quoteFailures).toBe(1);
  });

  it('keeps an employer name written without markers', async () => {
    // Same setup as above, with name 'Joblet-AI': the name is kept, quoteFailures 0.
  });

  it('accepts an email quote without markers and finds an underscore address', async () => {
    const text = '**Email:** first_last@acme.io\nWe are hiring';
    const i: PostingInput = { ...input80, description: text };
    const o = output(role({ email: 'first_last@acme.io', emailQuote: 'Email: first_last@acme.io', quote: 'Email: first_last@acme.io' }));
    o.roles[0].employer = { name: null, quote: '' };
    const out = await run(o, i, { emails: ['first_last@acme.io'], linkedinJobIds: [], urls: [] }, text);
    expect(out.doc.roles[0].howToApply.email).toBe('first_last@acme.io');
  });
});
```

Fill in "keeps an employer name written without markers" as described in its comment. If the `role()` helper's listing facts carry quotes that are not in `text80`, those quotes are cleared and counted. So the employer-name tests assert on `employer` and on the _difference_ in `quoteFailures` between the marker name and the plain name (exactly 1), not on an absolute count. Adjust the absolute `toBe(1)` above if needed.

- [ ] **Step 2: Run them and check they fail.** Run `cd apps/xjobs && npx vitest run src/modules/processor/services/post-assembler.service.spec.ts`. Expected: "assembles #80…" fails with `verdict.quote`, and the email-quote test fails with `emailQuote`.

- [ ] **Step 3: Implement.**
  - Create two finders over `postText`: `inText = quoteFinder(postText, { ignoreEmphasis: true })` for the verdict quote, the email quote, `clearBad` (role and employer quotes), and `nameInText = quoteFinder(postText)` (strict) for `employer.name` alone.
  - Add a comment on `nameInText`: the name becomes `companyName` word for word, so markers must not pass.
  - `containsAddress` is unchanged.

- [ ] **Step 4: Run them and check they pass.** Run the same command. Expected: every test in the file passes, the existing ones included.

- [ ] **Step 5: Commit.** Run `git commit -m "feat(processor): post quote checks ignore markdown * and #; employer name stays strict"`.

### Task 3: Pin the email writer, update the README, run the full checks, open the PR

**Files:**

- Test: `apps/xjobs/src/modules/email/writer/check-draft.spec.ts`
- Modify: `apps/xjobs/src/modules/processor/README.md` (the "Contact checks" bullet, about line 41)

- [ ] **Step 1: Write the pin test** in `check-draft.spec.ts`. It calls `checkDraft` directly, not through the fixture `run`:

```ts
it('refuses a company that carries the post markdown markers', () => {
  const r = checkDraft({ ...base, company: '**Joblet-AI**' }, { postText: '**Company:** Joblet-AI', extractedTitle: 'Backend Engineer', tech: [] });
  expect(r.slots.company).toBeNull();
});
```

- [ ] **Step 2: Run it.** Run `cd apps/xjobs && npx vitest run src/modules/email/writer/check-draft.spec.ts`. Expected: PASS, because `check-draft.ts` is unchanged. This test pins behaviour; it is not red-first.

- [ ] **Step 3: Add a README sentence** to the end of the "Contact checks" bullet: "Quote checks (listing `checkQuotes`, the post verdict, email and role quotes) ignore markdown `*` and `#` on both sides, so `Company: Joblet-AI` matches `**Company:** Joblet-AI`; the employer name and the email writer's values are still matched strictly, because they are used word for word. Design: `docs/superpowers/specs/2026-12-14-post-quote-markdown-design.md`."

- [ ] **Step 4: Run the grep check.** Run `grep -rn "quoteFinder(" apps/xjobs/src --include=*.ts | grep -v spec`. Expected: exactly three call sites without `ignoreEmphasis: true`: the definition, `check-draft.ts` and `nameInText` in `post-assembler.service.ts`.

- [ ] **Step 5: Run CI's checks.** Run `npx nx run-many -t lint test typecheck build -p xjobs`. Expected: all of them pass. If a test that is not ours fails, report it with its output; do not fix it here.

- [ ] **Step 6: Commit, push and open the PR.**
  - Run `git commit -m "test(email): pin strict matching for markdown company; docs(processor): quote folding"`.
  - Run `git push -u origin docs/post-quote-markdown`.
  - Run `gh pr create --base main` with the title "fix(processor): quote checks ignore markdown \* and #".
  - The PR body covers: why (#80, sending off since #246), what changed, what didn't (prompt, schema, versions, `normalizeForQuote`, email writer), and the eval steps from Task 4 as the rollout. End it with the attribution line.
  - Wait for CI to go green. If the database or e2e job fails at Supabase start because a port is in use, rerun the failed job.

### Task 4: The pinned post eval (paid: ask the owner first)

Run it from the PR branch, before or after merge. The code under test is the worktree's.

- [ ] **Step 1: Ask the owner.** Ask: "Run the full post eval now? About $3.85 on your Claude subscription." Stop until they say yes.

- [ ] **Step 2: Install 2.1.314 privately.**

```bash
CLAUDE_PIN=/tmp/claude-1000/s/425864094554/scratchpad/claude-2.1.314
npm install --prefix "$CLAUDE_PIN" @anthropic-ai/claude-code@2.1.314
PATH="$CLAUDE_PIN/node_modules/.bin:$PATH" DISABLE_AUTOUPDATER=1 claude --version
```

Expected: `2.1.314 (Claude Code)`. If it prints anything else, stop and report.

- [ ] **Step 3: Run the eval** in one shell, so the version printed before, the eval and the version printed after all use the same `PATH`:

```bash
W=/home/lab/apps/10xjobs/.worktrees/post-quote-markdown
export PATH="$CLAUDE_PIN/node_modules/.bin:$PATH" DISABLE_AUTOUPDATER=1
claude --version
cd /home/lab/apps/10xjobs && "$W/apps/xjobs/node_modules/.bin/tsx" --conditions=@xjobs/source \
  --tsconfig "$W/apps/xjobs/tsconfig.app.json" "$W/apps/xjobs/src/scripts/processor-eval.ts" --posts \
  2>&1 | tee /tmp/claude-1000/s/425864094554/scratchpad/post-eval.log
claude --version
```

Run it in the background, because it takes a long time. The eval refuses to start unless `claude --version` is 2.1.314, so a wrong version costs nothing. Do not open any `.env` file: the script loads its credential itself from the main checkout root.

- [ ] **Step 4: Report** to the owner:
  - both version lines;
  - each bar, passed or failed;
  - #80's result;
  - the cost.

  Then:
  - **Every bar passes:** give the printed `EMAIL_SENDING_KEY=… (model …)` line. The owner sets it on the hosted engine; Claude has no SSH.
  - **The only failure is #155:** say so, and leave it to the owner to relabel or waive it.
  - **Any other failure:** report the failing cases with their rejection texts, and change nothing.

- [ ] **Step 5: After the key is set (owner):** check the dev rollout from the spec. The first `email_sends` rows move to `sent`, and none of them is for a tier-3 role. Record the week's `verdict.quote` failures from `db:analyze` as the baseline.
