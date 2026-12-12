# Remote Location Tiers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the profile's remote places list with "where I live / can work" plus per-profile "OK too" places. Put every remote job in a location tier (1–4), stored on `job_matches`, which sorts Matches and gates automatic post emails.

**Architecture:** Three PRs to `main`, each branched from `main` after the one before it merges (never stacked).

- **PR 1, profile and searches:** stores "OK too" in a new column, keeps `locations.remote` empty, and feeds searches and the old matcher with work places + "OK too".
- **PR 2, matching:** builds a hiring `scope` per opening by translating the v4 extraction in facts, and rewrites the remote branch of the location check to return a tier. Work authorization becomes stated-only, and the tier is stored, sorted and gated.
- **PR 3, reading:** moves the processor to schema v5 (`places` + `scope` + `companyLocation`), with listing hints. The facts read v5 natively and keep translating v4.

**Tech Stack:**

- NestJS engine with Vitest (`apps/xjobs`).
- Prisma contract and raw-SQL migrations (`libs/database`).
- Next.js web with Vitest and Testing Library (`apps/web`).
- zod schemas.

**Spec:** `docs/superpowers/specs/2026-12-11-remote-location-tiers-design.md`

## Global Constraints

- Tiers: 1 = scope anywhere, or a scope place shares a country with a work place (and every hybrid or onsite pass); 2 = scope unstated ("region not stated") or unplaceable ("region not recognised", outcome `unknown`); 3 = a stated or hinted scope place shares a country with an "OK too" place; 4 = anything else, including a time-zone failure. Tiers 1–3 are qualified on location.
- Work places = `users.residenceCountry` + each `work_authorizations.place` of kind `work-permit`, `citizenship` or `residency` (never `clearance`), upper-cased and deduplicated, in that order.
- "OK too" (`profiles.remoteAlsoOk`) holds `{kind:'region',code}` and `{kind:'country',code}` only. It is remote-only.
- Every profile is open to remote, and there is no remote switch. `locations.remote` stays in storage as `[]` (so `assert_places` keeps its three keys) and nothing reads it.
- An unsure value never rejects: an unsure tier-4 remote result goes to `review`.
- Automatic post emails go out only when the location check is `pass` and `detail.tier` is 1 or 2, unless the user settled a location review as qualified.
- Every rejection carries a reason (CLAUDE.md).
- Migrations: after `db:migration:plan`, set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the new migration's `to`. Regenerate `libs/database/src/supabase/database.types.ts` (`XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`), and apply the migration to the `processor_test` database too.
- Web UI builds only from `apps/web/src/components/ui` and theme tokens (`apps/web/DESIGN.md`).
- Engine tests: `npx vitest run --config apps/xjobs/vitest.config.mts <path>`. Web tests: `npx nx test web -- <path>`. Before each PR: `npx nx affected -t lint test build typecheck`.

## Review Focus

1. **A user whose only work place is a region** (an authorization `work-permit EU`): "Remote, Germany" is tier 1, not 3. Test in Task 5.
2. **One job with several openings:** a remote opening limited to IN plus an onsite opening in Casablanca is qualified, tier 1, with no rejection reason. Test in Task 5.
3. **An unsure, description-sourced stated scope outside everything** goes to `review` on `location`/`openings`, stored with tier 4, never `rejected`. Test in Task 5.
4. **A profile with no hybrid or onsite places and an empty "OK too" list** saves, publishes, and still gets its remote searches (from the residence). Tests in Tasks 1 and 2.
5. **An eligibility change** (a new authorization) rebuilds that user's searches without a profile edit. Test in Task 1 (SQL) and Task 2.

---

## PR 1: Profile and searches (branch `feat/remote-also-ok`)

### Task 1: Database: `remoteAlsoOk`, empty remote, eligibility rebuilds searches

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (model `Profile`)
- Create: `libs/database/src/migrations/app/<stamp>_remote_also_ok/` (via `pnpm --filter @xjobs/database db:migration:plan`, then add raw SQL ops)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Test: `libs/database/src/**/remote-also-ok.postgres.spec.ts` (next to the existing postgres specs; follow their setup)

