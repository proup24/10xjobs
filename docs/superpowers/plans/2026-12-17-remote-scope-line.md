# Remote scope line Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A remote job whose title or text limits who can apply to a place that does not include where the user lives or can work is rejected; the listing field never limits a remote job; clues qualify as "Likely X"; "OK too" only drives searches and the tier-2 order under Top; labels are short.

**Architecture:** Two PRs, never stacked. PR 1 (Tasks 1–6) is code only: facts stop turning a remote listing place into a scope, the matcher's `remoteTier` drops "OK too", a new `job_matches.locationRank` orders tier 2 under the Top sort, labels shorten. Version bumps make the sweep rebuild facts and re-decide every row; no Claude calls. PR 2 (Task 7), opened only after PR 1 merges, changes both prompts and the golden set, and needs a paid eval.

**Tech Stack:** NestJS engine (TypeScript strict, Vitest), Prisma Next contract + migrations on Supabase Postgres, Next.js web.

**Spec:** `docs/superpowers/specs/2026-12-17-remote-scope-line-design.md`

## Global Constraints

- `FACTS_VERSION` 14 → 15 (`apps/xjobs/src/modules/facts/config/facts.config.ts`); `MATCHER_VERSION` 20 → 21 (`apps/xjobs/src/modules/matcher/config/matcher.config.ts`). PR 1 only; PR 2 bumps neither.
- `locationTier` keeps 1–4 and the send fit keeps "auto-send only a pass at tier 1 or 2". Tier 3 now means "only a clue says where".
- Card labels, exact: `Region not stated`, `Region unclear`, `Office not stated`, `May fit: <places>`, `Likely <places>`. Tier 1 has no card label. The phrase "the form may ask for work authorization" appears nowhere.
- Place names in labels and reasons are vocabulary labels (`countries.label`, `regions.label`), not codes; several are joined `A, B or C`.
- Hybrid and onsite matching, time zones, work authorization, searches and the profile UI do not change.
- Recent sort unchanged. Top sort = `locationTier`, then `locationRank`, then date; the stack-missing count no longer orders Top.
- Run db:\* scripts from the main checkout folder (the env loader stops at the worktree root). Every new migration advances `libs/database/src/migrations/app/refs/db.json` `"hash"` and adds its invariant; regenerate `libs/database/src/supabase/database.types.ts` after the column change.
- Each PR opens only after the one before it merges.

## Review Focus

1. **A job with two openings, one stated outside the work places and one with no region** ("Remote (US)" plus "or remote anywhere in EMEA-hours, region open"): the job is not rejected; best opening wins, tier 2. Test in Task 3.
2. **A hint whose quote is blank or whitespace** (`"  "`): dropped to `unstated` like an empty one. Test in Task 1.
3. **A folded job whose stated scope came from one copy's text** ("based in Kenya" with places Kenya and Canada): widening still applies to stated scopes, so it is stated [KE, CA] and rejects for a Morocco user. Test in Task 1.
4. **Under "All profiles", a job tier 2 on two profiles, rank 1 on only one:** the list shows rank 1. Test in Task 4.
5. **A tier-2 row decided before this change (`locationRank` null) under Top:** sorts after rank 1 and 2 rows of its tier, and paging across it neither skips nor repeats a job. Test in Task 4.

---

## PR 1: code only

Branch `feat/remote-scope-line` from `origin/main` in a new worktree; cherry-pick the spec and plan commits from `docs/remote-scope-line` first.

### Task 1: Facts: no listing scope for remote openings, `listedPlaces`, no quoteless clue

**Files:**

- Modify: `apps/xjobs/src/modules/facts/schema/facts.ts` (`factOpeningSchema`)
- Modify: `apps/xjobs/src/modules/facts/rules/combine.ts` (`factOpening`, `combineOpenings`)
- Modify: `apps/xjobs/src/modules/facts/config/facts.config.ts`
- Test: `apps/xjobs/src/modules/facts/rules/combine.spec.ts`

**Interfaces:**

