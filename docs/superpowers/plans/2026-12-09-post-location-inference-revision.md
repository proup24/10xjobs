# Post Location Inference Revision Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hashtags stop meaning anything for location (`placeHint` gone everywhere), the post prompt gets a rule for vague time-zone lines, ingest stops keeping the dash in "Mail:-address", and golden post cases 150–165 carry the owner's rulings as reviewed labels, so the full post eval can pass and print the new `EMAIL_SENDING_KEY`.

**Architecture:** Mostly removal. `placeHint` leaves the post model output, the assembler, the golden types and scoring, the eval report and the labels. The stored post document schema still accepts a legacy `placeHint` key and drops it, so no schema version changes. The post prompt replaces its `placeHint` section with "hashtags are ignored for location". The email regex in `sortLinks` stops matching a leading mark, with a `NORMALIZER_VERSION` bump. `cases.json` is edited by hand, and a spec pins each ruling.

**Tech Stack:** TypeScript (nodenext, strict), Zod 4, NestJS, Vitest, `claude -p` structured output.

**Spec:** `docs/superpowers/specs/2026-12-09-post-location-inference-revision.md` (binding; D3–D5, the case rulings, P1, P6 to P11). The base spec `docs/superpowers/specs/2026-12-09-post-location-inference-design.md` is context. Where the two disagree, the revision wins.

## Global Constraints

- One PR to `main` from branch `feat/post-location-revision` in a new worktree `.worktrees/post-location-revision-build`, created from `origin/main` (Task 0). Never a stacked PR. Never switch branches in the main checkout.
- Do **not** bump `EXTRACTION_SCHEMA_VERSION` or `POST_SCHEMA_VERSION` (1). A stored post document whose roles carry `placeHint` (an object or `null`) must still parse.
- Do not bump `FACTS_VERSION` or `MATCHER_VERSION`: nothing that facts or the matcher read changes.
- Bump `NORMALIZER_VERSION` 11 → 12 (P10).
- Hashtags are ignored for location only: they set no place, no requirement and no `sponsorship`. They stay in the text the model reads, and the verdict rules still read them ("a staffing tag wall is not a junk sign", D5). No hashtag stripping at ingest, and no named clue type (D4, D5).
- The listing prompt (`system.prompt.ts`) does not change. The P8 rule goes in the post head only.
- P8 (owner, 12-09): a line asking for a country's hours with no zone named ("US Team Shift Overlap", "US hours", "US time zones") takes that country's span; US → `fromUtc -8, toUtc -5`. A posting-wide line goes on every opening.
- P6 (owner, 12-09): no scoring change. `PostGoldenRole.employer` becomes optional (absent: a judgment call, never scored).
- Golden labels in cases 150–165 become owner-reviewed: `"reviewed": true, "reviewedBy": "owner"` on the verdict and on every role.
- `processor:eval -- --posts` costs about $3, and `--case` runs cost too: **ask the owner before every run.** A passing full run prints the new `EMAIL_SENDING_KEY`. Automatic sending on dev stays off until the owner sets it on the hosted engine.
- A new decision or problem found while building goes into the revision spec (as P12 and on), not settled silently.
- Prettier runs on save; CI runs `npx nx affected -t lint test build typecheck`.

## Review Focus

1. A role stored on dev before this change with `placeHint: {places, quote}` or `placeHint: null`. It must parse in `db:role-links` and anywhere else that reads `postDocumentSchema`, and come out with no `placeHint` key (Task 1 tests).
2. "Mail:-addr@x.com", "Email:- addr", "(addr@x.com)" and "e-mail: addr". The leading mark must be dropped while a plain `first.last@x.com` and `_jobs@x.com` stay whole (Task 4 tests).
3. A post whose only clue is a country hashtag (StartupIndia, egyptjobs, PuneJobs) or a staffing tag wall (c2c w2 usc). The opening stays `unstated`, with no requirement and no `sponsorship` change. The verdict is unaffected (golden cases 156, 157 and 159, which the eval scores; the prompt test in Task 3).
4. A vague hours line naming no country ("overlap with the client's team") writes no time zone. The P8 rule covers only a country's hours (prompt wording in Task 3; the eval does not score this, so a reviewer reads the sentence).
5. The eval report and its JSON written to `last-report.*.json` no longer mention place hints. Nothing in `apps/web` or `libs` reads `placeHint` (checked 12-09: no hits; Task 6 re-checks with grep).

