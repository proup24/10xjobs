# One Job for One Role in Several Places Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fold listings that are the same role in different places into one job that lists every place with its own apply link, qualifies when any place fits, and is timed per profile by its earliest fitting place.

**Architecture:** A pure fingerprint module decides which sources are one role (block key from own-place-blanked fields, fingerprint from block-wide place words). Ingest's `linkJob` settles the item's fold component after linking, moving sources with the existing `leaveJob` path. Every job gets a `places` list; facts, prefilter and matcher read all places; the matcher stores the fitting places' times on each match, and lists and webhook gates read them.

**Tech Stack:** NestJS engine (`apps/xjobs`), Prisma Next contract + migrations (`libs/database`), Postgres SQL functions, Next.js web (`apps/web`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-same-role-other-places-design.md`

## Global Constraints

- Only `kind = 'job'` jobs fold. Post and post-role jobs never fold and their `places` is null.
- Fold rule: equal company (case and whitespace folded), title and description with place words blanked, structured salary (`salaryMin`, `salaryMax`, `salaryCurrency`, `salaryPeriod`), `workplaceType`, `employmentType`, `contractType`, `experienceLevel`. Null equals null.
- Place words: comma-separated parts of `location`, the same parts with `^Greater\s+` and `\s+(Metropolitan Area|Metroplex|Bay Area|Area)$` removed, `city`, `state`; never parts under 2 characters or `Remote`, `Hybrid`, `On-site`, `Onsite` (case-insensitive). Blanked as whole words, case-insensitive, with the whole block's set.
- Minimum description: 200 characters after whitespace folding, else the source never folds.
- No Claude call, no network and no vocabulary lookup in folding.
- Survivor: has a current extraction, then earliest `firstSeenAt`, then lowest id.
- `NORMALIZER_VERSION` 12 → 13, `FACTS_VERSION` 9 → 10, `PREFILTER_VERSION` 1 → 2, `MATCHER_VERSION` 19 → 20.
- Recency numbers are unchanged: "New" 12 hours, tabs 24 hours and 7 days, no webhook age limit.
- Four PRs, in order, each opened only after the previous one merged (never stacked). Each PR's CI must be green.
- Every migration: advance `libs/database/src/migrations/app/refs/db.json` `hash` to the new migration's `to`, keep earlier invariants and add the new ones, regenerate `libs/database/src/supabase/database.types.ts` (`XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`), and check the new objects exist after `pnpm db:reset`.

## Review Focus

- A block with one source whose location is empty: no place words; it still folds with an identical copy (strict case). Test in Task 1.
- A source whose place word also appears as an ordinary word in a different member ("Reading"): blanked in all members alike, no spurious split or merge. Test in Task 1.
- The same members linked in a different order (live ingest vs `db:renormalize`): same groups, same survivor. Test in Task 7.
- A folded copy that is re-scraped unchanged: no revive, no decision copy, processing state untouched, no new Claude call. Test in Task 7.
- A job whose places all fit a profile, or a one-place job: list position, "New" badge and webhook behave exactly as before (place times null → job times). Test in Task 5.

---

## PR 1: Fold rule and dev report (no behaviour change)

Branch `feat/role-fold-rule`.

### Task 1: The fold rule as a pure module

**Files:**

- Create: `apps/xjobs/src/modules/ingest/normalize/role-fold.ts`
- Test: `apps/xjobs/src/modules/ingest/normalize/role-fold.spec.ts`

**Interfaces:**

- Produces:
  ```ts
  export interface FoldSource {
    rawItemId: string;
    jobKey: string; // the source's own exact key
    record: NormalizedRecord; // kind 'job' only; others are not foldable
  }
  export const MIN_FOLD_TEXT = 200;
  export function ownPlaceWords(record: NormalizedRecord): string[];
  export function foldBlockKey(record: NormalizedRecord): string | null; // null: not foldable
  export function foldFingerprint(record: NormalizedRecord, words: readonly string[]): string;
  /** Components: sources sharing a jobKey, or a block and a fingerprint (block-wide words). */
  export function foldComponents(sources: readonly FoldSource[]): string[][]; // rawItemIds, each sorted, list sorted by first id
  ```
- `foldBlockKey` = sha256 (first 32 hex) over company, title with `ownPlaceWords` blanked, the four salary fields, `workplaceType`, `employmentType`, `contractType`, `experienceLevel`; each folded (lowercase, whitespace runs to one space, trimmed). Returns null when `record.kind !== 'job'`, the company is null, or the folded description is shorter than `MIN_FOLD_TEXT`.
- `foldFingerprint` = sha256 (first 32 hex) over the folded title and description with `words` blanked as `#`. Escape regex metacharacters; match whole words with Unicode-aware boundaries (`(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])`, flags `giu`); longer words first so "New York City" wins over "New York".

- [ ] **Step 1: Write the failing tests** in `role-fold.spec.ts`, with records built by a local `job(overrides)` helper over a full `NormalizedRecord`:
  - `ownPlaceWords` of `location: 'Greater Montreal Metropolitan Area'` contains `'Greater Montreal Metropolitan Area'` and `'Montreal'`; of `'Gdynia, Pomorskie, Poland'` is `['Gdynia','Pomorskie','Poland']` plus `city`/`state`; drops `'Remote'` and one-letter parts.
  - Jobgether pair: same text except `based in Kenya` / `based in Canada`, locations `Kenya` / `Canada` → same block key, one component.
  - "offices in Austin and Boston" in both texts, locations `Austin, TX` / `Boston, MA` → one component (block-wide blanking).
  - Title `Engineer – Austin` / `Engineer – Boston` with those locations → same block key.
  - Each of salaryMin, salaryCurrency, workplaceType, employmentType, contractType, experienceLevel differing → different block key, two components.
  - Texts differing by a non-place word (`Java` / `Go`) → two components.
  - Description of 199 folded characters → `foldBlockKey` null; such a source joins only by `jobKey`.
  - Two sources with the same `jobKey` but different blocks → one component.
  - `foldComponents` is order-independent: shuffled input gives the same output.
  - "Reading" as a city of one member and as a word ("Reading code") in both texts → still one component.

- [ ] **Step 2: Run and see them fail**
      Run: `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/ingest/normalize/role-fold.spec.ts`
      Expected: FAIL, module not found.

- [ ] **Step 3: Implement `role-fold.ts`** with the signatures above. `foldComponents` is a union-find: union by `jobKey`; per block key, compute the union of members' `ownPlaceWords`, then union members with equal `foldFingerprint`.

- [ ] **Step 4: Run and see them pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit**
      `git commit -m "feat(ingest): fold rule for one role in several places"`

### Task 2: `db:role-folds` read-only report

**Files:**

- Create: `apps/xjobs/src/scripts/role-folds.ts`, `apps/xjobs/src/scripts/role-folds/logic.ts`
- Test: `apps/xjobs/src/scripts/role-folds/logic.spec.ts`
- Modify: `apps/xjobs/package.json` (script `db:role-folds`, same `tsx` form as `db:analyze`), root `CLAUDE.md` Commands list.

**Interfaces:**

- Consumes: `foldComponents`, `foldBlockKey` (Task 1).
- Produces: `export function foldReport(sources: FoldSource[], meta: Map<string, { jobId: string; location: string | null }>): FoldReport` with `{ sources, jobsNow, jobsAfter, groups, largest: {company,title,size}[], stillSplit: {company,title,variants,diffSample:string}[] }`; `diffSample` lists up to 20 words only in one text of the first two variants.

- [ ] **Step 1: Failing test:** two-job fixture folds (jobsNow 2, jobsAfter 1, groups 1); a same-title pair with a `Java`/`Go` difference appears in `stillSplit` with `diffSample` containing `Java` and `Go`.
- [ ] **Step 2: Run, see it fail** (`npx vitest run --config apps/xjobs/vitest.config.mts src/scripts/role-folds`).
- [ ] **Step 3: Implement** `foldReport` and the CLI: `--days <n>` (default 14) reads active `kind = 'job'` jobs first seen in the window, their sources and current normalized records; refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1` (copy the guard from `db:place-coverage`); prints the report.
- [ ] **Step 4: Run, see it pass.** Then run it on dev: `XJOBS_ALLOW_REMOTE_DB=1 pnpm --filter @xjobs/xjobs db:role-folds -- --days 14`. Expected near the spec table: about 5,800 listings → about 5,140 jobs. Paste the output in the PR body.
- [ ] **Step 5: Commit** `git commit -m "feat(scripts): db:role-folds report"`, push, open PR 1.

---

## PR 2: Places list, facts, prefilter and per-profile place times (no folding yet)

Branch `feat/job-places`, from `main` after PR 1 merged. With no folding, most jobs have one place and behave as today; jobs already joined by apply link (LinkedIn + Indeed) get all their places.

### Task 3: `places` column on normalized jobs

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (`NormalizedJob.places Jsonb?`), new migration under `libs/database/src/migrations/app/`, `refs/db.json`, `database.types.ts`
- Modify: `apps/xjobs/src/modules/ingest/normalize/merge.ts`, `apps/xjobs/src/modules/ingest/repositories/jobs.writer.ts` (`remerge`)
- Test: `apps/xjobs/src/modules/ingest/normalize/merge.spec.ts`

**Interfaces:**

- Produces, in `merge.ts`:

  ```ts
  export interface PlaceEntry {
    rawItemId: string;
    channel: Channel;
    location: string | null;
    city: string | null;
    state: string | null;
    countryCode: string | null;
    regionCode: string | null;
    geoId: string | null;
    applyUrl: string | null;
    postingUrl: string;
    closed: boolean;
    postedAt: string | null; // ISO, the source record's postedAt
    firstSeenAt: string; // ISO, the raw item's firstSeenAt
  }
  // MergedJob gains: places: PlaceEntry[] | null  (null when the merged record is not kind 'job')
  ```

  `MergeSource` gains `firstSeenAt: Date` (the raw item's). Order: `firstSeenAt` ascending, then `rawItemId`. Trial sources are left out when a harvestapi source is present (`boardSources`).

- [ ] **Step 1: Failing tests** in `merge.spec.ts`: two sources (LinkedIn Kenya, Indeed Canada) → `places` has two entries in first-seen order with their own `applyUrl`; a post merge → `places` null; a trial source next to a harvestapi one → left out.
- [ ] **Step 2: Run, see it fail** (`npx vitest run --config apps/xjobs/vitest.config.mts src/modules/ingest/normalize/merge.spec.ts`).
- [ ] **Step 3: Implement** in `mergeSources`; `remerge` passes `firstSeenAt` from `RawItem` and writes `places`. Contract column + migration (`db:migration:plan`), ref hash, types.
- [ ] **Step 4: Run, see it pass**; `pnpm db:reset`, then `SELECT places FROM normalized_jobs LIMIT 1` works.
- [ ] **Step 5: Commit** `git commit -m "feat(ingest): places list on every listing job"`

### Task 4: Facts and prefilter read every place

**Files:**

- Modify: `apps/xjobs/src/modules/facts/rules/listing.ts`, `apps/xjobs/src/modules/facts/rules/combine.ts`, `apps/xjobs/src/modules/facts/schema/facts.ts`, `apps/xjobs/src/modules/facts/repositories/facts.repository.ts` (`loadInputs` reads `places`), `apps/xjobs/src/modules/facts/config/facts.config.ts` (`FACTS_VERSION = 10`)
- Modify: `apps/xjobs/src/modules/prefilter/rules/check.ts`, its repository's job read, `apps/xjobs/src/modules/prefilter/config/prefilter.config.ts` (`PREFILTER_VERSION = 2`)
- Test: `combine.spec.ts`, `listing.spec.ts`, `check.spec.ts`

**Interfaces:**

- `ListingRow` gains `places: PlaceEntry[] | null`. `ListingFacts.place` is replaced by `places: ResolvedPlace[]` (one per entry that resolves, deduplicated; from `[row]` when `places` is null) and gains `listingPlaces: { rawItemId: string; place: ResolvedPlace | null }[]`.
- The facts document gains `listingPlaces` (same shape), so the matcher knows each place's source.
- `export function samePlace(a: Place, b: Place): boolean` in `combine.ts`: same kind and same country code, city id (else folded name and country) or region code.
- `PrefilterJob.countryCodes: string[]` replaces `countryCode` (from `places`, else `[countryCode]`, nulls dropped); skip only when every code fails demand; `SkipReason.country` is the first code.

- [ ] **Step 1: Failing tests:**
  - `combine.spec.ts`: listing places Kenya + Canada, a silent description, `onsite` → one opening with both places; `remote` → scope `stated` with both; one listing place `worldwide` → scope `anywhere`.
  - Described remote opening with scope `stated` [Kenya] (from "based in Kenya") and listing places Kenya + Canada → scope places Kenya + Canada; described office places [Lisbon] with listing places Kenya + Canada → unchanged (Lisbon isn't a listing place).
  - One listing place: every existing combine test passes unchanged.
  - `check.spec.ts`: hybrid job with codes `['DE','MA']`, demand `MA` → process; codes `['DE','FR']`, demand `MA` → skip with `country: 'DE'`.
- [ ] **Step 2: Run, see them fail** (`npx vitest run --config apps/xjobs/vitest.config.mts src/modules/facts src/modules/prefilter`).
- [ ] **Step 3: Implement.** `combineOpenings` uses `places` wherever it used `place`. When `places.length > 1`, a described scope place or office place for which `samePlace` holds with any listing place is replaced by all of `places` (deduplicated by `samePlace`), and the quote gains `listingQuote(locationText)`.
- [ ] **Step 4: Run, see them pass**, plus `npx nx test xjobs`.
- [ ] **Step 5: Commit** `git commit -m "feat(facts): read every place of a listing job"`

### Task 5: Matcher stores the fitting places' times

**Files:**

- Modify: contract `JobMatch` (`fitSources Uuid[]?`, `placePostedAt TimestamptzJsDate(3)?`, `placeFirstSeenAt TimestamptzJsDate(3)?`), new migration, ref, types
- Create: `apps/xjobs/src/modules/matcher/rules/fit-places.ts`, test `fit-places.spec.ts`
- Modify: `apps/xjobs/src/modules/matcher/services/matcher.service.ts`, `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (`loadCandidate` reads `places`, `upsertMatches` writes the three columns), `apps/xjobs/src/modules/matcher/config/matcher.config.ts` (`MATCHER_VERSION = 20`)

**Interfaces:**

- Produces:
  ```ts
  export interface PlaceTimes {
    fitSources: string[];
    placePostedAt: Date | null;
    placeFirstSeenAt: Date;
  }
  /** Null when the job has fewer than two places or when no listing place fits ('yes') any of the profile's locations for the opening's arrangements. */
  export function fitPlaces(listingPlaces: { rawItemId: string; place: Place | null }[], entries: PlaceEntry[], profile: MatchProfile, idx: PlaceIndex, arrangements: LocationArrangement[]): PlaceTimes | null;
  ```
  `placePostedAt` = earliest non-null `postedAt` among fitting entries; `placeFirstSeenAt` = earliest `firstSeenAt` among them.
- `StoredMatch` gains `fitSources: string[] | null`, `placePostedAt: Date | null`, `placeFirstSeenAt: Date | null`, computed only for `qualified` and `review` outcomes.

- [ ] **Step 1: Failing tests** in `fit-places.spec.ts`: entries US (posted 3 weeks ago) + Canada (posted today) and a Canada-only profile → `fitSources` [canada id], `placePostedAt` today; a US+Canada profile → posted 3 weeks ago; a one-entry job → null; a profile matching only through `anywhere` → null.
- [ ] **Step 2: Run, see it fail** (`npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher`).
- [ ] **Step 3: Implement** with `overlaps` from `rules/places.ts`; the service sets the fields; the repository writes and updates them in the upsert.
- [ ] **Step 4: Run, see it pass**; matcher Postgres spec: a qualified row stores the three columns.
- [ ] **Step 5: Commit** `git commit -m "feat(matcher): store the fitting places' times per match"`

### Task 6: Lists, "New" and webhook gates read the place times; webhook payload lists places

**Files:**

- New migration replacing `match_list_keys` (and any list function computing `posted` for board and Indeed jobs), `job_switch_first_seen`, `profile_job_may_act`, `webhook_enqueue_match`; copy each from its latest definition (`20261213T0048_stack_missing` for the list functions, `20261130T0918_channel_switch_gates` for the gates, the latest file defining `webhook_enqueue_match`) and change only what follows
- Modify: `apps/xjobs/src/modules/webhooks/payload/build.ts`, `apps/xjobs/src/modules/webhooks/repositories/webhooks.repository.ts`, `apps/xjobs/src/modules/webhooks/README.md`
- Modify: `apps/web/src/lib/matches/freshness.ts` only if the list rows' `postedAt` doesn't already drive "New" (it does today through the row's `postedAt`; then no change)
- Test: `libs/db-tests` (the `db:test` suite) cases, `apps/xjobs/src/modules/webhooks/payload/build.spec.ts`

**Changes:**

- Lists: per job, `posted` = min over the job's listed match rows (honouring the profile filter) of `COALESCE(m."placePostedAt", effective_posted_at(j…))`.
- `job_switch_first_seen(p_job uuid, p_switch text, p_sources uuid[] DEFAULT NULL)`: when `p_sources` is not null, only those raw items count. `profile_job_may_act(p_profile, p_job, p_sources uuid[] DEFAULT NULL)` passes it through. Keep the old two-argument call sites working.
- `webhook_enqueue_match`: `profile_job_may_act(m."profileId", m."jobId", m."fitSources")` and `COALESCE(m."placeFirstSeenAt", j."firstSeenAt")` in both "first seen since" tests.
- Payload: `places: { location, applyUrl, postingUrl, closed }[]` from `j.places`; top-level `applyUrl`/`postingUrl` from the earliest-posted entry in `m."fitSources"` when present, else as today.

- [ ] **Step 1: Failing tests:** a db test where a job's US place was first seen before the webhook was enabled and its Canada place after it → a Canada-only profile's qualified match gets a delivery, a US-only profile's doesn't; a list test where the Canada-only profile's 24h count includes the job and the US profile's doesn't; a payload test showing `places` and the fitting `applyUrl`.
- [ ] **Step 2: Run, see them fail** (`pnpm db:test`, `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/webhooks`).
- [ ] **Step 3: Implement** the migration (ref hash, invariant names for the replaced functions, types) and the payload.
- [ ] **Step 4: Run, see them pass**; a one-place job's list row and delivery are unchanged (existing db tests green).
- [ ] **Step 5: Commit** `git commit -m "feat: lists and webhooks time a job by the place that fits"`. Push, open PR 2. Rollout in the PR body: after deploy, facts rebuild by themselves (`FACTS_VERSION`), then `db:recheck-skips` for the prefilter bump.

---

## PR 3: Folding

Branch `feat/role-fold`, from `main` after PR 2 merged.

### Task 7: Fold components in ingest

**Files:**

- Modify: contract `NormalizedVersion.foldBlockKey String?` with index, `NormalizedJob.mergeReason String?` (check `IN ('fold')`), `processingReason` check gains `'folded'`; migration, ref, types
- Create: `apps/xjobs/src/modules/ingest/repositories/fold.writer.ts`
- Modify: `apps/xjobs/src/modules/ingest/repositories/jobs.writer.ts` (`linkJob`, `normalizedVersion` writes `foldBlockKey`), `apps/xjobs/src/modules/ingest/normalize/record.ts` (`NORMALIZER_VERSION = 13` with its comment line), `apps/xjobs/src/modules/ingest/services/renormalize.service.ts` if it bypasses `linkJob`, `apps/xjobs/src/modules/ingest/README.md` (new "Same role, other places" section and the version line)
- Test: `apps/xjobs/src/modules/ingest/repositories/fold.postgres.spec.ts` (uses `INGEST_TEST_DATABASE_URL` like the other ingest Postgres specs)

**Interfaces:**

- Consumes: `foldBlockKey`, `foldComponents` (Task 1), `leaveJob`, `remerge`, `copyDecisionsBack`, `copyViewsBack` (export them from `jobs.writer.ts` for `fold.writer.ts`).
- Produces: `export async function settleFold(tx: DatabaseTransaction, rawItemId: string, observedAt: Date): Promise<{ jobId: string }>`, called at the end of `linkJob` for `kind = 'job'` items; it returns the job the item ends on, which `linkJob` reports.

**Algorithm of `settleFold`:**

1. Lock (advisory, `hashtextextended('fold:' || blockKey, 0)`) every block key involved, in sorted order.
2. Gather the component's sources: the item's block's sources (current versions with that `foldBlockKey`, linked, on non-merged jobs or on fold-merged jobs), plus every source currently on the same jobs as those, transitively (cap 500 sources; past the cap, skip folding and log).
3. `foldComponents` over them.
   - Each source's `jobKey` passed to `foldComponents` must be the key of the job the source is linked to (`normalized_jobs."jobKey"`), not the version's own `jobKey`: `linkJob` joins by twin and effective keys, so sources already on one job can carry different version keys, and using those would split them.
   - Past the 500-source cap, skip folding entirely; never fold a partial block.
4. For each component: survivor = among active jobs holding its sources, the one with a current extraction, then earliest `firstSeenAt`, then lowest id; with none active, the own-key job of the component's earliest source (revived if `merged`, as `linkJob` does today). Move every other source of the component into the survivor with `leaveJob`; a job emptied this way gets `mergeReason = 'fold'`.
5. A source on the survivor that is not in its component leaves for its own-key job (created, or revived with `copyDecisionsBack`/`copyViewsBack`); that job is `pending` with reason `new`.
6. `remerge` each touched job. When the survivor's `places` changed and its `processingStatus` is `skipped`, set it `pending` with reason `folded`.

- `linkJob`: when the job found by key is `merged` with `mergeReason = 'fold'` and the item's component still contains a source on that job's `mergedIntoId` root, link straight to that root (no revive, no copy back, no processing change).

- [ ] **Step 1: Failing Postgres tests** in `fold.postgres.spec.ts`:
  - Kenya then Canada copies → one active job with two sources and two `places`; the Canada job is `merged`, `mergeReason = 'fold'`.
  - Canada then Kenya (reverse order) → the same grouping; the survivor is the earliest-first-seen copy when neither has an extraction.
  - The survivor is the copy with a current extraction even when it was first seen later.
  - Re-linking the folded Canada item unchanged → no new jobs, its merged job stays merged, `job_decisions` row counts unchanged, survivor `processingStatus` unchanged.
  - The Canada copy's text changes to say `Go` instead of `Java` → it leaves for its own job, revived with a copy of the decisions, `processingStatus = 'pending'`, reason `new`.
  - The survivor's own source changes → it leaves; the survivor id keeps the other copies, its extraction and its `job_matches` rows.
  - A user's `applied` on the Canada copy and `dismissed`/`salary` on Kenya → `applied` on the survivor.
  - A prefilter-`skipped` survivor gaining a place → `pending`, reason `folded`.
  - `db:renormalize` over the same raw items gives the same jobs as live ingest.
- [ ] **Step 2: Run, see them fail** (`INGEST_TEST_DATABASE_URL=… npx vitest run --config apps/xjobs/vitest.config.mts src/modules/ingest/repositories/fold.postgres.spec.ts`).
- [ ] **Step 3: Implement** the migration, `foldBlockKey` on normalized versions, `settleFold`, the `linkJob` change, the version bump and the README.
- [ ] **Step 4: Run, see them pass**, plus `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/ingest src/modules/segments`.
- [ ] **Step 5: Commit** `git commit -m "feat(ingest): fold one role posted in several places into one job"`

### Task 8: Location dismissals step aside for an unseen fitting place

**Files:**

- Modify: contract `JobDecision.placeSources Uuid[]?` + trigger function `job_decisions_place_sources()` (BEFORE INSERT OR UPDATE OF status, reason: sets `placeSources` to the job's current source raw item ids); new migration, ref, types
- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (`upsertMatches`)
- Test: matcher Postgres spec, `pnpm db:test` for the trigger

**Interfaces:**

- SQL `public.drop_unseen_location_dismissal(p_match uuid) RETURNS boolean`: for a `qualified` match with `fitSources`, deletes the user's `dismissed` / `location` decision on the job when any fit source is not in `placeSources` (or, with `placeSources` null, was linked after `decidedAt`); returns whether it deleted. `upsertMatches` calls it for every qualified row before the email and webhook calls.

- [ ] **Step 1: Failing tests:** dismissed `location` on a Kenya-only job; Canada folds in; a Canada-fitting profile is qualified → decision gone. Same with reason `salary` → decision stays. A Kenya-fitting profile → decision stays (no unseen fitting source). The trigger fills `placeSources` on insert.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Commit** `git commit -m "feat(matcher): a location dismissal steps aside for an unseen fitting place"`. Push, open PR 3. Rollout in the PR body: deploy, `db:renormalize`, `db:recheck-skips`, then `db:role-folds -- --days 14` and the match-row counts from the spec table, compared.

---

## PR 4: Web

Branch `feat/web-job-places`, from `main` after PR 3 merged.

### Task 9: Postings list with apply links, "+N places" on cards

**Files:**

- New migration replacing `job_postings` (latest definition) to add `applyUrl`, `closed` and `fits boolean` (the posting's raw item is in `fitSources` of one of the caller's matches on the job), ordered fitting first; ref, types
- Modify: `apps/web/src/lib/matches/postings.ts`, `apps/web/src/components/matches/job-postings.tsx`, the Matches card component that shows the location (find it from `components/matches/match-card*`), the applications view's postings use
- Test: `apps/web/src/lib/matches/postings.spec.ts`, the components' specs

- [ ] **Step 1: Failing tests:** postings with `fits` sort first; each row links its `applyUrl` ("Apply" text) else its posting link; a closed posting shows a "Closed" badge; a card with three places reads `Canada +2 places` where Canada is the first fitting place.
- [ ] **Step 2: Run, see them fail** (`npx nx test web`).
- [ ] **Step 3: Implement** from `components/ui` and theme tokens only (`apps/web/DESIGN.md`).
- [ ] **Step 4: Run, see them pass**; check at 360px wide with the `run` skill.
- [ ] **Step 5: Commit** `git commit -m "feat(web): every place of a job with its own apply link"`. Push, open PR 4.
