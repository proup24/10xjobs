# Post Location Inference Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Post roles with an implied place (strong clue), a time-zone line or a stated US work status stop hanging as "location unknown": the extractor records an `implied` place or a requirement, the matcher rejects or passes on it with a reason that names the clue, and hashtag hints are stored without deciding anything.

**Architecture:** Prompt-led (owner chose prompt only, no code guard). The post extraction schema gains a `placeStrictness` value `implied` (posts only; the listing model output cannot emit it) and a role-level `placeHint`. Facts carry `implied` through unchanged; the matcher already treats every strictness other than `limit`/`mention` like `label`, so the only matcher change is the reason text. The golden post set gains scores and cases for the new rules.

**Tech Stack:** TypeScript (nodenext, strict), Zod 4, NestJS, Vitest, `claude -p` structured output.

**Spec:** `docs/superpowers/specs/2026-12-09-post-location-inference-design.md` (read it first; decisions 1–6 are the owner's).

## Global Constraints

- One PR from branch `feat/post-location-inference` (worktree `.worktrees/post-location-inference`, which already holds the spec and plan commits). Never a stacked PR. Never switch branches in the main checkout.
- Do **not** bump `EXTRACTION_SCHEMA_VERSION` (4) or `POST_SCHEMA_VERSION` (1): `matchable()` matches only current-schema extractions. Changes stay additive; a stored post document without `placeHint` reads as `placeHint: null`.
- Bump `FACTS_VERSION` 9 → 10 and `MATCHER_VERSION` 15 → 16.
- `implied` is never emitted for a listing: the listing model output's `placeStrictness` enum is `limit | label | mention | unstated`, exactly as today (so the listing JSON schema and its hash do not change because of `implied`).
- `placeHint` is read by nothing in the matcher, facts, lists, emails, webhooks or `deriveFromNoSponsorship`.
- Hashtags never set an opening place, a requirement or `sponsorship`. Mailbox domains, phone numbers, the author/agency country and "Company: X (Country)" lines set nothing, not even a hint.
- `processor:eval -- --posts` costs about $3 and `--case` runs cost too: **ask the owner before every run.**
- Golden labels added by Claude are `reviewed: false` until the owner reviews them.
- Prettier runs on save; CI runs `npx nx affected -t lint test build typecheck`.

## Review Focus

1. A stated place next to a clue ("Location: Remote, India" plus "₹ LPA"): must stay `label`, never `implied` (prompt rule; golden case in Task 4).
2. Clues pointing at two countries (₹ LPA and "401k"): no place, both in `placeHint` (prompt rule; golden case in Task 4).
3. A US staffing tag block with a C2C/W2 hashtag but no statement: no requirement, `sponsorship` unchanged, `placeHint` US (Task 4 case).
4. An old stored post document with no `placeHint` key: parses, and `placeHint` is `null` (Task 1 test).
5. A no-sponsorship post with an `implied` place derives `work-permit` for that country like a `label` (Task 2 test).

---

### Task 1: Schema: `implied` strictness (posts only) and `placeHint`

**Files:**

- Modify: `apps/xjobs/src/modules/processor/schema/shared.ts` (`PLACE_STRICTNESS`)
- Modify: `apps/xjobs/src/modules/processor/schema/model-output.ts` (`buildModelOutput`)
- Modify: `apps/xjobs/src/modules/processor/schema/post-extraction.ts` (`postModelOutputSchema`, `postDocumentSchema`)
- Modify: `apps/xjobs/src/modules/processor/services/post-assembler.service.ts` (copy `placeHint` onto the stored role; it is not part of `listing`)
- Test: `apps/xjobs/src/modules/processor/schema/post-extraction.spec.ts`, a new `apps/xjobs/src/modules/processor/schema/model-output.spec.ts`, the post assembler's spec

**Interfaces:**

- Produces: `PLACE_STRICTNESS = ['limit', 'label', 'mention', 'implied', 'unstated'] as const` (so `PlaceStrictness` and `FactOpening['placeStrictness']` include `'implied'`); `LISTING_PLACE_STRICTNESS = ['limit', 'label', 'mention', 'unstated'] as const`.
- Produces: `buildModelOutput(options: ListOptions, opts?: { impliedPlaces?: boolean })`, default `false`; `buildModelPlace(options: ListOptions)` exported (the place union already inside `buildModelOutput`).
- Produces: `placeHintSchema = z.strictObject({ places: z.array(storedHintPlace).min(1), quote: z.string() })` where a hint place is `{ kind: 'worldwide' } | { kind: 'region', code } | { kind: 'country', code } | { kind: 'city', name, countryCode: string | null }` (no `cityId`); `type PlaceHint = z.infer<typeof placeHintSchema>`.
- Produces: post role field `placeHint: PlaceHint | null`; in `postDocumentSchema` it is `placeHintSchema.nullable().default(null)`; in `postModelOutputSchema` it is required and nullable, places built with `buildModelPlace(options)`.

- [ ] **Step 1: Write the failing tests**

`model-output.spec.ts`:

```ts
it('a listing opening cannot be implied', () => {
  const s = buildModelOutput(OPTIONS);
  expect(s.shape.openings.element.shape.placeStrictness.options).toEqual(['limit', 'label', 'mention', 'unstated']);
});
it('a post opening can be implied', () => {
  const s = buildModelOutput(OPTIONS, { impliedPlaces: true });
  expect(s.shape.openings.element.shape.placeStrictness.options).toContain('implied');
});
```

(`OPTIONS`: reuse the list options fixture the existing processor specs use.)

`post-extraction.spec.ts`:

```ts
it('reads a stored role without placeHint as null', () => {
  const doc = validPost();
  delete (doc.roles[0] as Record<string, unknown>).placeHint;
  expect(postDocumentSchema.parse(doc).roles[0].placeHint).toBeNull();
});
it('keeps a hashtag hint', () => {
  const doc = validPost((d) => {
    d.roles[0].placeHint = { places: [{ kind: 'country', code: 'IN' }], quote: '#IndiaHiring' };
  });
  expect(postDocumentSchema.parse(doc).roles[0].placeHint?.places).toEqual([{ kind: 'country', code: 'IN' }]);
});
it('accepts an implied opening with places, refuses one without', () => {
  /* placeStrictness 'implied' + [country IN] parses; 'implied' + [] fails "placeStrictness is unstated exactly when places is empty" */
});
it('the post model output requires placeHint and allows implied', () => {
  /* postModelOutputSchema(OPTIONS) parses a role with placeHint null and an implied opening; fails without the placeHint key */
});
```

Post assembler spec: a model role with `placeHint: { places: [country IN], quote: '#IndiaHiring' }` gives a stored role with the same `placeHint`; `null` stays `null`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs -- src/modules/processor/schema src/modules/processor/services/post-assembler`
Expected: FAIL (no `impliedPlaces` option, no `placeHint`).

- [ ] **Step 3: Implement**

`buildModelOutput` picks `opts.impliedPlaces ? PLACE_STRICTNESS : LISTING_PLACE_STRICTNESS`. `postModelOutputSchema` calls `buildModelOutput(options, { impliedPlaces: true }).extend({ ...roleFields, placeHint })`. The `unstated`-iff-empty refinement in `extraction-v3.ts`/`extraction.ts` needs no change (check it does not list the other values). The assembler strips `placeHint` out with `employer`/`authorRelation`/`howToApply` before `this.facts.assemble(listing, …)` and puts it on the stored role.

- [ ] **Step 4: Run them and see them pass**, plus `npx nx typecheck xjobs` (exhaustive switches over `PlaceStrictness` anywhere will surface here: treat `implied` like `label`).

- [ ] **Step 5: Commit** `feat(processor): implied place strictness for posts and a role placeHint`

---

### Task 2: Facts and matcher: carry `implied`, name it in the reason

**Files:**

- Modify: `apps/xjobs/src/modules/facts/config/facts.config.ts` (`FACTS_VERSION = 10`)
- Modify: `apps/xjobs/src/modules/matcher/config/matcher.config.ts` (`MATCHER_VERSION = 16`)
- Modify: `apps/xjobs/src/modules/matcher/rules/location.ts` (`textOf` in `checkLocation`)
- Test: `apps/xjobs/src/modules/matcher/rules/location.spec.ts`, `apps/xjobs/src/modules/matcher/rules/residence.spec.ts`, `apps/xjobs/src/modules/facts/rules/no-sponsorship.spec.ts`

**Interfaces:**

- Consumes: `FactOpening['placeStrictness']` includes `'implied'` (Task 1).
- Produces: the location reason text for an implied opening: `<arrangement> in <places> (implied by "<quote>")`.

`combine.ts`'s `descriptionOpening` already copies `placeStrictness`; `checkArrangement` treats anything but `mention` like `label`; `residenceApplies` binds only `limit` (and old-facts `label`), so `implied` never triggers the residence rule; `deriveFromNoSponsorship` excludes only `mention`. Tests pin each of these; no logic change is expected beyond `textOf`.

- [ ] **Step 1: Write the failing tests**

`location.spec.ts` (add `IN` to the spec's `idx.countries`; profile variant with `remote: [{ kind: 'country', code: 'MA' }]`):

```ts
const implied = (code: string, quote: string) => opening({ places: [{ kind: 'country', code }], placeStrictness: 'implied', quote });
it('an implied place outside the wanted places is a sure failure that names the clue', () => {
  const r = checkLocation([implied('IN', '₹12-18 LPA')], maOnly, idx, true);
  expect(r.outcome).toBe('fail');
  expect(r.unsure).toBe(false);
  expect(r.reason).toContain('implied by "₹12-18 LPA"');
});
it('an implied place inside the wanted places passes', () => {
  expect(checkLocation([implied('MA', 'MAD 20k')], maOnly, idx, true).outcome).toBe('pass');
});
```

`residence.spec.ts`: `residenceApplies` (or the exported equivalent) is false for an `implied` opening with `limitsBindPerson` true and false.
`no-sponsorship.spec.ts`: `deriveFromNoSponsorship({ requirements: [], sponsorship: 'no' }, [implied IN opening], null)` gives `[{ kind: 'work-permit', place: 'IN', derived: 'no-sponsorship' }]`.

- [ ] **Step 2: Run and see the reason test fail** (`npx nx test xjobs -- src/modules/matcher src/modules/facts`); the others may already pass, which confirms the spec's "behaves as label".

- [ ] **Step 3: Implement** the `textOf` suffix for openings with `placeStrictness === 'implied'`, and bump both versions.

- [ ] **Step 4: Run the matcher and facts specs; all pass.**

- [ ] **Step 5: Commit** `feat(matcher): implied post places decide location with the clue in the reason`

---

### Task 3: Prompts

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/post-system.prompt.ts` (`POST_PROMPT_HEAD`)
- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` (section "Work authorization")
- Test: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts`

**Interfaces:**

- Consumes: the field names `placeStrictness: "implied"` and `placeHint.{places, quote}` from Task 1.

Content is fixed by the spec's "Prompt" section; wording is yours. The post head:

- keeps "Nothing is guessed, inferred from a name or a domain, or composed", adding "except where the post's role is, as the next section says";
- gains a section "Where a post's role is, when it does not say" with: the five strong clues and what each sets (interview/work city in person → that city; local currency or PKR/₹/INR/LPA/LPM/CTC → that country; notice period / immediate joiners → IN; Outside or Inside IR35 → GB; 401k → US), as `implied`, quote = the clue's words, `sure`; a time-zone line ("UAE timings (GST)") → `timezones` only; the same-line borrow ("Remote / Bengaluru (Hybrid)" → remote opening `[country IN]` `implied`); a stated place always wins; clues naming two countries set no place and both go in `placeHint`; never from email/website domains, phone numbers, the author's or agency's country or headline, a "Company: X (Country)" line; hashtags naming a place (#IndiaHiring, #PuneJobs, #egyptjobs) and US staffing tags (#c2c #w2 #usc #greencard #h1b, as US) go only in `placeHint`, never in places, requirements or `sponsorship`; `placeHint` is `null` when there is no such hashtag.
- `roles` section: each role also has `placeHint`.

The listing "Work authorization" section gains: a stated list of accepted US statuses ("Work Authorization: OPT", "Visa: USC/GC/H1B", "GC/EAD", "H1B transfer") → `{ "kind": "work-permit", "place": "US" }`; "Non-H1B only" / "No H1B" → the same requirement and `sponsorship: "no"`; a stated status is `sure`; hashtags are not statements.

- [ ] **Step 1: Write the failing tests** in `prompt.spec.ts`:

```ts
it('teaches implied post places from strong clues only', () => {
  const head = POST_PROMPT_HEAD;
  for (const s of ['"implied"', 'Interview Location', 'LPA', 'notice period', 'IR35', '401k', 'UAE timings', 'placeHint', '#IndiaHiring', 'Remote / Bengaluru (Hybrid)']) expect(head).toContain(s);
});
it('never teaches implied places to listings', () => {
  expect(SYSTEM_PROMPT).not.toContain('implied');
});
it('maps stated US statuses to a US work permit', () => {
  for (const s of ['Work Authorization: OPT', 'USC/GC/H1B', 'Non-H1B']) expect(SYSTEM_PROMPT).toContain(s);
});
```

(If an existing test pins the post head's "Nothing is guessed" sentence, update it.)

- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/processor/prompts`; expect FAIL.
- [ ] **Step 3: Write the prompt text.**
- [ ] **Step 4: Run the prompts spec and the whole processor suite** (`npx nx test xjobs -- src/modules/processor`); hash-stability tests that pin a literal hash get the new value.
- [ ] **Step 5: Commit** `feat(processor): post prompt infers places from strong clues; US status lines`

---

### Task 4: Golden post set: scores and cases

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/golden.ts` (`GoldenFacts`)
- Modify: `apps/xjobs/src/modules/processor/golden/score.ts` (`FACT_NAMES`, `scoreCase`)
- Modify: `apps/xjobs/src/modules/processor/golden/posts/golden-posts.ts` (`PostGoldenRole`), `posts/score-posts.ts` (`PostScore`, report)
- Modify: `apps/xjobs/src/scripts/processor-post-golden-import.ts` (add mode)
- Modify: `apps/xjobs/src/modules/processor/golden/posts/cases.json` (new cases appended at the end, so existing case numbers stay)
- Test: `golden/score.spec.ts`, `golden/posts/score-posts.spec.ts`

**Interfaces:**

- Produces: `GoldenFacts.openings[]` gains optional `timezones?: { fromUtc: number; toUtc: number }[]`; `GoldenFacts` gains optional `workAuthorization?: { kind: string; place: string }[]`.
- Produces: `FACT_NAMES` gains `'openingStrictness'` (multiset of the openings' `placeStrictness`, compared sorted, scored when `expected.openings` is set), `'openingTimezones'` (set of `fromUtc..toUtc`, scored when any expected opening has `timezones`), `'workAuthorization'` (set of `kind:place` of non-derived requirements, scored when `expected.workAuthorization` is set; confidence from `doc.workAuthorization.confidence`). No new `BARS` entries.
- Produces: `PostGoldenRole.placeHint?: GoldenPlace[] | null`; `PostScore.placeHints: { roleKey: string; want: string[]; got: string[]; correct: boolean }[]` for paired reviewed roles that label `placeHint`; the post report prints the share correct.
- Produces: `pnpm --filter @xjobs/xjobs processor:post-golden-import -- --add <postJobId> [--add <postJobId> ...]`: looks up each post job's raw item on the database (`DATABASE_URL`, remote needs `XJOBS_ALLOW_REMOTE_DB=1`), builds `sources` with the same detail builder as the first import, and appends `{ rawItemId, sources, verdict: { value: 'hiring', reason: 'hiring', reviewed: false }, roles: [], note }` unless the raw item is already in the file. Never rewrites existing cases.

- [ ] **Step 1: Write failing scoring tests**: `scoreCase` with an `implied` IN opening against `expected.openings: [{ …, placeStrictness: 'implied' }]` scores `openingStrictness` 1, against `'label'` 0; `workAuthorization` `[work-permit:US]` vs a doc with that requirement → 1, with `[]` → 0, a `derived` requirement is ignored; `openingTimezones` 4..4 vs a doc with `{ fromUtc: 4, toUtc: 4 }` → 1. `score-posts`: a role labelled `placeHint: [country IN]` against an extracted role with `placeHint: null` → `correct: false`.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/processor/golden`; expect FAIL.
- [ ] **Step 3: Implement the scores and the `--add` mode.**
- [ ] **Step 4: Run the golden specs; pass.**
- [ ] **Step 5: Add the cases** with `--add` against `10xjobs-dev`. Post job ids from the owner's labelled sample (2026-12-09):

| Rule                                   | Post job id                                                                                    | Expected (drafted, `reviewed: false`)                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| ₹ LPM + sibling cities                 | `01a235fb-f101-71be-8d29-69516e358853`                                                         | openings IN `implied` (or the stated cities as `label`)       |
| notice period / immediate joiners      | `01a21295-9a89-77f5-97a0-0457793867b1`                                                         | IN `implied`                                                  |
| interview in person, Pune              | `01a23fa5-dbd3-749f-8828-99b4afdf34f1`                                                         | city Pune IN `implied`                                        |
| PKR pay                                | `01a21295-0892-705c-ad45-5246a2cae1e2`                                                         | PK `implied`                                                  |
| Outside IR35                           | `01a240ed-84bf-75c9-992e-a17a2aadcfa8`                                                         | GB `implied`                                                  |
| UAE timings (GST)                      | `01a25475-2687-75b5-a078-225dd930c9ec`                                                         | no place, timezone 4..4                                       |
| #StartupIndia                          | `01a2570a-2bf6-77fd-8dbd-1c3a71073f9b`                                                         | `unstated`, placeHint IN                                      |
| #egyptjobs + 010 WhatsApp              | `01a20ef2-843a-76e8-98a6-10119fa7b6a5`                                                         | `unstated`, placeHint EG                                      |
| #PuneJobs                              | `01a23fa5-c262-7318-9f1d-bce5345fbe33`                                                         | `unstated`, placeHint city Pune IN                            |
| US tag block only                      | `01a1ff90-cd8a-777b-a477-c3da6ee7382a`                                                         | `unstated`, no requirement, placeHint US                      |
| +91 WhatsApp, "UAE regulatory"         | `01a23936-621b-7298-bd4a-90b12f711eec`                                                         | `unstated`, no hint                                           |
| "Offshore / Remote", 10-digit WhatsApp | `01a235c4-fcde-724f-8698-68b7dad64895`                                                         | `unstated`, no hint                                           |
| Work Authorization: OPT                | the post of role `01a23224-fc0e-7665-945b-bf2e64f19211` (`parentJobId`)                        | requirement work-permit US, `sure`; placeHint as its tags say |
| 401k                                   | sample row 58 (Jobot, "401k with 4% match"): find its post id on dev by text                   | US `implied`                                                  |
| same-line borrow                       | find on dev a post whose text has "Remote / Bengaluru" (or another "Remote / <city> (Hybrid)") | remote IN `implied` + hybrid city `label`                     |

Draft each case's roles with the facts above plus the role fields the existing cases carry (`title`, `employer`, `applyKinds`, `contactEmail`, `facts.roleKind`, `isSoftwareEngineeringRole`), `reviewed: false`, and a `note` naming the rule. If a post id is gone from dev (retention), drop that row and say so in the PR.

- [ ] **Step 6: Commit** `test(processor): golden post scores and cases for implied places, hints and US statuses`
- [ ] **Step 7: Ask the owner to review the new cases** (list them by case number with the drafted expectation) before Task 5. Apply their rulings to `cases.json` and commit `test(processor): owner rules the location inference cases`.

---

### Task 5: Eval, docs, PR

**Files:**

- Modify: `apps/xjobs/src/modules/processor/README.md` (post extraction: `implied`, `placeHint`, the US status lines)
- Modify: `docs/roadmap/phase-3-find-quality/21-post-location-inference.md` (status: building, PR link; brief decisions) and the phase README row if it lists status

- [ ] **Step 1: Ask the owner to run (or approve) the full post eval**: `pnpm --filter @xjobs/xjobs processor:eval -- --posts` (about $3). Expected: bars pass (`wrongSends 0`, `contactEmailExact 1`, `hiringKept ≥ 0.95`, reviewed cases only); the report shows the new fact scores. If a new case misses, fix the prompt (Task 3) and ask again before re-running; `--case <n>` runs on just the new cases also need a yes. Record the printed `EMAIL_SENDING_KEY`.
- [ ] **Step 2: Docs**, then `npx nx affected -t lint test build typecheck` green.
- [ ] **Step 3: Commit** `docs: post location inference` and push `git push -u origin feat/post-location-inference`; open the PR with `gh pr create` to `main`.

PR body rollout (dev, after merge and deploy):

1. Owner sets the new `EMAIL_SENDING_KEY` on the hosted engine (sending is off on dev from deploy until then).
2. List the post jobs to reprocess: posts first seen in the last 7 days with a `post_role` child whose current match for any profile has a location check outcome other than `pass` and is not rejected (the `location_unconfirmed` set; derive the SQL from `email_send_fit`). Run `pnpm --filter @xjobs/xjobs db:reprocess -- --job <id> [--job <id> ...]` with `XJOBS_ALLOW_REMOTE_DB=1`.
3. Checks (spec "Rollout on dev" 1–5): share of those roles now placed/time-zoned and rejected (expect roughly 10–15%); every reject on an `implied` opening with its quote, for the owner; a new post stating a US status gets `work-permit US`, `sure`, and is rejected (not review) for a profile without US authorization; `placeHint` filled on hashtag posts; every automatic email whose location passed on an `implied` opening, for the owner.