---

### Task 0: Worktree and branch

**Files:** none (git only)

- [ ] **Step 1:** From the main checkout's repo (without switching its branch), run `git fetch origin` and `git worktree add .worktrees/post-location-revision-build -b feat/post-location-revision origin/main`.
- [ ] **Step 2:** In the new worktree, bring over the spec and plan commits: `git cherry-pick origin/main..docs/post-location-inference-revision`. Expected: they apply cleanly, since they touch only the revision spec and this plan.
- [ ] **Step 3:** `pnpm install --frozen-lockfile`, then `npx nx test xjobs`. Expected: PASS (the baseline before any change).

### Task 1: Drop `placeHint` from the post model output, assembler and stored document (D3)

**Files:**

- Modify: `apps/xjobs/src/modules/processor/schema/post-extraction.ts` (delete `storedHintPlace`, `placeHintSchema` and `PlaceHint`; drop `placeHint` from `postModelOutputSchema`; the legacy key in `postDocumentSchema`)
- Modify: `apps/xjobs/src/modules/processor/schema/index.ts` (if it re-exports `placeHintSchema`/`PlaceHint`)
- Modify: `apps/xjobs/src/modules/processor/services/post-assembler.service.ts` (lines ~80 and ~137: stop destructuring and copying `placeHint`)
- Modify fixtures: `schema/fixture-post.testing.ts`, `services/processor.service.spec.ts:904`, `services/post-pipeline.service.spec.ts:60`, `services/post-assembler.service.spec.ts:53`, `golden/posts/score-posts.spec.ts:69` (delete each `placeHint: null`)
- Test: `schema/post-extraction.spec.ts`, `services/post-assembler.service.spec.ts`

**Interfaces:**

- Produces: `PostModelOutput['roles'][number]` has no `placeHint`; `PostDocument['roles'][number]` has no `placeHint` (the inferred output type). `postDocumentSchema` input still accepts an optional `placeHint` of any value on a role and drops it.

- [ ] **Step 1: Write the failing tests.** In `post-extraction.spec.ts`, replace the `describe('placeHint and implied places')` block with `describe('implied places, and the legacy placeHint')`, keeping the implied-with/without-places test. Add:

```ts
it('reads a stored role that still carries a placeHint, and drops it', () => {
  for (const legacy of [{ places: [{ kind: 'country', code: 'IN' }], quote: 'IndiaHiring' }, null]) {
    const doc = fixtureHiringPost() as unknown as { roles: Record<string, unknown>[] };
    doc.roles[0].placeHint = legacy;
    const parsed = postDocumentSchema.parse(doc);
    expect(parsed.roles[0]).not.toHaveProperty('placeHint');
  }
});

it('the post model output has no placeHint and allows implied', () => {
  // role, post(): as in the old test, without placeHint
  expect(schema.safeParse(post(role)).success).toBe(true);
  expect(schema.safeParse(post(implied)).success).toBe(true);
  expect(schema.safeParse(post({ ...role, placeHint: null })).success).toBe(false); // strict
});
```

In `post-assembler.service.spec.ts`, replace "copies the role placeHint onto the stored role" with `it('stores no placeHint on a role')`: `expect(out.doc.roles[0]).not.toHaveProperty('placeHint')`.