- Produces: `FactOpening.listedPlaces: Place[]` (zod `z.array(placeSchema).default([])`, so stored facts without it parse as `[]`). Set only on a remote-only opening whose scope the description left `unstated` and the listing has places; `[]` everywhere else.

- [ ] **Step 1: Write the failing tests** in `combine.spec.ts` (use the file's existing builders for a v5 extraction and a listing row):

```ts
it('a remote opening with no scope keeps it unstated and records the listing place', () => {
  // description "Remote", listing location "United States", workplaceType remote
  const [o] = facts.openings;
  expect(o.scope).toEqual({ kind: 'unstated', places: [], quote: '' });
  expect(o.listedPlaces).toEqual([{ kind: 'country', code: 'US' }]);
  expect(o.scopeSource).toBe('description');
});
it('a silent description with a remote listing in India gives an unstated scope', () => {
  // description states nothing; listing remote, "India"
  expect(facts.openings[0].scope.kind).toBe('unstated');
  expect(facts.openings[0].listedPlaces).toEqual([{ kind: 'country', code: 'IN' }]);
});
it('a hybrid listing place is still the office', () => {
  // description "Hybrid", listing "London"
  expect(facts.openings[0].places).toEqual([expect.objectContaining({ kind: 'city', name: 'London' })]);
  expect(facts.openings[0].listedPlaces).toEqual([]);
});
it('a stated scope is untouched and widens on a folded job (Review Focus 3)', () => {
  // description "based in Kenya", places list Kenya and Canada
  expect(facts.openings[0].scope).toMatchObject({ kind: 'stated', places: [{ code: 'KE' }, { code: 'CA' }] });
});
it.each(['', '   '])('a hinted scope with quote %j becomes unstated (Review Focus 2)', (quote) => {
  expect(facts.openings[0].scope).toEqual({ kind: 'unstated', places: [], quote: '' });
});
it('a hinted scope with a quote is kept', () => {
  expect(facts.openings[0].scope).toMatchObject({ kind: 'hinted', quote: '401(k) match' });
});
```

Existing specs that expect a remote listing place to become a `stated` scope with `scopeSource: 'linkedin'` change to the new expectations.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test xjobs -- src/modules/facts/rules/combine.spec.ts`
Expected: FAIL (scope is `stated`, `listedPlaces` undefined).

- [ ] **Step 3: Implement**

- `facts.ts`: add `listedPlaces` to `factOpeningSchema`'s `extend`.
- `combine.ts` `factOpening`: a `hinted` scope whose `quote.trim()` is empty becomes `{ kind: 'unstated', places: [], quote: '' }`; set `listedPlaces: []`.
- `combineOpenings`, silent branch: for `arrangement === 'remote'` return `scope: unstatedScope, listedPlaces: [...places]` instead of `listingScope(...)`; `scopeSource` stays `'linkedin'` only on openings built from the listing alone (arrangement and places from it). Other arrangements unchanged.
- `combineOpenings`, fill branch, `isRemoteOnly(o)` with `o.scope.kind === 'unstated'`: return `{ ...o, listedPlaces: [...places] }`; do not change `scope`, `quote` or `scopeSource`. The stated-scope widening and the office branches stay as they are.
- `listingScope` stays only if still used; delete it otherwise.
- `FACTS_VERSION = 15` with a one-line comment: remote openings no longer take the listing place as scope; `listedPlaces`; quoteless clues dropped.

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test xjobs -- src/modules/facts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/facts
git commit -m "feat(facts): a remote listing place is never a scope; listedPlaces; drop quoteless clues"
```

### Task 2: Matcher: `remoteTier` without OK-too, place labels

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/places.ts` (`PlaceIndex`)
- Modify: `apps/xjobs/src/modules/matcher/repositories/place-index.ts`
- Modify: `apps/xjobs/src/modules/matcher/rules/fixtures.testing.ts`
- Modify: `apps/xjobs/src/modules/matcher/rules/tier.ts`
- Test: `apps/xjobs/src/modules/matcher/rules/tier.spec.ts`

**Interfaces:**

- Produces: `PlaceIndex.labelOf?: Map<string, string>` (country and region code → vocabulary label).
- Produces: `placeName(place: ScopePlace, idx: PlaceIndex): string` in `tier.ts` (country or region → `labelOf` else the code; city → its name, from `nameOfCity` else `place.name`); `namesText(places, idx)` joins `A, B or C`.
- Produces: `remoteTier(scope: HiringScope, workPlaces: string[], idx: PlaceIndex): RemoteTier` (no `alsoOk`).

- [ ] **Step 1: Rewrite `tier.spec.ts`** for the new signature (drop `alsoOk` from the `tier` helper; fixtures give `labelOf` with at least US "United States", IE "Ireland", IN "India", GB "United Kingdom", NO "Norway", CA "Canada", EMEA "EMEA", LATAM "Latin America"):

```ts
it('stated US is tier 4 even with US in OK too', () => expect(tier(scope('stated', [country('US')]))).toMatchObject({ outcome: 'fail', tier: 4, label: 'hires only in United States; not where you live or can work' }));
it('stated Norway, UK, Ireland, US or Canada is tier 4 (Sanity)', () => expect(tier(scope('stated', ['NO', 'GB', 'IE', 'US', 'CA'].map(country))).label).toBe('hires only in Norway, United Kingdom, Ireland, United States or Canada; not where you live or can work'));
it('stated EMEA is tier 1', () => expect(tier(scope('stated', [region('EMEA')]))).toMatchObject({ outcome: 'pass', tier: 1 }));
it('unstated is tier 2, Region not stated', () => expect(tier(scope('unstated', []))).toEqual({ outcome: 'pass', tier: 2, label: 'Region not stated' }));
it('anywhere is tier 1', () => expect(tier(scope('anywhere', []))).toMatchObject({ outcome: 'pass', tier: 1 }));
it('hinted US is tier 3, Likely United States', () => expect(tier(scope('hinted', [country('US')], '401(k)'))).toEqual({ outcome: 'pass', tier: 3, label: 'Likely United States' }));
it('hinted IN is tier 3, never a failure', () => expect(tier(scope('hinted', [country('IN')], '12-18 LPA'))).toMatchObject({ outcome: 'pass', tier: 3, label: 'Likely India' }));
it('hinted inside a work place is tier 1', () => expect(tier(scope('hinted', [region('EMEA')], 'x'))).toMatchObject({ tier: 1 }));
it('an unknown region alone is unknown, tier 2, Region unclear', () => expect(tier(scope('stated', [region('NOWHERE')]))).toEqual({ outcome: 'unknown', tier: 2, label: 'Region unclear' }));
it('a known stated place outside beats nothing: unknown + outside stays unknown', () => expect(tier(scope('stated', [region('NOWHERE'), country('US')])).outcome).toBe('unknown'));
```

Keep the existing work-place cases (region work place, unknown work-place code), adjusted to the new signature.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test xjobs -- src/modules/matcher/rules/tier.spec.ts`
Expected: FAIL (signature, labels).

- [ ] **Step 3: Implement**

- `places.ts`: add `labelOf?: Map<string, string>` with a doc line.
- `place-index.ts`: also `SELECT code, label FROM countries` and `SELECT code, label FROM regions`, into one `labelOf` map.
- `tier.ts`: replace `scopePlaceText` with `placeName`/`namesText` (keep `scopePlaceText` exported only if `location.ts` still needs codes for its long office reasons; otherwise remove it). New order in `remoteTier`: `anywhere` → 1; `unstated` or no places → 2 `Region not stated`; any place sharing a country with a work place → 1 (keep today's "hires in X, which includes where you live or can work (MA)" reason with `placeName`); any unplaced place → `unknown`, 2, `Region unclear`; `hinted` → pass, 3, `Likely ${namesText}`; else fail, 4, `hires only in ${namesText}; not where you live or can work`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test xjobs -- src/modules/matcher/rules/tier.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/matcher
git commit -m "feat(matcher): a stated place outside where you can work rejects; clues are Likely X"
```

### Task 3: Matcher: location check, office labels, rank

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/location.ts` (`checkArrangement`, `checkLocation`)
- Modify: `apps/xjobs/src/modules/matcher/rules/types.ts` (`LocationRank`)
- Modify: `apps/xjobs/src/modules/matcher/rules/decide.ts` (`Decision`, call site)
- Modify: `apps/xjobs/src/modules/matcher/config/matcher.config.ts`
- Test: `apps/xjobs/src/modules/matcher/rules/location.spec.ts`, `decide.spec.ts`

**Interfaces:**

- Consumes: `remoteTier(scope, workPlaces, idx)` (Task 2), `FactOpening.listedPlaces` (Task 1).
- Produces: `export type LocationRank = 1 | 2;` in `types.ts`.
- Produces: `checkLocation(openings: Opening[], companyPlaces: Place[], profile: MatchProfile, idx: PlaceIndex): Check & { tier: LocationTier; rank: LocationRank }`. `rank` is 1 exactly when `tier === 2` and some remote-kept opening with an `unstated` scope has a `listedPlaces` entry, or `companyPlaces` has an entry, sharing a country with a `profile.remoteAlsoOk` place (`countriesOf` + `intersects`); else 2.
- Produces: `Decision.locationRank: LocationRank`.

- [ ] **Step 1: Write the failing tests** in `location.spec.ts` (owner profile fixture: MA, OK too as in the spec's test table):

```ts
it('Codebase: remote, unstated, listed in US is tier 2 rank 1', () => {
  const r = checkLocation([remote({ scope: unstated, listedPlaces: [country('US')] })], [], owner, idx);
  expect(r).toMatchObject({ outcome: 'pass', tier: 2, rank: 1, reason: 'Region not stated' });
});
it('remote, unstated, listed in India is tier 2 rank 2', () => expect(checkLocation([remote({ scope: unstated, listedPlaces: [country('IN')] })], [], owner, idx)).toMatchObject({ tier: 2, rank: 2 }));
it('company location in an OK-too place gives rank 1', () => expect(checkLocation([remote({ scope: unstated })], [region('EUROPE')], owner, idx).rank).toBe(1));
it('Qualio: stated Ireland is rejected, tier 4', () => expect(checkLocation([remote({ scope: stated([country('IE')]) })], [], owner, idx)).toMatchObject({ outcome: 'fail', tier: 4, rank: 2 }));
it('one opening stated outside and one unstated: tier 2, not rejected (Review Focus 1)', () => expect(checkLocation([remote({ scope: stated([country('US')]) }), remote({ scope: unstated })], [], owner, idx)).toMatchObject({ outcome: 'pass', tier: 2 }));
it('hybrid with no office place: Office not stated', () => expect(checkLocation([hybrid({ places: [] })], [], owner, idx).reason).toBe('Office not stated'));
it('hybrid in a region that may hold Morocco: May fit: <names>', () => expect(checkLocation([hybrid({ places: [region('AFRICA')] })], [], owner, idx).reason).toBe('May fit: Africa'));
it('an unsure stated scope that would reject still goes to review', () => expect(checkLocation([remote({ scope: stated([country('US')]), confidence: 'unsure' })], [], owner, idx)).toMatchObject({ outcome: 'fail', unsure: true }));
```

Use or add the spec's helpers (`remote`, `hybrid`, `stated`, `unstated`). In `decide.spec.ts`, assert a decision carries `locationRank`. Existing cases that expected tier 3 for a stated OK-too place now expect tier 4.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test xjobs -- src/modules/matcher/rules`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `checkArrangement` remote branch calls `remoteTier(opening.scope, profile.workPlaces, idx)`. The office branch labels become `Office not stated` (no places) and `May fit: ${namesText(opening.places, idx)}` (maybe overlap); pass and fail reasons there may stay long.
- `checkLocation` takes `companyPlaces` second and returns `rank` as defined above. `profileValue` keeps `remoteAlsoOk`.
- `decide.ts` passes `doc.companyLocation.places` and returns `locationRank`.
- `MATCHER_VERSION = 21` with a one-line comment.

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test xjobs -- src/modules/matcher`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/matcher
git commit -m "feat(matcher): short location labels and a tier-2 rank for OK-too markets"
```

### Task 4: Database: `locationRank` column and the Top order

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (`job_matches`)
- Create: `libs/database/src/migrations/app/<timestamp>_location_rank/` (from `pnpm --filter @xjobs/database db:migration:plan`, then one `rawSql` op added)
- Modify: `libs/database/src/migrations/app/refs/db.json`
- Modify: `libs/database/src/supabase/database.types.ts` (regenerated)
- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (upsert and read)
- Modify: `apps/web/src/lib/lists/fetch.ts` (comments only)
- Test: `apps/db-tests/src/match-list-page.db.spec.ts`, the matcher repository spec, and the db-tests that count migration invariants

**Interfaces:**

- Consumes: `Decision.locationRank` (Task 3).
- Produces: `job_matches."locationRank" SmallInt?` with `@@check("locationRank" IS NULL OR "locationRank" BETWEEN 1 AND 2, name: "job_matches_location_rank")`; `StoredMatch.locationRank: LocationRank | null`.
- Produces: `match_list_keys` (copy of its latest definition in `20261216T0800_job_place_times`) whose `missing` output carries the rank: `mrows` selects `m."locationRank"` instead of `m."stackMissing"`, and `grouped.missing` becomes `(array_agg(COALESCE(r."locationRank", 3) ORDER BY r."locationTier" NULLS LAST, COALESCE(r."locationRank", 3)) FILTER (WHERE r.outcome = 'qualified' AND (p_profile_id IS NULL OR r."profileId" = p_profile_id)))[1]`. No signature changes anywhere, so `match_list_filtered`, `match_list_page` and the web cursor (`p_after_missing`) carry it as is; Top already orders `(tier, missing, k1 DESC, k2 DESC, jobId)`, Recent already overrides it with 99. The SQL and `fetch.ts` comments say the `missing` slot now holds the location rank (3 = decided before ranks).

- [ ] **Step 1: Write the failing db tests** in `match-list-page.db.spec.ts`:

```ts
it('Top orders tier 2 rows by location rank, then date, ignoring the stack count', async () => {
  // three qualified tier-2 rows: A rank 2 newest, B rank 1 oldest with stackMissing 5, C rank null
  expect(await pageIds({ sort: 'top' })).toEqual([B, A, C]);
});
it('under All profiles a job takes the rank of its best row (Review Focus 4)', async () => {
  // job J tier 2 on profile P1 rank 2 and on P2 rank 1
  expect((await page({ sort: 'top' })).find((r) => r.jobId === J)?.missing).toBe(1);
});
it('paging across a rank-null row neither skips nor repeats (Review Focus 5)', async () => {
  // 5 rows mixing ranks 1, 2, null, page size 2
  expect(await allPagesIds({ sort: 'top', limit: 2 })).toEqual(expectedOrder);
});
it('Recent stays date only', async () => {
  expect(await pageIds({ sort: 'recent' })).toEqual([A, C, B]); // newest first
});
```

In the matcher repository spec, assert an upsert writes and reads back `locationRank`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test db-tests -- src/match-list-page.db.spec.ts` (local stack running)
Expected: FAIL (no column).

- [ ] **Step 3: Contract and migration**

- Add the column and check to the contract, run `pnpm --filter @xjobs/database db:migration:plan`, then add a `rawSql` op (pattern of `20261216T0904_list_sort_week`) with `invariantId: 'location-rank-list-keys'` holding the `match_list_keys` redefinition above (`DROP FUNCTION IF EXISTS` + `CREATE` + the same `REVOKE`).
- `refs/db.json`: `"hash"` = the new migration's `to`; append `location-rank-list-keys` to `invariants`.
- `pnpm db:migrate` (local), then regenerate types: `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`. Check the column and `pg_get_functiondef('public.match_list_keys(text,text,uuid)'::regprocedure)` directly.
- Bump the invariant counts in the db-tests that count migration history and plan steps by one.
- `matcher.repository.ts`: write `"locationRank"` beside `"locationTier"` in the insert, the `ON CONFLICT` update and the read (`pg/int2@1`).

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test db-tests` and `npx nx test xjobs -- src/modules/matcher/repositories`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add libs/database apps/db-tests apps/xjobs/src/modules/matcher/repositories apps/web/src/lib/lists/fetch.ts
git commit -m "feat(database): job_matches.locationRank orders tier 2 under Top in place of the stack count"
```

### Task 5: Send fit and held-email copy

**Files:**

- Modify: `libs/database/src/matches/send-fit.ts`, `send-fit.cases.ts`, `send-fit.spec.ts`
- Modify: `apps/web/src/lib/posts/email-reason.ts`, `email-reason.spec.ts`
- Modify: any web spec asserting an old label text (`fetch.spec.ts`, `match-row.spec.tsx`, `post-row.spec.tsx`)

**Interfaces:**

- Produces: `LocationWhy = 'likely_elsewhere' | 'unrecognised' | 'no_place' | 'other'`; `likely_elsewhere` = a tier-3 pass, `reason` the check's reason. `unrecognised` matches a reason starting `Region unclear`.

- [ ] **Step 1: Write the failing tests**

```ts
// send-fit.spec.ts
it('a tier-3 pass is held as likely_elsewhere with its reason', () => expect(sendFit(row({ tier: 3, reason: 'Likely United States' }))).toMatchObject({ code: 'location_unconfirmed', why: 'likely_elsewhere', reason: 'Likely United States' }));
it('Region unclear is held as unrecognised', () => expect(sendFit(row({ tier: 2, outcome: 'unknown', reason: 'Region unclear' })).why).toBe('unrecognised'));
// email-reason.spec.ts
it('says the clue', () => expect(sendFitText({ code: 'location_unconfirmed', why: 'likely_elsewhere', reason: 'Likely United States' }, id)).toBe('Not emailed automatically: Likely United States'));
it('says the region was unclear', () => expect(sendFitText({ code: 'location_unconfirmed', why: 'unrecognised', reason: 'Region unclear' }, id)).toBe("Not emailed automatically: the region it hires in wasn't clear"));
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test database -- src/matches/send-fit.spec.ts` and `npx nx test web -- src/lib/posts/email-reason.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the rename, `UNRECOGNISED = 'Region unclear'`, and the two copy lines above (the `unrecognised` text no longer splits a region name off the reason).

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx affected -t test --base=origin/main`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add libs/database/src/matches apps/web/src
git commit -m "feat(web): held-email reasons for clue-only roles and unclear regions"
```

### Task 6: Docs and PR 1

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/README.md` (tier table, labels, `locationRank` in the `job_matches` columns, Top order without the stack count)
- Modify: `apps/xjobs/src/modules/facts/README.md` if it describes the listing scope (else skip)
- Modify: `apps/xjobs/src/modules/webhooks/payload/build.ts` (the `locationTier` doc comment: 3 = only a clue says where) and `docs/webhooks.md`

- [ ] **Step 1: Update the docs** to the spec's tier table and labels; remove every "form may ask" and "OK-too place" tier-3 wording (`git grep -n "form may ask\|OK-too place" -- apps libs docs` returns only specs and plans).

- [ ] **Step 2: Run CI's checks**

Run: `npx nx affected -t lint test build typecheck --base=origin/main`
Expected: all green.

- [ ] **Step 3: Commit, push and open PR 1**

```bash
git add -A && git commit -m "docs: remote scope line tiers, labels and Top order"
git push -u origin feat/remote-scope-line
gh pr create --base main --title "Remote scope line: a stated place is a limit, OK-too only ranks"
```

PR body: summary, the version bumps, and the spec's PR 1 rollout checks (four cases on the owner's profiles; tier shares against the 7-day numbers, expecting tier 3 above 110; 20 newly rejected stated rows by eye; labels at 360px). No renormalize or reprocess.

---

## PR 2: prompts and golden set (open only after PR 1 merges)

Branch `feat/remote-scope-prompts` from `origin/main` after PR 1 merges.

### Task 7: Both prompts, four golden cases, eval

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` (the clue list near lines 90–100) and `post-system.prompt.ts` (its clue list)
- Modify: `apps/xjobs/src/modules/processor/prompts/prompt.spec.ts`
- Create: `apps/xjobs/src/modules/processor/golden/cases/remote-scope-1.json` … `remote-scope-4.json`

- [ ] **Step 1: Write the failing prompt tests** in `prompt.spec.ts`, for both prompts:

```ts
it.each([listingPrompt, postPrompt])('teaches a place preference as a clue', (p) => {
  expect(p).toContain('preferably US-based');
  expect(p).toMatch(/preferred[^\n]*hinted/);
});
it.each([listingPrompt, postPrompt])('teaches C2C or W2 and pay across a country as clues', (p) => {
  expect(p).toContain('C2C or W2');
  expect(p).toContain('across Spain');
});
it.each([listingPrompt, postPrompt])('teaches a city next to Remote as stated', (p) => expect(p).toContain('Chicago (remote)'));
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test xjobs -- src/modules/processor/prompts`
Expected: FAIL.

- [ ] **Step 3: Edit both prompts**, in the existing clue list's style:
- `"[place] preferred"` ("Remote, preferably US-based", "US location is preferred but not mandatory", "EU is a priority") → `hinted` with that place, the preference words as `scope.quote`; never `stated`.
- "C2C or W2" → US.
- Pay or a pay range stated across or in one country ("base pay range that applies consistently across Spain") → that country.
- Restate two-country clues with "401(k) or RRSP programs with Company Match" → no place.
- A city next to Remote is `stated` with that city: add "Chicago (remote)" beside "Remote - Bengaluru".
- A clue always carries its words in `scope.quote`.

- [ ] **Step 4: Add the golden cases.** Take `title` and `descriptionText` from dev (`normalized_jobs`) into the existing case format (`id`, `input`, `expected.openings`, `drafted: {}`):

| File                  | Job                                                        | `expected.openings`                                                                                                |
| --------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `remote-scope-1.json` | `01a27f7b-7e82-76d2-919e-6b5a7468efce` (Codebase)          | `[{ arrangements: ['remote'], places: [], scope: { kind: 'hinted', places: [{ kind: 'country', code: 'US' }] } }]` |
| `remote-scope-2.json` | `01a27f7d-d4a3-75da-9366-9994c4ce9112` (Founding Engineer) | same, hinted US                                                                                                    |
| `remote-scope-3.json` | `01a27f65-7062-771e-ae16-59cf0f715a16` (Sanity)            | `[{ arrangements: ['unstated'], places: [], scope: { kind: 'stated', places: NO, GB, IE, US, CA as countries } }]` |
| `remote-scope-4.json` | `01a1e5bc-31dc-75e2-8b6f-59bfffeb807c` (Qualio)            | `[{ arrangements: ['remote'], places: [], scope: { kind: 'stated', places: [{ kind: 'country', code: 'IE' }] } }]` |

Show the owner the four labels and wait for their OK before Step 5.

- [ ] **Step 5: Run the evals** (paid, owner's yes first; pinned claude as in earlier evals)

Run: `pnpm --filter @xjobs/xjobs processor:eval` then `pnpm --filter @xjobs/xjobs processor:eval -- --posts`
Expected: exit 0 for both; the post run prints the new `EMAIL_SENDING_KEY`.

- [ ] **Step 6: Commit, push and open PR 2**

```bash
git add apps/xjobs/src/modules/processor
git commit -m "feat(processor): preferences, C2C/W2 and pay-across clues; city next to Remote is stated; four golden cases"
git push -u origin feat/remote-scope-prompts
gh pr create --base main --title "Remote scope line, part 2: prompts and golden cases"
```

PR body: the bar lines, the printed `EMAIL_SENDING_KEY` (sending is off from deploy until the owner sets it), and the checks: new jobs with "preferred" show "Likely X"; the golden bars held.
