# One place rule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A place the posting names for the role limits the remote hire too, unless the posting gives remote its own terms; a preferred city limits to its country; a preferred time zone sets nothing; and every location rule lives once, in the shared prompt, for listings and posts alike.

**Architecture:** One PR. Prompt text only on the engine side (`system.prompt.ts`, `post-system.prompt.ts`); no schema, facts or matcher change. The eval gains a location check over the cases marked for it (scope kind, scope countries, time zones, and `sure` where asked), which gates `pass` for both listing and post evals. Golden sets gain the owner-labelled cases and five listing/post parity pairs. After merge: a dry-counted re-read of the affected recent jobs, then the owner sets the new `EMAIL_SENDING_KEY`.

**Tech Stack:** NestJS engine (TypeScript strict, Vitest), `claude -p` (pinned 2.1.314) for the paid evals, Supabase Postgres (dev) for case texts and the re-read query.

**Spec:** `docs/superpowers/specs/2026-12-19-remote-place-rule-design.md`

## Global Constraints

- `EXTRACTION_SCHEMA_VERSION` stays 5. No `FACTS_VERSION` or `MATCHER_VERSION` bump. No change under `modules/facts`, `modules/matcher`, the schema or send fit.
- The prompt hash changes, so sending turns off at deploy until the owner sets the key the passing post eval prints. Sending stays off until the re-read has drained.
- Every location rule (places, remote scope, clues, time zones, hashtags, never-a-place) is worded for "a posting" and lives once in `SYSTEM_PROMPT`. `POST_PROMPT_HEAD` keeps no location rule; it keeps only the input note that hashtags arrive with their '#' removed and that hashtags still count for the verdict.
- `SYSTEM_PROMPT` never says "listing" (existing test).
- Preferences: below country level (city, metro, "local to" an office) → `"stated"`; country or region → `"hinted"`. Interview-city clue stays `"hinted"`. "Hybrid, London preferred" (no remote) stays `{ ["hybrid"], [], scope unstated }`. A preferred place plus welcoming words → `"anywhere"`.
- A time zone that is only preferred sets no time zone and no place; a required one fills `timezones` and sets no place.
- New golden labels follow the prompt's arrangement order (onsite before hybrid before remote): Kochi is `onsite`. Every label of a new case is reviewed (`reviewed: true`, posts `reviewedBy: "owner"`).
- Listing golden text: no email addresses, no "Morocco" (`golden.spec.ts` "has no private or third-party data").
- Paid evals: the owner says yes before each run (listing ≈ $3.25, posts ≈ $3).
- Re-read: only posts first seen in the last 7 days (the processor's post scope); older ones keep their reading (owner, accepted).
- Run `db:*` and `processor:*` scripts from the main checkout folder (the env loader stops at the worktree root), against dev with `XJOBS_ALLOW_REMOTE_DB=1` where the script asks for it.

## Review Focus

1. **Claude writes a city with `countryCode: null`** (an unknown city): the location check must count that as a miss, not as a match for any country. Test in Task 1.
2. **Openings in another order than labelled, or a scope naming a city and its own country** ([city Prague, CZ; country CZ]): compared as a multiset of per-opening keys with countries de-duplicated, so order and the duplicate don't fail a right reading. Test in Task 1.
3. **A multi-role post where one role names a city and another is remote with no place:** the city must not become the other role's scope. Prompt test in Task 3 (the shared rule says a place given for a different role belongs to that role only).
4. **An interview city next to "Remote"** ("Interview Location: Pune (In-person)"): it stays a `"hinted"` clue; the new preferred-city rule must not turn it into a limit. Prompt test in Task 2, golden post case in Task 5.
5. **A required shift line that names a zone** ("Shift: 2:00 PM – 11:00 PM IST"): fills `timezones` 5.5..5.5 and sets no place. Prompt test in Task 2, golden post case in Task 5.

---

Branch `feat/remote-place-rule` from `origin/main` in a new worktree; cherry-pick the spec and plan commits from `docs/remote-place-rule-spec` first.

### Task 1: Eval location check

**Files:**

- Create: `apps/xjobs/src/modules/processor/golden/location-check.ts`
- Test: `apps/xjobs/src/modules/processor/golden/location-check.spec.ts`
- Modify: `apps/xjobs/src/modules/processor/golden/golden.ts` (`GoldenCase`), `golden/posts/golden-posts.ts` (`PostGoldenRole`)
- Modify: `apps/xjobs/src/modules/processor/golden/score.ts` (`FactScores`, `scoreCase`, `EvalReport`, `summarize`)
- Modify: `apps/xjobs/src/modules/processor/golden/posts/score-posts.ts` (`roleCase`, `summarizePosts`)
- Modify: `apps/xjobs/src/scripts/processor-eval.ts` (`print`, `printPosts`)
- Test: `golden/score.spec.ts`, `golden/posts/score-posts.spec.ts`

**Interfaces:**

- Produces:
  - `type LocationCheckLabel = { requireSure: boolean }`; `GoldenCase.locationCheck?: LocationCheckLabel`; `PostGoldenRole.locationCheck?: LocationCheckLabel` (`roleCase` copies it onto the case).
  - `scopeCountryKey(scope: GoldenScope | Opening['scope']): string`: `kind`, then the sorted unique place keys with a city as `country:<countryCode>` (`country:null` when null), a country as `country:<code>`, a region as `region:<code>`; joined with `|`.
  - `interface LocationCheckResult { caseId: string; pass: boolean; want: { scopes: string[]; timezones: string[] }; got: { scopes: string[]; timezones: string[] }; notSure: boolean }`
  - `checkLocation(doc: ExtractionDocument, c: GoldenCase): LocationCheckResult | null` (null without `c.locationCheck`). Scopes compare as sorted multisets; time zones as sets of `fromUtc..toUtc`, an unlabelled `timezones` counting as `[]`; `notSure` when `requireSure` and some opening is not `sure`; `pass` = scopes equal, time zones equal, not `notSure`.
  - `FactScores.location: LocationCheckResult | null`; `EvalReport.locationCheck: { checked: number; failed: LocationCheckResult[]; pass: boolean }` (`pass` = no failure); `EvalReport.pass` also needs `locationCheck.pass`; `PostEvalReport.roleFacts.pass` too, so the post eval prints no `EMAIL_SENDING_KEY` on a miss.

- [ ] **Step 1: Write the failing tests** in `location-check.spec.ts`, with a v5 document builder from `schema` fixtures:

```ts
it('compares scope places by country', () => {
  // want stated [city Kochi, IN]; got stated [city Cochin, IN]
  expect(checkLocation(doc, c)?.pass).toBe(true);
});
it('fails a city with no country code', () => {
  // want stated [city Kochi, IN]; got stated [city Kochi, null]
  expect(checkLocation(doc, c)?.pass).toBe(false);
});
it('ignores opening order and a city next to its own country', () => {
  expect(scopeCountryKey({ kind: 'stated', places: [cityPrague, countryCZ] })).toBe('stated|country:CZ');
  // want [unstated, stated CZ], got [stated CZ, unstated] -> pass
});
it('fails a scope kind miss', () => {}); // want stated [IN], got unstated -> pass false
it('compares time zones, unlabelled as none', () => {
  // want timezones undefined, got [{ fromUtc: 0, toUtc: 2 }] -> pass false (the EU-preferred case)
  // want [{4,4}], got [{4,4}] -> pass true
});
it('fails an unsure reading when the case requires sure', () => {
  expect(checkLocation(unsureDoc, { ...c, locationCheck: { requireSure: true } })).toMatchObject({ pass: false, notSure: true });
});
it('returns null for a case without locationCheck', () => {
  expect(checkLocation(doc, { ...c, locationCheck: undefined })).toBeNull();
});
```

In `score.spec.ts`: `summarize` over one failing location result gives `locationCheck.pass === false` and `pass === false` while the four bars pass. In `score-posts.spec.ts`: a reviewed role with `locationCheck` whose reading misses gives `roleFacts.pass === false`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test xjobs -- src/modules/processor/golden`
Expected: FAIL (`location-check` not found).

- [ ] **Step 3: Implement** `location-check.ts`, the two label fields, the `scoreCase`/`summarize` wiring, `roleCase` copy and `summarizePosts` pass. In `processor-eval.ts` print, after the bars, `locationCheck: PASS|FAIL (<checked> cases)` and one line per failed case: `caseId want.scopes → got.scopes, want.timezones → got.timezones [not sure]`; for posts the same under the role facts.

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test xjobs -- src/modules/processor/golden src/scripts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/processor/golden apps/xjobs/src/scripts/processor-eval.ts
git commit -m "feat(processor): eval location check on marked golden cases"
```

### Task 2: Shared prompt: one place rule, preferences, time zones, never-a-place, hashtags

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` ("### scope", "### Hints", "### timezones", "### Writing openings", `companyLocation` in "Places", the hashtag sentence under "## Work authorization")
- Test: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts`

**Interfaces:**

- Produces: the exact example strings Task 3's drift test looks for in `SYSTEM_PROMPT`: `Remote / Bengaluru (Hybrid)`, `US Team Shift Overlap`, `US -> -8...-5`, `UAE timings (GST)`, `Company: X (Country)`, `phone number`.

- [ ] **Step 1: Write the failing tests** in `prompt.spec.ts`, a new `describe('one place rule')` over `SYSTEM_PROMPT`:

```ts
it('limits remote by the role place, whatever the arrangement', () => {
  expect(SYSTEM_PROMPT).toContain('"Hybrid or remote, Paris" -> `{ ["hybrid", "remote"], [city Paris, FR], scope stated [city Paris, FR] }`');
  expect(SYSTEM_PROMPT).toContain('"Location: Kochi, Kerala / Remote"');
  expect(SYSTEM_PROMPT).not.toContain('a place given with them is the office, and the scope stays');
  expect(SYSTEM_PROMPT).not.toMatch(/Toronto, Ontario \(Hybrid\/Remote\)"[^\n]*scope unstated/);
});
it('lets remote terms of its own set the scope', () => {
  for (const s of ['Remote applicants across India welcome', 'overlap with Dubai hours', 'Portuguese timezone-friendly', 'Hybrid in Toronto or remote within Canada']) expect(SYSTEM_PROMPT).toContain(s);
});
it('tells company offices across countries from offices in one', () => {
  expect(SYSTEM_PROMPT).toContain('our offices in Milan and London');
  expect(SYSTEM_PROMPT).toContain('across our Czech offices');
});
it('reads a preferred city as a limit, a preferred country as a clue', () => {
  expect(SYSTEM_PROMPT).toContain('"New York preferred"');
  expect(SYSTEM_PROMPT).toContain('Remote, preferably US-based');
  expect(SYSTEM_PROMPT).toContain('"Hybrid, London preferred" -> `{ ["hybrid"], [], scope unstated }`');
  expect(SYSTEM_PROMPT).toContain('Interview Location: Pune'); // still a hinted clue
});
it('sets nothing from a preferred time zone and no place from a time zone', () => {
  expect(SYSTEM_PROMPT).toContain('EU timezone overlap is preferred');
  expect(SYSTEM_PROMPT).toContain('U.S.-hours escalation point');
  expect(SYSTEM_PROMPT).toContain('Shift: 2:00 PM – 11:00 PM IST');
});
it('holds the rules moved from the post head', () => {
  for (const s of ['Remote / Bengaluru (Hybrid)', 'US Team Shift Overlap', 'US -> -8...-5', 'UAE timings (GST)', 'Company: X (Country)', 'phone number', '.pk']) expect(SYSTEM_PROMPT).toContain(s);
  expect(SYSTEM_PROMPT).toMatch(/[Hh]ashtags[^\n]*no place[^\n]*no `workAuthorization` requirement[^\n]*no `sponsorship`/);
});
it('keeps a place given for another role on that role', () => {
  expect(SYSTEM_PROMPT).toContain('belongs to that role only');
});
```

Remove the tests this replaces: "keeps the sibling-borrow rule in the post prompt only" and, in "keeps the post-only clues out of the listing prompt", the `US Team Shift Overlap` line.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Edit `SYSTEM_PROMPT`** per the spec's "Listing prompt" and "One rulebook" bullets, in the file's style:
  - Replace "Which field a place for the role goes in depends on the opening's arrangements" and its four bullets with the one rule and its four cases (Remote only; hybrid/onsite only; office and remote together → both, with Paris and Kochi; `["unstated"]` → both). Add after it: a place stated anywhere in the posting for the role limits its remote option, even in another sentence; a place given for a different role of the posting belongs to that role only.
  - The exception bullet list (Toronto/Canada, Ahmedabad/India, Dubai → `scope anywhere`, `[{ 4, 4, "overlap with Dubai hours" }]`, Madeira → anywhere with 0..0).
  - Company offices: several countries (Milan and London; Edinburgh … Bulgaria hubs) → `places` for office options and `companyLocation`, scope unstated; one country (Czech offices in Prague, Hradec Králové, Zlín) → scope stated with those offices.
  - "### Writing openings": the Costa Rica/Toronto example's Toronto opening becomes `scope stated [city Toronto, CA]`; reword "We offer flexible working, including hybrid and remote options" (keep the phrase `hybrid and remote options`, an existing test asserts it) per the company-offices rule; fix any other office + remote example with a place and `scope unstated`.
  - "### Hints": rewrite the preference bullet (below country level → `"stated"`, with "New York preferred", "Atlanta-based candidates are preferred", "Remote (Preference for Hybrid in McLean, VA)"; country/region → `"hinted"`; "Berlin preferred, remote anywhere in Europe" → stated [region EUROPE]; preference + welcoming words → `"anywhere"`; "Preference for local candidates" naming no place sets nothing; time zones are never a preferred place). Keep "A place that is only preferred is never the office: "Hybrid, London preferred" -> `{ ["hybrid"], [], scope unstated }`". Fix the `"stated"` bullet's sentence "A place the posting only prefers is never `"stated"`" to "only a preferred country or region".
  - "### timezones": after "A time zone is never a place", the preferred-time-zone sentence; a country's hours with no zone named (moved text, with `US -> -8...-5` and the `"label": "US Team Shift Overlap"` example), a duty such as "U.S.-hours escalation point" sets neither; a time-zone line ("UAE timings (GST)", "EST hours", "Shift: 2:00 PM – 11:00 PM IST") sets a time zone and no place; "Remote / Bengaluru (Hybrid)" as an office + remote example (one opening or two, the remote one stated [city Bengaluru, IN]).
  - Next to `companyLocation`: never a place: email or website domains (`.in`, `.pk`), phone numbers (+91), the author's or agency's country or headline; a "Company: X (Country)" line goes in `companyLocation`.
  - Merge the hashtag rule: hashtags, with or without '#', set no place, no `workAuthorization` requirement and no `sponsorship` (keep `#usc, #greencard, #h1b`).
  - Update the pinned `promptHash()` value in "pins the listing prompt hash" to the new hash.

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/processor/prompts
git commit -m "feat(processor): one place rule, preferred cities, preferred time zones in the shared prompt"
```

### Task 3: Post head keeps no location rule

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/post-system.prompt.ts`
- Test: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts`

**Interfaces:**

- Consumes: Task 2's strings in `SYSTEM_PROMPT`.

- [ ] **Step 1: Write the failing drift test** and move the head assertions:

```ts
describe('one location rulebook', () => {
  it('keeps no location rule in the post head', () => {
    for (const s of ['scope', 'timezones', 'companyLocation', '"hinted"', '"stated"', 'US Team Shift Overlap', 'Remote / Bengaluru']) expect(POST_PROMPT_HEAD).not.toContain(s);
    expect(POST_PROMPT_HEAD).not.toMatch(/^#+ .*(where|location|place)/im);
    expect(POST_PROMPT_HEAD).toContain("Hashtags reach you with their '#' removed");
    expect(POST_PROMPT_HEAD).toContain('They still count for the verdict rules');
  });
  it('has each moved rule once in the shared prompt', () => {
    for (const s of ['US Team Shift Overlap', 'UAE timings (GST)', 'Company: X (Country)']) expect(SYSTEM_PROMPT.split(s).length - 1).toBeGreaterThanOrEqual(1);
    expect(postSystemPrompt().split('"label": "US Team Shift Overlap"').length - 1).toBe(1);
  });
  it('keeps the post facts-for-all-roles rule', () => {
    expect(POST_PROMPT_HEAD).toContain('Facts the post states for all roles go on every role');
  });
});
```

In `describe('post place inference')`: point "teaches hinted post places" at `postSystemPrompt()` (unchanged list, which now comes from the shared part); change "keeps the no-guessing rule" to expect the head to name `"Hints"` instead of the removed heading; delete "gives a country's hours its span", "names the weak clues that set no place", and the `Hashtags are ignored for location` assertion (Task 2 covers them in `SYSTEM_PROMPT`).

- [ ] **Step 2: Run to verify it fails**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: FAIL on "keeps no location rule in the post head".

- [ ] **Step 3: Edit `POST_PROMPT_HEAD`:** delete "### Where a post's role is, when it does not say"; cut "### Hashtags" to the input note (tag words arrive with '#' removed and count as hashtags) plus "They still count for the verdict rules above."; change the first paragraph's exception to "… or composed, except where the role is, as "Hints" in the job-posting rules below allows."

- [ ] **Step 4: Run to verify it passes**

Run: `npx nx test xjobs -- src/modules/processor/prompts src/modules/processor/services`
Expected: PASS (the email-gate specs read the hash; none pins it).

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/processor/prompts
git commit -m "refactor(processor): post head keeps no location rule"
```

### Task 4: Listing golden cases

**Files:**

- Create: `apps/xjobs/src/modules/processor/golden/cases/<job id>.json` for the 14 new listings of the spec's listing table (all rows but 10807 and the Founding Engineer); `parity-1.json` … `parity-5.json`
- Modify: `cases/1197.json`, `cases/1537.json`, `cases/10807.json`, `cases/01a27f7d-d4a3-75da-9366-9994c4ce9112.json` (adds `locationCheck` only)
- Test: `apps/xjobs/src/modules/processor/golden/golden.spec.ts`

**Interfaces:**

- Consumes: `GoldenCase.locationCheck` (Task 1).
- Produces: parity listing ids `parity-1` (Kochi / Remote), `parity-2` (New York preferred), `parity-3` (Dubai or remote), `parity-4` (EU timezone overlap preferred), `parity-5` (US hours); Task 5 builds the post side from the same texts.

- [ ] **Step 1: Write the failing test** in `golden.spec.ts`:

```ts
it('holds the one place rule labels', () => {
  const scopeOf = (id: string) => cases.find((c) => c.id === id)?.expected.openings?.map((o) => o.scope);
  expect(scopeOf('1197')).toEqual([{ kind: 'stated', places: [{ kind: 'city', name: 'Cologne', countryCode: 'DE' }] }]);
  expect(scopeOf('1537')?.[1]).toEqual({ kind: 'stated', places: [{ kind: 'city', name: 'Toronto', countryCode: 'CA' }] });
  expect(scopeOf('10807')).toEqual([{ kind: 'stated', places: [{ kind: 'city', name: 'New York', countryCode: 'US' }] }]);
  expect(scopeOf('01a1e963-0761-76d9-b008-71711697731b')?.[0].kind).toBe('unstated');
  const checked = cases.filter((c) => c.locationCheck);
  expect(checked.map((c) => c.id)).toEqual(expect.arrayContaining(['01a284bc-e04a-74be-9c7c-79f1cba6e892', '01a27930-4d44-7787-83b1-5feefa53fe90', '10807', 'parity-1', 'parity-5']));
  // 16 table rows (14 new files, plus 10807 and 01a27f7d-… marked) + 5 parity; 20 if the Atlanta row is dropped
  expect(checked.length).toBe(21);
});
```

Change the "Toronto … no stated scope" line in "holds the hand-fixed v5 labels" to `stated`, and "holds all 100 cases" to the new count.

- [ ] **Step 2: Run to verify it fails**

Run: `npx nx test xjobs -- src/modules/processor/golden/golden.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Build the cases.** Take `title` and `descriptionText` from dev `normalized_jobs` by id (read-only, the `supabase-dev` MCP), redact email addresses as `golden/import.ts` does. Each new case: `id` = job id, `input`, `expected.openings` per the spec's listing table (scope places as written in the posting; "Leidos … Scott AFB or Ft. Meade" names those cities with US; "Atlanta-based candidates are preferred": find a dev listing whose `scope.quote` contains it, else drop the row and tell the owner), `expected.companyLocation` only where the table's reading depends on it (Heritage, CreateFuture), `timezones` on every opening of a time-zone case (Dubai `[{4,4}]`, Madeira `[{0,0}]`, EU-preferred `[]`), `locationCheck: { requireSure: false }`, `drafted.arrangement` = the prompt-order arrangement, `reviewed: true`, and `contractType` / `isSoftwareEngineeringRole` drafted `reviewed: false` (the "labels every case" test needs a value). Change 1197, 1537 and 10807 as the test says and add `locationCheck` to 10807. Parity listings: Kochi from the post text of role `01a28299-…`'s parent; New York from 10807's text; Dubai from `01a284bc-…`; EU from `01a27930-…`; US hours from a dev listing whose opening label is a country's hours, else from post case 164's text.

- [ ] **Step 4: Show the owner** a table: case, quote, expected openings, arrangement. Wait for their OK; fix labels they change.

- [ ] **Step 5: Run to verify it passes, then commit**

Run: `npx nx test xjobs -- src/modules/processor/golden`
Expected: PASS.

```bash
git add apps/xjobs/src/modules/processor/golden/cases apps/xjobs/src/modules/processor/golden/golden.spec.ts
git commit -m "test(processor): golden listings for the one place rule"
```

### Task 5: Post golden cases

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/cases.json`
- Test: `apps/xjobs/src/modules/processor/golden/posts/golden-posts.spec.ts`

**Interfaces:**

- Consumes: `PostGoldenRole.locationCheck` (Task 1); Task 4's parity texts.

- [ ] **Step 1: Write the failing test** in `golden-posts.spec.ts`:

```ts
it('holds the one place rule labels', () => {
  const [remote] = cases[164].roles[0].facts.openings!.filter((o) => o.arrangements.includes('remote'));
  expect(remote.scope).toEqual({ kind: 'stated', places: [{ kind: 'city', name: 'Bengaluru', countryCode: 'IN' }] });
  expect(cases[164].note).not.toContain('borrows');
  const checked = cases.flatMap((c) => c.roles.filter((r) => r.locationCheck));
  expect(checked.length).toBe(16); // 11 table rows + 5 parity
  expect(checked.filter((r) => r.locationCheck!.requireSure)).toHaveLength(2); // Kochi, and its parity twin
});
```

Update "holds the owner rulings of 12-09" where it reads case 164 (time zones stay -8..-5 on both openings).

- [ ] **Step 2: Run to verify it fails**

Run: `npx nx test xjobs -- src/modules/processor/golden/posts`
Expected: FAIL.

- [ ] **Step 3: Build the cases.** For each role in the spec's post table, add its parent post with `pnpm --filter @xjobs/xjobs processor:post-golden-import -- --add <postJobId>` (the parent is `normalized_jobs.parentJobId` of the role id; find the "Remote / Hyderabad (Preferred)", "Interview Location: Pune (In-person)" and "Shift: 2:00 PM – 11:00 PM IST" roles on dev by `scope.quote`), then prettier on `cases.json`. Label each added case: verdict `hiring` reviewed by `owner`; **every** role of the post labelled and reviewed (an unreviewed role fails the bars), with `applyKinds`, `contactEmail` from the post, `facts.openings` per the table (time zones on the Pune-shift role `[{5.5,5.5}]`), `facts.arrangement` in prompt order, and `locationCheck` on the table's role (`requireSure: true` on Kochi only). Note per case: `one place rule (owner labels 2026-12-19): <reading>. (post job <id>)`. Rewrite case 164's remote opening and note. Parity posts 1–5: a case whose single source is copied from an existing case's source shape with the parity text as `text`, no links, so the role's `applyKinds` is `["unstated"]`; its role labels equal the parity listing's openings; note `parity N with cases/parity-N.json`.

- [ ] **Step 4: Show the owner** the new and changed post labels with their quotes; wait for their OK.

- [ ] **Step 5: Run to verify it passes, then commit**

Run: `npx nx test xjobs -- src/modules/processor/golden`
Expected: PASS.

```bash
git add apps/xjobs/src/modules/processor/golden/posts
git commit -m "test(processor): golden posts and parity pairs for the one place rule"
```

### Task 6: Evals, PR

**Files:**

- Modify (only on a miss): `prompts/system.prompt.ts`, `prompt.spec.ts`

- [ ] **Step 1: Full checks**

Run: `npx nx affected -t lint test build typecheck`
Expected: PASS.

- [ ] **Step 2: Ask the owner to approve the spend, then run the evals** (pinned claude 2.1.314)

Run: `pnpm --filter @xjobs/xjobs processor:eval` then `pnpm --filter @xjobs/xjobs processor:eval -- --posts`
Expected: the post run exits 0, shows `locationCheck: PASS` and prints `EMAIL_SENDING_KEY=…` (the only hard gate). The listing run informs and does not block: `locationCheck: PASS`, bars judged against #266's final run on the same cases (see the spec's Gate paragraph). Run from the main checkout's `apps/xjobs` with the worktree's `tsx`, tsconfig and script (env is found from the cwd; reports go beside the script), the pinned CLI first on PATH and `DISABLE_AUTOUPDATER=1`. A miss: read the quote, fix the prompt wording (Task 2's tests still pass), ask the owner before each rerun. To retry only the missed posts: `-- --posts --case <n>` (no bars), then one full run.

- [ ] **Step 3: Push and open the PR**

```bash
git push -u origin feat/remote-place-rule
gh pr create --base main --title "One place rule: a place named for the role limits remote too"
```

PR body: the bar and location-check lines of both runs, the listing comparison against #266 with the mainStack line from the spec, the printed `EMAIL_SENDING_KEY` with "do not set it until the re-read has drained", the changed existing labels (1197, 1537, 10807, post 164), and the "After merge" steps below.

## After merge (dev, with the owner)

1. Deploy turns sending off (prompt hash changed). Leave `EMAIL_SENDING_KEY` unset.
2. **Dry count** (read-only, `supabase-dev`): jobs first seen in the last 14 days (posts: 7), `status = 'active'`, not archived, whose current extraction (`job_extractions.data`, role jobs' own extraction) has
   - an opening with `remote` and `hybrid` or `onsite`, non-empty `places`, scope `unstated`; or a `hinted` scope naming a city;
   - and, for some profile, a `job_matches` row on that extraction with outcome `qualified` or `review`, no `email_sends` row for the job, and no `job_decisions` row;
   - plus every job whose `hinted` scope or `timezones` label comes from a time-zone line, whatever its outcome.
     Map role jobs to `parentJobId`. Show the owner the listing and post counts, the posts left out for being older than 7 days, and the cost (listings × $0.032 + posts × $0.021). Expect about 42 listings and at most 26 posts.
3. On the owner's yes: `pnpm --filter @xjobs/xjobs db:reprocess -- --job <id> …` (from the main checkout, `XJOBS_ALLOW_REMOTE_DB=1`). Check `marked` equals the count; for one post id, check its roles were rebuilt (`upsertRoleJob`/`archiveRoleJobs` ran: new extraction ids on its role jobs).
4. When `processingCounts` shows nothing pending and the match sweep has re-decided them, the owner sets the printed `EMAIL_SENDING_KEY`.
5. Checks (spec "Rollout", step 4): the 22 labelled cases and the EU job read and match as the golden tables say on the owner's two profiles (Kochi, Pune, USA, Ahmedabad, Canberra… rejected tier 4; Dubai and Madeira qualify; Heritage and CreateFuture tier 2); re-read jobs rejected except those with their own remote terms; no `email_sends` to such a role after the key is set; `db:match-shares -- --days 1` review share not up; the 147 listing-field-only rows unchanged; city clues now limits, country clues still "Likely X", interview-city clues unchanged.
6. Update the roadmap entry and the `remote-scope-line` memory note.