- [ ] **Step 2: Run them and check that they fail:** `npx vitest run apps/xjobs/src/modules/processor/schema/post-extraction.spec.ts apps/xjobs/src/modules/processor/services/post-assembler.service.spec.ts` (from the repo root, or `npx nx test xjobs -- <path>`). Expected: FAIL (the model output still accepts `placeHint: null`, and the role keeps the key).
- [ ] **Step 3: Implement.** In `postDocumentSchema`, the role becomes `z.strictObject({ roleKey, title, ...roleFields, facts, placeHint: z.unknown().optional() }).transform(({ placeHint: _legacy, ...role }) => role)`, with a comment: "Roles stored before 12-09 carry a `placeHint` (revision D3); it is read and dropped, so no `POST_SCHEMA_VERSION` bump." Drop `placeHint` from `postModelOutputSchema` and from the assembler. Delete the hint schema and type, and the `placeHint: null` lines in fixtures. `buildModelPlace` then has no importer outside `model-output.ts` (checked 12-09): make it module-private again.
- [ ] **Step 4: Run the tests:** `npx nx test xjobs` and `npx nx typecheck xjobs`. Expected: PASS. A `placeHint` type error left anywhere (golden scoring included) is fixed in Task 2. If typecheck fails only there, go on to Task 2 and commit both together.
- [ ] **Step 5: Commit:** `git commit -m "refactor(processor): drop placeHint from post roles; stored ones still parse"`

### Task 2: Golden scoring without place hints; `employer` optional (D3, P6, P9)

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/golden-posts.ts` (`PostGoldenRole`: delete `placeHint`; make `employer?: string | null`)
- Modify: `apps/xjobs/src/modules/processor/golden/posts/score-posts.ts` (delete `PlaceHintScore`, `hintKey`, `hintKeys`, `PostScore.placeHints`, `PostEvalReport.placeHints`, the `'placeHint (reported)'` member of `PostFailure['bar']`, and their computation in `scorePost`, `summarizePosts` and `failuresOf`; drop the now-unused `GoldenPlace` import)
- Modify: `apps/xjobs/src/scripts/processor-eval.ts:212-218` (delete the "place hints" line)
- Modify: `apps/xjobs/src/scripts/` post-golden import script, only if it writes `placeHint` (`grep -rn placeHint apps/xjobs/src/scripts`)
- Test: `apps/xjobs/src/modules/processor/golden/posts/score-posts.spec.ts`

**Interfaces:**

- Consumes: Task 1's role type without `placeHint`.
- Produces: `PostGoldenRole.employer?: string | null`, with the doc comment "The employer as labelled; absent when it is a judgment call. Not scored (the eval prints it only)." `PostScore` and `PostEvalReport` have no `placeHints`.

- [ ] **Step 1: Write the failing test.** Delete the two placeHint tests in `score-posts.spec.ts` (from about line 431 to line 489). Add:

```ts
it('reports no place hints', async () => {
  const report = summarizePosts([score]); // any scored hiring case already built in this file
  expect(report).not.toHaveProperty('placeHints');
  expect(score).not.toHaveProperty('placeHints');
});

it('scores a role labelled with no employer the same as one with an employer', () => {
  // same case twice, one role label without `employer`: equal emailExact, roleFacts, failures
});
```

- [ ] **Step 2: Run the tests and check that they fail:** `npx nx test xjobs -- score-posts`. Expected: FAIL on `placeHints`.
- [ ] **Step 3: Implement** the deletions listed under Files.
- [ ] **Step 4: Run the tests:** `npx nx test xjobs` and `npx nx typecheck xjobs`. Expected: PASS, and `grep -rn "placeHint\|PlaceHint" apps/xjobs/src --include=*.ts` lists only the legacy line in `post-extraction.ts`, its spec, and the prompt and prompt spec (Task 3).
- [ ] **Step 5: Commit:** `git commit -m "refactor(processor): golden posts score no place hints; employer label optional"`

### Task 3: Post prompt: hashtags ignored for location; country-hours rule (D3, D5, P8)

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/post-system.prompt.ts` (roles intro line ~65; section "Where a post's role is, when it does not say"; delete `### \`placeHint\``)
- Test: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts` (`describe('post place inference')`)

The edits (the content is fixed; the wording is close to final):

- Roles intro: "plus `employer`, `authorRelation` and `howToApply`" (drop `placeHint`).
- Conflicting clues: "clues naming two different countries set none: the opening stays `unstated`." (drop "and both countries go in `placeHint`").
- Weak clues: "These never give a place: email or website domains …" (drop ", nor a hint").
- Time-zone bullet gains: "A line asking for a country's hours with no zone named ("US Team Shift Overlap", "US hours", "US time zones") takes that country's span: US -> -8...-5. It is posting-wide, so it goes on every opening." Keep "UAE timings (GST)" and "EST hours" as examples.
- Replace the `### \`placeHint\``section with a`### Hashtags`section: keep the sentence "Hashtags reach you with their '#' removed, usually as a run of joined or lower-case tag words at the end of the post: "…". Such tag words are hashtags for every rule here." Then: "Hashtags are ignored for location: a tag naming a country or city (IndiaHiring, StartupIndia, PuneJobs, egyptjobs) and US staffing tags (c2c, w2, usc, greencard, h1b) set no opening place, no`workAuthorization`requirement and no`sponsorship`. They still count for the verdict rules above."