**Interfaces:**

- Produces: `profiles."remoteAlsoOk" jsonb NOT NULL DEFAULT '[]'`, owner-updatable like `locations`, and bumping `matchVersion` (the trigger's exclude-list leaves it in).
- Produces: `bump_eligibility_version()` also runs `UPDATE public.profiles SET "matchVersion" = "matchVersion" + 1 WHERE "userId" = <the user>`. Searches rebuild when `searchesVersion < matchVersion` (`profiles.repository.ts:102`).

- [ ] **Step 1: Write the failing postgres spec** with these cases:
  - `migrates remote into remoteAlsoOk`: a user with residence `MA` and a profile whose `locations.remote` is `[MA country, EU region, city Bengaluru(IN), US country]` ends with `remoteAlsoOk = [EU, IN, US]` (city → country, work place dropped, order kept) and `locations.remote = []`.
  - `refuses a city in remoteAlsoOk`: an update to `[{"kind":"city","id":"…"}]` raises.
  - `refuses a non-empty locations.remote`.
  - `accepts a profile with no places at all`: `locations = {remote:[],hybrid:[],onsite:[]}` and `remoteAlsoOk = []`.
  - `an authorization insert bumps the user's profiles' matchVersion`.
- [ ] **Step 2: Run it, expect FAIL** (no column).
- [ ] **Step 3: Contract and migration.**
  - Add `remoteAlsoOk Jsonb @default("[]")` with the comment `// Remote "OK too" places: region or country only (assert_remote_also_ok).` Replace check `profiles_locations_nonempty` with `profiles_locations_remote_empty`: `jsonb_array_length("locations" -> 'remote') = 0`.
  - Raw SQL ops, in order:
    1. The data move above.
    2. `assert_remote_also_ok(field text, places jsonb)`: must be an array; each element is a region or country whose code exists, checked through `assert_places(field, jsonb_build_object('remote', places, 'hybrid', '[]'::jsonb, 'onsite', '[]'::jsonb))`; a `city` or `worldwide` element raises.
    3. Call it from `profiles_check_codes` when the column changes.
    4. Column grant to `authenticated`, like `locations`.
    5. The `bump_eligibility_version` change.
  - Set the ref hash, then `pnpm db:migrate` locally and `pnpm db:types`.
- [ ] **Step 4: Run the spec, expect PASS.**
- [ ] **Step 5: Commit** `feat(database): profiles.remoteAlsoOk replaces the remote places list`.

### Task 2: Engine: work places feed searches and the old matcher

**Files:**

- Create: `apps/xjobs/src/modules/users/rules/work-places.ts` + `.spec.ts`
- Modify: `apps/xjobs/src/modules/users/services/profiles.service.ts` (`toQuerySearchInput`, `labelsFor`, `toProfileView`), `users/repositories/profiles.repository.ts` (load the user's residence and authorizations with the profile), `users/types/*` (`ProfileView.remoteAlsoOk`)
- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts:307` (build `locations.remote`)
- Modify: the profile write validation in the users controller DTOs, if they validate `locations` (search `locations` under `users/`)
- Test: `users/services/profiles.service.spec.ts`, `matcher/repositories/matcher.repository` memory and postgres specs

**Interfaces:**

- Produces: `workPlaceCodes(residenceCountry: string | null, authorizations: { kind: string; place: string }[]): string[]` (Global Constraints rule).
- Produces: `remoteSearchPlaces(codes: string[], alsoOk: Place[], isRegion: (code: string) => boolean): Place[]`: work places as `{kind:'region'|'country', code}`, then `alsoOk`, deduplicated by kind+code.
- Produces: `ProfileWithSkills` gains `user: { residenceCountry: string | null; authorizations: { kind: string; place: string }[] }`, and `remoteAlsoOk: Place[]` comes from the column.
- Consumes: Task 1 column.

- [ ] **Step 1: Failing tests.**
  - `workPlaceCodes('ma', [{kind:'clearance',place:'US'},{kind:'work-permit',place:'eu'},{kind:'residency',place:'MA'}])` → `['MA','EU']`.
  - `toQuerySearchInput` for the owner's fullstack fixture (residence MA; `remoteAlsoOk` = EMEA, EUROPE, EEA, LATAM, AFRICA, MIDDLE_EAST, UK, EU, NORTH_AFRICA, MENA, US, CA): `locations.remote` has 13 texts and starts with Morocco's label; `placeCountries.remote` includes MA, US and CA.
  - A profile with `remoteAlsoOk: []` and residence MA gives `locations.remote` = [Morocco].
  - Matcher repository: `listPublishedProfiles` returns `locations.remote` = work places + `remoteAlsoOk`, so the old location rule sees today's list.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
  - `labelsFor` labels `remoteSearchPlaces(...)` together with the hybrid and onsite places.
  - Remove `assertHasLocations` and `LOCATIONS_REQUIRED` from `queries/steps/locations.ts` and their callers: remote always has the residence, and publishing already requires it (`ELIGIBILITY_REQUIRED`).
  - `isRegion` reads the place index's region codes.
- [ ] **Step 4: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/users src/modules/matcher src/modules/queries`, expect PASS.
- [ ] **Step 5: Commit** `feat(users): remote searches from where you live, can work and OK-too places`.

### Task 3: Web: the profile form and copy

**Files:**

- Modify: `apps/web/src/components/setup/place-rows.tsx` (rows offer Hybrid and On-site only), `apps/web/src/components/setup/terms-form.tsx` (a new "Remote jobs from these places are OK too" section), `apps/web/src/lib/setup/mapping.ts` (`termsColumns` writes `locations.remote: []` and `remoteAlsoOk`; the reader maps them back), `apps/web/src/lib/preferences/profiles.ts:42` (`firstPlace`), `apps/web/src/components/preferences/search-switch.tsx:122` (drop the "no remote places" message and its branch)
- Test: the matching `*.spec.tsx` / `mapping` specs

**Interfaces:**

- Consumes: Task 1 column (`database.types.ts`).
- Produces: `TermsAnswers.remoteAlsoOk: Place[]` (region or country only).

- [ ] **Step 1: Failing tests.**
  - `termsColumns` with a Rabat row (hybrid + onsite) and `remoteAlsoOk [US]` → `locations = {remote:[], hybrid:[Rabat], onsite:[Rabat]}`, `remoteAlsoOk = [US]`.
  - The place rows render no "Remote" toggle.
  - The OK-too picker offers no city options.
  - The section shows "You live in Morocco" with a link to the eligibility step.
  - A form with no places and an empty OK-too list submits.
  - `search-switch` no longer renders the "no remote places" text.
- [ ] **Step 2: Run** `npx nx test web -- src/components/setup src/lib/setup src/components/preferences`, expect FAIL.
- [ ] **Step 3: Implement.** Reuse the existing place search component, filtered to regions and countries. Copy under the heading: "Jobs open to where you live or can work always count. Add places whose remote jobs you'd take even if they may ask for work authorization."
- [ ] **Step 4: Run again, expect PASS.**
- [ ] **Step 5: Commit** `feat(web): OK-too places replace the remote place toggle`.
- [ ] **Step 6: PR 1.** `git push -u origin feat/remote-also-ok`, then `gh pr create` to `main`. In the body: rollout = `pnpm db:migrate` on dev at deploy; check that the owner's fullstack profile still has 13 remote board searches; no `db:regenerate` needed (the search sync rebuilds on the matchVersion bump).

---

## PR 2: Matching on translated readings (branch `feat/remote-location-tiers`, from `main` after PR 1 merges)

### Task 4: Facts: hiring scope from v4 readings

**Files:**

- Create: `apps/xjobs/src/modules/facts/rules/scope.ts` + `.spec.ts`
- Modify: `facts/schema/facts.ts`, `facts/rules/combine.ts`, `facts/config/facts.config.ts` (`FACTS_VERSION` 10 → 11; delete `LIMITS_BIND_PERSON_SINCE`)
- Delete: `facts/rules/no-sponsorship.ts` + spec
- Test: `facts/rules/combine.spec.ts`

**Interfaces:**

- Produces, in `facts/schema/facts.ts`:
  ```ts
  export const SCOPE_KINDS = ['anywhere', 'stated', 'hinted', 'unstated'] as const;
  export type ScopeKind = (typeof SCOPE_KINDS)[number];
  export interface HiringScope {
    kind: ScopeKind;
    places: Place[];
    quote: string;
  }
  ```

  - `FactOpening` = `{ arrangements, places, scope: HiringScope, timezones, quote, confidence, arrangementSource, placesSource, scopeSource: FactSource }`, with no `placeStrictness`.
  - `JobFactsDocument` gains `companyLocation: { places: Place[]; quote: string }` and loses `limitsBindPerson`.
  - `factWorkAuthorizationSchema` is gone (the plain `workAuthorizationSchema` is used).
  - The superRefine invariant becomes: `scope.places` is non-empty exactly when kind is `stated` or `hinted`, and never contains `worldwide`.
- Produces, in `scope.ts`: `translateOpening(o: Opening /* v4 */): { places: Place[]; scope: HiringScope; company: Place[] }`. It follows the spec's six translation rules in order, with "office arrangement" = `hybrid`, `onsite` or `unstated`.
- Consumes: nothing new.

- [ ] **Step 1: Failing `scope.spec.ts`**, one test per spec rule, using the spec's translated test cases:
  - `{["remote"],[US],label}` → scope stated [US], places [].
  - `{["hybrid","remote"],[Paris],label}` → places [Paris], scope unstated.
  - `{["unstated"],[London; worldwide],mention}` → scope anywhere, places [London], company [] (the city stays as office).
  - `{["unstated"],[EMEA],mention}` → company [EMEA], scope unstated, places [].
  - `{["remote"],[IN],implied, quote "12-18 LPA"}` → hinted [IN], quote "12-18 LPA".
  - `{["hybrid","remote"],[Toronto],limit}` → places [Toronto], scope stated [Toronto].
  - `{["unstated"],[],unstated}` → unstated.
- [ ] **Step 2: Failing `combine.spec.ts` cases for the listing place:**
  - A remote-only opening with an unstated scope and listing place US → scope stated [US], `scopeSource 'linkedin'`.
  - A `["hybrid","remote"]` opening with no places and listing place Paris → places [Paris], scope unstated.
  - A silent description with listing arrangement `remote` and listing place US → one opening with scope stated [US].
  - A silent description with listing arrangement `onsite` and listing place Rabat → places [Rabat], scope unstated.
  - Facts carry no `derived` requirement for `sponsorship: 'no'`.
  - `companyLocation` collects every opening's company places, deduplicated, with their quotes joined by `|`.
- [ ] **Step 3: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/facts`, expect FAIL.
- [ ] **Step 4: Implement.** `descriptionOpening` calls `translateOpening`. `officeInMentionedArea` is no longer needed, because rule 2 already moved mentioned regions to the company location. `combineOpenings` applies the spec's three listing-place rules. Remove `extractedAt` from `combineFacts` args and update its callers.
- [ ] **Step 5: Run again, expect PASS** (fix fixtures under `facts/` and `matcher/rules/fixtures.testing.ts` to the new opening shape).
- [ ] **Step 6: Commit** `feat(facts): hiring scope per opening, translated from v4 readings`.

### Task 5: Matcher: the location tier

**Files:**

- Create: `apps/xjobs/src/modules/matcher/rules/tier.ts` + `.spec.ts`
- Modify: `matcher/rules/location.ts`, `matcher/rules/types.ts`, `matcher/rules/decide.ts`, `matcher/repositories/matcher.repository.ts` (profile loading)
- Delete: `matcher/rules/residence.ts` + spec
- Test: `matcher/rules/location.spec.ts`, `decide.spec.ts`

**Interfaces:**

- Consumes: `HiringScope`, `FactOpening` (Task 4); `workPlaceCodes` (Task 2).
- Produces, in `types.ts`:
  - `export type LocationTier = 1 | 2 | 3 | 4;`
  - `MatchProfile.locations: Record<'hybrid' | 'onsite', Place[]>`
  - `MatchProfile.remoteAlsoOk: Place[]`
  - `MatchProfile.workPlaces: string[]` (built by the repository with `workPlaceCodes`)
  - `Decision.locationTier: LocationTier`
- Produces, in `tier.ts`: `remoteTier(scope: HiringScope, workPlaces: string[], alsoOk: Place[], idx: PlaceIndex): { outcome: CheckOutcome; tier: LocationTier; label: string }`. It implements the spec's remote steps 2–5 (time zones stay in `location.ts`). "Shares a country" = `intersects(countriesOf(...))`; a work-place code goes through the `homeCountries` logic now in `residence.ts`, which moves here.
- Produces: `checkLocation(openings: FactOpening[], profile: MatchProfile, idx: PlaceIndex): Check & { tier: LocationTier }`, with `detail.tier` set. The tier is the lowest tier among the openings and arrangements whose outcome equals the job's outcome.

- [ ] **Step 1: Failing `tier.spec.ts`**, with workPlaces `['MA']` and alsoOk `[US, CA, EUROPE, EU, EMEA, LATAM]`:
  - stated [US] → pass/3, label `US only, the form may ask for work authorization`.
  - stated [city Bengaluru, IN] → fail/4.
  - unstated → pass/2, `region not stated`.
  - stated [EMEA] → pass/1.
  - stated [EUROPE] → pass/3.
  - anywhere → pass/1, `open anywhere`.
  - hinted [US] quote `401(k) match` → pass/3, label `probably US only (401(k) match), the form may ask for work authorization`.
  - hinted [IN] → fail/4.
  - stated [US] with alsoOk [] → fail/4.
  - stated [region XX unknown] → unknown/2, `region not recognised: XX`.
  - workPlaces ['EU'], stated [DE] → pass/1 (Review Focus 1).
- [ ] **Step 2: Failing `location.spec.ts` cases:**
  - "hybrid or remote, Paris" (places [Paris], unstated) for a profile with hybrid [MA] → pass, tier 2.
  - "Hybrid, Paris" → fail, tier 4, the reason naming hybrid places.
  - "Onsite, Casablanca" → pass, tier 1.
  - Remote anywhere with time zones CET ±1 and a profile range of UTC+4…UTC+5 → fail, tier 4, the time-zone reason.
  - Two openings, remote stated [IN] + onsite Casablanca → pass, tier 1 (Review Focus 2).
  - An unsure description-sourced stated [IN] remote-only opening → fail, `unsure`, `unsureField 'openings'`, tier 4 (Review Focus 3).
  - A rejected tier-4 reason contains `not where you live or can work, and not in your OK-too places`.
- [ ] **Step 3: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher/rules`, expect FAIL.
- [ ] **Step 4: Implement.**
  - In `checkArrangement`, remote calls `remoteTier` after the time-zone check; hybrid and onsite keep the overlap code against `profile.locations[a]` (pass → tier 1, fail → tier 4, unknown → tier 2).
  - `wanted('remote')` is always true.
  - Delete the residence and `limitsBindPerson` paths, and the `mention` branches.
  - `decide` reads `location.tier` into `Decision.locationTier`.
  - Keep `openingUnsure` semantics, with `places` failures meaning a scope or office-place failure from the description.
- [ ] **Step 5: Run again, expect PASS.** Update `decide.spec.ts` and `fixtures.testing.ts`.
- [ ] **Step 6: Commit** `feat(matcher): location tiers for remote jobs`.

### Task 6: Matcher: work authorization checks stated requirements only

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/work-authorization.ts`, its spec

- [ ] **Step 1: Failing tests.**
  - `sponsorship: 'no'` with no requirements → pass, reason `job states no work authorization requirement`.
  - `work-permit US` stated, user MA only, `sponsorship 'unstated'` → fail, `you don't meet work-permit US, and the job does not offer sponsorship`.
  - No test mentions `derived`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Delete** `DERIVED_MET_BY`, the derived branch, `NO_SPONSORSHIP`, and the `sponsorship === 'no'` reason variant.
- [ ] **Step 4: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher`, expect PASS.
- [ ] **Step 5: Commit** `feat(matcher): work authorization checks only stated requirements`.

### Task 7: Store the tier, bump versions, webhooks

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (`JobMatch.locationTier Int? @db.SmallInt`, check `"locationTier" BETWEEN 1 AND 4`), new migration, refs, types
- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (upsert writes `"locationTier"` at ~line 413; reads return it), `testing/memory-matcher.repository.ts`
- Modify: `apps/xjobs/src/modules/matcher/config/matcher.config.ts` (`MATCHER_VERSION` 16 → 17)
- Modify: `apps/xjobs/src/modules/webhooks/payload/build.ts`, `webhooks/repositories/webhooks.repository.ts:154` (select and carry `locationTier`)
- Modify: `apps/xjobs/src/modules/matcher/README.md` (Location and Work authorization sections, the `job_matches` columns; remove `limitsBindPerson` and the no-sponsorship paragraph)
- Test: `matcher.postgres.spec.ts`, `webhooks/payload/build.spec.ts`

**Interfaces:**

- Consumes: `Decision.locationTier` (Task 5).
- Produces: `job_matches."locationTier"`; the webhook match payload field `locationTier: 1 | 2 | 3 | 4 | null`.

- [ ] **Step 1: Failing tests.**
  - The postgres upsert stores `locationTier` 3 for a "Remote (US)" job and the owner profile.
  - `build.spec` → the payload has `locationTier: 3`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** the migration (with ref hash and types), the repository and the payload.
- [ ] **Step 4: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher src/modules/webhooks`, expect PASS (postgres specs need `PROCESSOR_TEST_DATABASE_URL`).
- [ ] **Step 5: Commit** `feat(matcher): store the location tier on job_matches`.

### Task 8: Matches sorted by tier, tier labels, send fit

**Files:**

- New migration redefining `public.match_list_keys` (latest body in `20261204T1716_paged_lists/migration.ts:311`), `public.match_list_rows`, `match_list_filtered` and `match_list_page` (latest bodies in `20261210T0900_held_list/migration.ts`), and `public.email_send_fit` (`20261205T0025_post_send_fit/migration.ts:34`)
- Modify: `apps/web/src/lib/lists/fetch.ts` (cursor), `apps/web/src/lib/lists/keys.ts` if the cursor is keyed there; the match card component under `apps/web/src/components/matches/` (tier label)
- Test: a postgres spec next to the existing list-function specs; `apps/web/src/lib/lists/fetch.spec.ts`; the match card spec

**Interfaces:**

- Produces: `match_list_keys` gains column `tier smallint`. On the `matches` list it is the minimum `locationTier` over the user's qualified rows for that job (null → 9); on every other list it is 9.
  - `match_list_page` gains `p_after_tier smallint DEFAULT NULL` as its last parameter.
  - It orders by `tier ASC, k1 DESC, k2 DESC, "jobId"`, and returns `tier` so the cursor can carry it.
  - The keyset condition is `(tier, -k1, -k2, jobId) > cursor`, written as the expanded comparison the current one uses.
- Produces: `email_send_fit` returns `location_unconfirmed` when `p_reviewed_rule IS DISTINCT FROM 'location'` and NOT (`location.outcome = 'pass'` AND `(location.detail ->> 'tier')::int IN (1, 2)`).
- Produces (web): the card shows `detail.tier` labels from the location check's `reason` for tiers 2 and 3, using an existing `components/ui` badge.

- [ ] **Step 1: Failing tests.**
  - The postgres spec seeds three qualified jobs for one user: A tier 3 newest, B tier 1 oldest, C tier 2. `match_list_page('jobs','matches','7d')` returns B, C, A; paging with limit 1 and the returned cursor yields the same order.
  - `email_send_fit`: location pass tier 2 → null; pass tier 3 → `location_unconfirmed`; unknown tier 2 → `location_unconfirmed`; tier 3 with `p_reviewed_rule 'location'` → null.
  - Web: `fetch.spec` passes `p_after_tier`; the card shows "US only, the form may ask for work authorization" for a tier-3 match and no label for tier 1.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** the migration (ref hash, types), the web cursor and the card label. Update `apps/xjobs/src/modules/email/README.md` (send fit bullet).
- [ ] **Step 4: Run** the postgres spec and `npx nx test web -- src/lib/lists src/components/matches`, expect PASS.
- [ ] **Step 5: Commit** `feat(matches): sort by location tier; send fit on tiers 1-2`.
- [ ] **Step 6: PR 2.** Push and `gh pr create`. In the body:
  - Rollout: migrate on dev at deploy; the `MATCHER_VERSION` and `FACTS_VERSION` bumps let the sweep re-decide everything.
  - Spec checks within a day and at a week.
  - The LinkedIn-place sample of 20 tier-4 listings.
  - The list of tier-2 post emails.
  - No change to `EMAIL_SENDING_KEY`.

---

## PR 3: Reading (branch `feat/hiring-scope-reading`, from `main` after PR 2 merges)

This PR also carries the stack's reading change: run Task 7 of `docs/superpowers/plans/2026-12-12-stack-matching.md` (Part C) alongside Tasks 9–10, and run the paid evals once for both. Still no rereading.

### Task 9: Schema v5 and facts reading it

**Files:**

- Create: `apps/xjobs/src/modules/processor/schema/extraction-v4.ts` (today's `extraction.ts` document, kept for reading, like `extraction-v3.ts`)
- Modify: `processor/schema/extraction.ts` (`EXTRACTION_SCHEMA_VERSION = 5`; the opening = `{ arrangements, places, scope, timezones, quote, confidence, decidedBy }`; `companyLocation`; `StoredDocument` gains `{ version: 4; document: ExtractionDocumentV4 }`), `processor/schema/shared.ts` (drop `PLACE_STRICTNESS`, `LISTING_PLACE_STRICTNESS`; add the scope schema), `processor/schema/model-output.ts` (the same opening for listings and posts; drop `impliedPlaces`), `processor/schema/post-extraction.ts`
- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` `matchable()` (`e."schemaVersion" IN (4, 5)`), `facts/rules/combine.ts` (a v5 opening is used as is; v4 goes through `translateOpening`), `facts/config/facts.config.ts` (`FACTS_VERSION` 11 → 12)
- Modify: `apps/xjobs-e2e/src/support/fake-claude/extraction.json` (the v5 shape)
- Test: `processor/schema/extraction.spec.ts`, `post-extraction.spec.ts`, `facts/rules/combine.spec.ts`

**Interfaces:**

- Consumes: `HiringScope`, `translateOpening` (Task 4).
- Produces: `scopeSchema` in `shared.ts` (zod for `HiringScope`; places without `worldwide`); `ExtractionDocument` v5; `parseStoredDocument` reading v5, v4, v3, v2, v1.

- [ ] **Step 1: Failing tests.**
  - A v5 document with `scope: {kind:'stated', places: [], quote:''}` fails the invariant.
  - `parseStoredDocument` of a v4 fixture → `version: 4`.
  - The model output accepts a listing with scope `hinted` (no listing-only restriction).
  - `combineFacts` of a v5 extraction keeps its scope unchanged.
  - The matchable postgres test admits a v4 and a v5 extraction.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** The facts entry point dispatches on `StoredDocument.version` (find where `parseStoredDocument` feeds `combineFacts`).
- [ ] **Step 4: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor/schema src/modules/facts src/modules/matcher`, expect PASS.
- [ ] **Step 5: Commit** `feat(processor): extraction schema v5 with hiring scope`.

### Task 10: Prompts, golden sets and scoring

**Files:**

- Modify: `apps/xjobs/src/modules/processor/prompts/system.prompt.ts` (the openings section, lines ~37–110), `prompts/post-system.prompt.ts` (lines ~99–115 and the openings section), `prompts/prompt.spec.ts`
- Modify: `processor/golden/score.ts`, `golden/golden.ts`, `golden/import.ts` (compare `places`, `scope.kind` and `scope.places` in place of `placeStrictness`), `golden/posts/score-posts.ts` if it reads openings
- Create: `apps/xjobs/scripts/golden-v5.ts` (a one-off: rewrites `golden/cases/*.json` and `golden/posts/cases.json` openings with `translateOpening`, and moves company places to `companyLocation`). Delete it in the same PR after running it.
- Modify: the golden cases by hand where the translation is wrong: the "hybrid or remote" lines, and listings with a 401(k)/LPA/IR35/interview clue and no stated place (now `hinted`)
- Modify: `apps/xjobs/src/modules/processor/README.md`

- [ ] **Step 1: Run the conversion script** and commit the converted cases alone (`test(golden): translate labels to the v5 opening`), so the hand fixes are a separate, reviewable diff.
- [ ] **Step 2: Hand-fix labels.** For each case, grep for `401`, `LPA`, `₹`, `INR`, `PKR`, `IR35` and `interview`, and for openings that have both an office arrangement and remote. Commit `test(golden): hint and office-place labels for v5`.
- [ ] **Step 3: Failing `prompt.spec.ts` assertions:**
  - Both prompts contain `"anywhere"`, `"stated"`, `"hinted"`, `"unstated"`, `companyLocation`, and the example `"Hybrid or remote, Paris"` with an `unstated` scope.
  - Neither contains `placeStrictness`.
  - The listing prompt contains the four hint clues (`401(k)`, `LPA`, `IR35`, `in person`).
- [ ] **Step 4: Rewrite the prompt sections** per the spec's "Extraction" rules, keeping every existing example re-expressed in the new fields. Update `score.ts`.
- [ ] **Step 5: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor`, expect PASS.
- [ ] **Step 6: Run the evals (paid, about $3 for posts):** `pnpm --filter @xjobs/xjobs processor:eval` and `pnpm --filter @xjobs/xjobs processor:eval -- --posts`. Expected: the bars hold. The posts run prints the new `EMAIL_SENDING_KEY`; record it in the PR body.
- [ ] **Step 7: Commit** `feat(processor): hiring scope and listing hints in both prompts`.
- [ ] **Step 8: PR 3.** Push and `gh pr create`. In the body:
  - Automatic sending turns off at deploy (the prompt hash changes). The owner sets the printed `EMAIL_SENDING_KEY` on the hosted engine after the checks.
  - Check: new listings show tier-3 "probably …" labels.
  - No reprocessing (spec decision 11).

---

## Self-review notes

- **Spec coverage:** extraction (Tasks 9–10), facts translation and listing place (4), tiers, confidence and reasons (5), work authorization (6), stored tier and webhooks (7), Matches sort, labels and send fit (8), profile, migration and web (1, 3), searches (2), the email switch (PR 3 body), READMEs (7, 8, 10).
- **The no-residence prompt** from the spec is not built: publishing already requires a residence (`ELIGIBILITY_REQUIRED` in `profiles.service.ts`), so no published profile can lack one. The spec line is covered by that existing rule.
- **The spec's `QUERY_SEARCH_RECIPE_VERSION` bump is not needed:** the recipe builders do not change. Only their input does, and the matchVersion bump rebuilds searches (Task 1). No `db:regenerate` either.