- [ ] **Step 1: Write the failing tests** in `describe('post place inference')`:
  - Drop `'placeHint'` and `'IndiaHiring'` from the "teaches implied post places" list.
  - `it('has no placeHint anywhere')`: `expect(POST_PROMPT_HEAD).not.toContain('placeHint')`.
  - Rename "says hashtags arrive without their # and stay hints" to `it('says hashtags arrive without their # and set nothing for location')`, keeping both current asserts, plus `toContain('Hashtags are ignored for location')` and `toContain('They still count for the verdict rules')`.
  - `it('gives a country\'s hours its span')`: `toContain('US Team Shift Overlap')` and `toContain('US -> -8...-5')`.
  - Rename "names the weak clues that set no place and no hint" to "… that set no place" (same asserts).
  - Keep "never teaches implied places to listings". Add `expect(SYSTEM_PROMPT).not.toContain('US Team Shift Overlap')` (P8 stays post-only).
- [ ] **Step 2: Run them and check that they fail:** `npx nx test xjobs -- prompt.spec`. Expected: FAIL on `placeHint`, "Hashtags are ignored" and the hours rule.
- [ ] **Step 3: Edit the prompt** as listed above.
- [ ] **Step 4: Run the tests:** `npx nx test xjobs`. Expected: PASS. Prompt-hash snapshots, if any, are updated on purpose (the post key changes: that is what turns sending off until the new key is set).
- [ ] **Step 5: Commit:** `git commit -m "fix(processor): hashtags set nothing for location; a country's hours take its span"`

### Task 4: Ingest keeps no leading mark on an email (P1, P10)

**Files:**

- Modify: `apps/xjobs/src/modules/ingest/normalize/posts/clean.ts:15-16` (`EMAIL_RE`)
- Modify: `apps/xjobs/src/modules/ingest/normalize/record.ts` (`NORMALIZER_VERSION` 11 → 12, with a "Version 12" line in the header comment: "drops a leading mark from a post's emails ("Mail:-addr"); run `db:renormalize`.")
- Test: `apps/xjobs/src/modules/ingest/normalize/posts/clean.spec.ts` (`describe('sortLinks')`), plus any spec that pins `NORMALIZER_VERSION`

- [ ] **Step 1: Write the failing test:**

```ts
it('drops a leading mark from an email, keeps the address whole', () => {
  const emails = (t: string) => sortLinks(t, []).emails;
  expect(emails('Mail:-nagurbi@timecodeglobal.com')).toEqual(['nagurbi@timecodeglobal.com']);
  expect(emails('Email:- jobs@acme.com')).toEqual(['jobs@acme.com']);
  expect(emails('(.hr@acme.io)')).toEqual(['hr@acme.io']);
  expect(emails('e-mail: first.last@acme.com')).toEqual(['first.last@acme.com']);
  expect(emails('_jobs@acme.com')).toEqual(['_jobs@acme.com']);
  expect(emails('a+b-c@acme.co.uk')).toEqual(['a+b-c@acme.co.uk']);
});
```

- [ ] **Step 2: Run it and check that it fails:** `npx nx test xjobs -- clean.spec`. Expected: FAIL, because the first case gives `-nagurbi@…` and the third `.hr@…`.
- [ ] **Step 3: Implement.** The local part must start with a letter, a digit or `_`: `/[A-Za-z0-9_][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g`. Bump `NORMALIZER_VERSION`.
- [ ] **Step 4: Run the tests:** `npx nx test xjobs`. Expected: PASS (update a pinned `NORMALIZER_VERSION` expectation if a spec has one).
- [ ] **Step 5: Commit:** `git commit -m "fix(ingest): a post email keeps no leading mark (Mail:-addr)"`

### Task 5: Apply the owner's rulings to golden cases 150–165

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/cases.json` (by hand, or with a throwaway `jq`/node script that is not committed)
- Test: `apps/xjobs/src/modules/processor/golden/posts/golden-posts.spec.ts`

Changes, by 0-based index (the spec's case numbers):

- **All of 150–165:** `verdict.reviewed: true, verdict.reviewedBy: "owner"`. Every role: `reviewed: true, reviewedBy: "owner"`, and delete the `placeHint` key. The note becomes `"location inference (owner ruling 12-09): <ruling>. (post job <id>)"`, keeping the post job id and dropping "drafted, unreviewed", the hint wording and the doubts the rulings settle.
- **151:** the role's `facts.openings` becomes `[{ arrangements: ["remote"], places: [], placeStrictness: "unstated" }]`; `contactEmail` stays `nagurbi@timecodeglobal.com`; in `sources[0].links.emails`, `"-nagurbi@timecodeglobal.com"` becomes `"nagurbi@timecodeglobal.com"` (what the Task 4 parser now gives). Note: notice-period wording sets no place (D1).
- **153:** role "Senior AI & MLOps Engineer (Agentic Workflows)": `facts.roleKind: "ai_engineer"`. The location (PK, implied) stays.
- **155:** delete `employer` from all three roles (a judgment call, P6). Labels otherwise accepted. Note: hiring is a toss-up the prompt records as hiring, unsure (P11).
- **156, 157, 159:** accepted; the hint labels go. Notes: "hashtags set nothing: the opening stays unstated, no requirement".
- **158:** `verdict: { value: "junk", reason: "funnel", reviewed: true, reviewedBy: "owner" }`, `roles: []`. Note: a training and placement institute holding the application link behind "comment INTERESTED or DM us".
- **162, 164:** the hint labels go. **164:** add `timezones: [{ fromUtc: -8, toUtc: -5 }]` to both openings ("US Team Shift Overlap", P8).
- **150, 152, 154, 160, 161, 163, 165:** accepted as labelled (165's note: a stated place wins over the ₹ LPA clue).

- [ ] **Step 1: Write the failing tests** in `golden-posts.spec.ts`:

```ts
it('has every label reviewed', () => {
  cases.forEach((c, i) => {
    expect(c.verdict.reviewed, `case ${i}`).toBe(true);
    for (const r of c.roles) expect(r.reviewed, `case ${i}`).toBe(true);
  });
});

it('labels no place hint', () => {
  for (const c of cases) for (const r of c.roles) expect(r).not.toHaveProperty('placeHint');
});

it('stores no case email that starts with a mark', () => {
  for (const c of cases) for (const s of c.sources) for (const e of s.links.emails) expect(e).toMatch(/^[a-z0-9_]/i);
});

it('holds the owner rulings of 12-09 on cases 150-165', () => {
  for (let i = 150; i <= 165; i++) {
    expect(cases[i].verdict.reviewedBy).toBe('owner');
    for (const r of cases[i].roles) expect(r.reviewedBy).toBe('owner');
    expect(cases[i].note).not.toContain('unreviewed');
  }
  expect(cases[151].roles[0].facts.openings).toEqual([{ arrangements: ['remote'], places: [], placeStrictness: 'unstated' }]);
  expect(cases[151].roles[0].contactEmail).toBe('nagurbi@timecodeglobal.com');
  expect(cases[153].roles.find((r) => r.title.startsWith('Senior AI & MLOps'))?.facts.roleKind).toBe('ai_engineer');
  for (const r of cases[155].roles) expect(r).not.toHaveProperty('employer');
  expect(cases[158].verdict).toMatchObject({ value: 'junk', reason: 'funnel' });
  expect(cases[158].roles).toEqual([]);
  for (const o of cases[164].roles[0].facts.openings ?? []) expect(o.timezones).toEqual([{ fromUtc: -8, toUtc: -5 }]);
});
```

- [ ] **Step 2: Run them and check that they fail:** `npx nx test xjobs -- golden-posts`. Expected: FAIL (cases 150–165 unreviewed, hint labels, case 151's source email).
- [ ] **Step 3: Edit `cases.json`** as listed above, then format it with Prettier.
- [ ] **Step 4: Run the tests:** `npx nx test xjobs`. Expected: PASS. The 150-sample tests still pass: case 158 is past the sample.
- [ ] **Step 5: Commit:** `git commit -m "test(processor): owner rulings on golden posts 150-165, all reviewed"`

### Task 6: Docs

**Files:**

- Modify: `apps/xjobs/src/modules/processor/README.md` (line ~31, "Implied places": replace the `placeHint` sentence with "Hashtags set nothing for location (they still count for the verdict). A line asking for a country's hours takes its span (US: -8..-5)."; line ~219: the reported scores are `openingStrictness`, `openingTimezones` and `workAuthorization`; add "An absent label is not scored: a fact key, an opening's `timezones`, `workAuthorization`, a role's `employer` (never scored; absent marks a judgment call).")
- Modify: `docs/superpowers/specs/2026-12-09-post-location-inference-design.md` (a dated correction under "Decided in this brainstorm", the way #234 added one: "Correction (owner, 2026-12-09, revision D3): decision 2 is reversed; hashtags set nothing and `placeHint` is removed. See the revision spec.")
- Modify: `docs/roadmap/phase-3-find-quality/21-post-location-inference.md` (decision 2 reads as reversed and links the revision spec; under "What is left", the case review is done, and `placeHint` comes out of the rollout checks and the conflicting-clues line; add the rollout steps of Task 7, step 4)
- Modify: `docs/superpowers/specs/2026-12-09-post-location-inference-revision.md` (status: "building, PR #<n>", set in Task 7)

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** `grep -rn "placeHint" apps libs docs/roadmap --include=*.ts --include=*.tsx --include=*.md --include=*.json`. Expected: only the legacy line in `post-extraction.ts` and its spec test, and the dated history in the roadmap file. No hit in `apps/web` or `libs`.
- [ ] **Step 3: Commit:** `git commit -m "docs: post location inference revision (placeHint dropped, rulings applied)"`

### Task 7: Verify, eval (owner's yes), PR

- [ ] **Step 1:** `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: all green.
- [ ] **Step 2: Ask the owner** to approve the full post eval: `pnpm --filter @xjobs/xjobs processor:eval -- --posts` (about $3). Run it only on a yes. Expected: every bar passes on all 166 cases with no `blockedBy` (`wrongSends 0`, `contactEmailExact 1`, `hiringKept ≥ 0.95`; case 155 may miss `hiringKept` as unsure hiring, P11), and the run prints `EMAIL_SENDING_KEY=<value>`. Record the key. If a case misses for a prompt reason, fix it in Task 3's prompt (or record it in the revision spec when it is a new decision), then ask again before any re-run, including `--case <n>` runs.
- [ ] **Step 3:** Push `git push -u origin feat/post-location-revision` and open the PR with `gh pr create --base main`. In the body: the summary, the eval's bar lines and the printed key, and the rollout below. Put the PR number in the revision spec's status line and the roadmap file, then commit and push again.
- [ ] **Step 4: Rollout on dev, written in the PR body** (after merge and deploy; remote commands need `XJOBS_ALLOW_REMOTE_DB=1`):
  1. The owner sets the printed `EMAIL_SENDING_KEY` on the hosted engine. Sending stays off on dev until then.
  2. `pnpm --filter @xjobs/xjobs db:renormalize`, then `db:recheck-skips -- --dry-run` and `db:recheck-skips` (P10, as after every renormalize).
  3. Reprocess the posts first seen in the last 7 days whose roles hold a location outcome other than `pass` (`db:reprocess -- --job <id>` per post id, from the same SQL as the #232 rollout), so hashtag-implied places and the old hints go.
  4. Check by SQL on `10xjobs-dev`: no new role's implied `quote` is hashtag words; every new post document lacks `placeHint`; posts with a "US … hours/overlap" line carry -8..-5.
- [ ] **Step 5:** Stop. Nothing under `golden/posts/last-report.*` is tracked, so the eval leaves nothing to commit. The owner reviews and merges.
