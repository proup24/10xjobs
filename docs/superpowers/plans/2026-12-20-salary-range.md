# Salary Range and Currency Handling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A profile holds an optional salary range (minimum, maximum, both or neither); the matcher rejects jobs whose average pay falls more than 10% outside it, ignores exchange rates older than 7 days, and a bare "$" outside the US can't cause a sure rejection.

**Architecture:** One new nullable column `profiles.salaryMax` (migration with grants and both profile-creation functions replaced). The existing matcher `salary` rule checks both edges against the job's average pay. `RatesRepository.all()` drops rates older than 7 days. The facts step marks a description salary unsure on the bare-"$" condition. `db:rematch` gains `--days <n>` for the 7-day rematch in the last phase.

**Tech Stack:** Prisma Next contract + `@prisma/orm-postgres/migration`, NestJS engine, Next.js web (zod, `components/ui`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-20-salary-range-design.md`

**Linear ticket:** none (this project uses no ticket tracker).

## Global Constraints

- `SALARY_MARGIN` stays `0.1`. Job pay is `(min + max) / 2` when both are stated, else the one stated.
- `unknown` band: 90–100% of the minimum, 100–110% of the maximum; inside the range passes.
- A job with no salary, no amount, amount ≤ 0, no currency, or pay that can't be converted is `unknown`, never `fail`.
- Rates older than 7 days (`exchange_rates."fetchedAt"`) are treated as missing.
- Bare "$" rule applies only to a **description** salary read as `USD`, whose quote has `$`and no currency marker, on a job whose openings name ≥ 1 place and none in the US. Jobs naming no place keep`sure`.
- `MATCHER_VERSION` 21 → 22 (PR 1). `FACTS_VERSION` 15 → 16 (PR 2).
- Migrations: advance `libs/database/src/migrations/app/refs/db.json`'s hash and re-add every earlier invariant; regenerate `libs/database/src/supabase/database.types.ts` (CI diffs it).
- Web UI only from `components/ui` and theme tokens (`apps/web/DESIGN.md`).
- Two PRs to `main`, the second opened only after the first merges (no stacked PRs). Work from a worktree, never `git switch` the main checkout.

## Review Focus

1. **A profile with only a maximum** (no minimum): the form saves it, the DB accepts it, the matcher checks only the high edge, the review line reads "At most …". Pinned in Tasks 1, 3, 5.
2. **Maximum below minimum** typed in the form: refused with a field error before save; the DB check refuses it too. Pinned in Tasks 1, 5.
3. **A job stating only `max` or only `min`**: the stated figure is the average, not halved with null. Pinned in Task 3.
4. **Rates table entirely stale** (refresh failing for a week): every cross-currency salary check is `unknown`, same-currency checks still decide, and the worker warns. Pinned in Task 4.
5. **"$" with a marker elsewhere in the quote** ("US$120k", "$120k CAD", "120,000 USD ($)"): stays `sure`. Pinned in Task 7.

---

## PR 1: salary range, rates age, rematch window

Branch: `feat/salary-range` from `origin/main`.

### Task 1: `profiles.salaryMax` migration

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (model `Profile`, ~line 556 and checks ~line 600)
- Create: `libs/database/src/migrations/app/<timestamp>_salary_range/{migration.ts,migration.json,ops.json}` via `pnpm --filter @xjobs/database db:migration:plan`
- Modify: `libs/database/src/migrations/app/refs/db.json`
- Modify: `libs/database/src/supabase/database.types.ts` (regenerated)
- Test: `apps/db-tests/src/vocab-codes.db.spec.ts` (column lists at ~line 106), new `apps/db-tests/src/salary-range.db.spec.ts`

**Interfaces:**

- Produces: column `profiles."salaryMax" int4 NULL`; `create_profile_from_setup(p_profile jsonb, p_skills jsonb)` and `create_profile_from_draft(...)` read `p_profile ->> 'salaryMax'` (omitted key = null).

- [ ] **Step 1: Write the failing db tests** in `salary-range.db.spec.ts` (follow `vocab-codes.db.spec.ts` setup):
  - `accepts a maximum only`: insert profile with `salaryMin: null, salaryMax: 150000, salaryCurrency: 'EUR', salaryPeriod: 'year'` → succeeds.
  - `refuses a maximum below the minimum`: `salaryMin: 100000, salaryMax: 90000` → error names `profiles_salary_max_at_least_min`.
  - `refuses amounts without currency and period`: `salaryMax: 150000, salaryCurrency: null` → error names `profiles_salary_range_all_or_none`.
  - `refuses currency without an amount`: both amounts null, `salaryCurrency: 'EUR'` → same check.
  - `create_profile_from_setup stores salaryMax`: call with `salaryMax: 150000` in `p_profile` → row has 150000; omitted → null.
  - `authenticated may update salaryMax`: as the owning user, `update profiles set "salaryMax" = 120000` → succeeds.
- [ ] **Step 2: Run** `npx nx test db-tests -- salary-range` → FAIL (column missing).
- [ ] **Step 3: Contract.** Add `salaryMax Int?` after `salaryMin`, comment `// Salary range: at least one amount, with currency and period; or nothing.` Replace `profiles_salary_all_or_none` with `profiles_salary_range_all_or_none`: `("salaryCurrency" IS NULL) = ("salaryMin" IS NULL AND "salaryMax" IS NULL) AND ("salaryPeriod" IS NULL) = ("salaryCurrency" IS NULL)`. Add `profiles_salary_max_positive` (`"salaryMax" > 0`) and `profiles_salary_max_at_least_min` (`"salaryMin" IS NULL OR "salaryMax" IS NULL OR "salaryMax" >= "salaryMin"`).
- [ ] **Step 4: Plan the migration**, then add two `rawSql` ops after the planned ones, modelled on `20261204T0319_posting_language_preference/migration.ts`:
  - `grants.profiles_salary_max` (invariant `profile-salary-max-grants`): `GRANT INSERT ("salaryMax")` and `GRANT UPDATE ("salaryMax")` on `public.profiles` to `authenticated`.
  - `functions.create_profile_salary_max` (invariant `create-profile-salary-max`): replace both functions with their latest definitions from `20261212T0449_stack_profile_skills/migration.ts`, adding `"salaryMax"` to the column list and `(p_profile ->> 'salaryMax')::int` to the values, same `SECURITY INVOKER`, empty `search_path` and grants. Copy the NOTE header about re-adding invariants.
  - No trigger change: `bump_profile_match_version` bumps on every column not excluded, so `salaryMax` bumps by default.
- [ ] **Step 5: Advance `refs/db.json`** (new hash, every earlier invariant plus the two new ones), `pnpm db:migrate` locally, regenerate `database.types.ts`, update the column lists in `vocab-codes.db.spec.ts`.
- [ ] **Step 6: Run** `npx nx test db-tests` → PASS.
- [ ] **Step 7: Commit** `feat(database): profiles.salaryMax for a salary range`.

### Task 2: engine profile read shape

**Files:**

- Modify: `apps/xjobs/src/modules/users/types/place.types.ts:22-23`, `apps/xjobs/src/modules/users/types/profile.types.ts:35,72-74`, `apps/xjobs/src/modules/users/services/profiles.service.ts:63-95`, `apps/xjobs/src/modules/users/dto/profile.dto.ts:21-34`, `apps/xjobs/src/modules/users/testing/fakes.ts`
- Test: the existing `profiles.service` spec

**Interfaces:**

- Produces: `type Salary = { min: number | null; max: number | null; currency: string; period: SalaryPeriod }`; the API's `salary` is null exactly when currency is null.

- [ ] **Step 1: Failing test** `maps a maximum-only profile to { min: null, max: 150000, currency: 'EUR', period: 'year' }`, and `maps a minimum-only profile with max: null`.
- [ ] **Step 2: Run** `npx nx test xjobs -- profiles.service` → FAIL.
- [ ] **Step 3: Implement** the type, the service mapping (`salary` built when `salaryCurrency !== null && salaryPeriod !== null`), and `SalaryDto` (`min` and `max` both `@ApiProperty({ nullable: true, minimum: 1, maximum: MAX_SALARY })`). Update the comment "All three or none" to name the new check.
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(users): salary range in the profile API`.

### Task 3: matcher `salary` rule checks both edges

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/salary.ts` (`checkSalary`), `rules/types.ts` (`MatchProfile`), `rules/fixtures.testing.ts`, `repositories/matcher.repository.ts:344-346`, `config/matcher.config.ts` (`MATCHER_VERSION = 22`), `apps/xjobs/src/modules/matcher/README.md` (Salary paragraph)
- Test: `apps/xjobs/src/modules/matcher/rules/salary.spec.ts`

**Interfaces:**

- Consumes: `profiles.salaryMax` (Task 1).
- Produces: `MatchProfile.salaryMax: number | null`; check `profileValue: { min: number | null; max: number | null; currency; period } | null`; `detail: { average: number; converted: number }` (average in the job's currency and period, converted rounded in the profile's).

- [ ] **Step 1: Failing tests** in `salary.spec.ts` (rates USD 1, EUR 0.9; profile USD/year unless stated):
  - `passes when no range is set` → `pass`, reason `you set no salary range`.
  - `uses the midpoint`: min 100000, job 60000–100000 → average 80000 < 90000 → `fail`, reason contains `more than 10% below your minimum`.
  - `uses a lone max or a lone min as the average`: job `{min: null, max: 95000}` with min 100000 → `unknown` (95000 in 90000–100000); job `{min: 95000, max: null}` → same.
  - `max only: fails above 110%`: salaryMin null, salaryMax 150000, job 170000–190000 (avg 180000) → `fail`, reason contains `more than 10% above your maximum 150000 USD per year`.
  - `max only: unknown between 100% and 110%`: job 160000 → `unknown`.
  - `inside the range passes`: min 100000, max 150000, job 120000 → `pass`; job exactly 100000 and exactly 150000 → `pass`.
  - `shows the original pay when converting`: profile EUR/year min 100000, job USD 50/hour (avg 50) → reason contains `(50 USD per hour on average)` and `detail.average === 50`.
  - `unsure salary fail rests on salary`: job far below, confidence `unsure` → `fail` with `unsure: true`, `unsureField: 'salary'`.
  - Existing `unknown` cases (no salary, no amount, ≤ 0, no currency, no rate) keep passing with `salaryMax` set too.
- [ ] **Step 2: Run** `npx nx test xjobs -- salary.spec` → FAIL.
- [ ] **Step 3: Implement** `checkSalary(facts, profile, rates): Check` per the spec's rule list 1–8. Nothing to check when both amounts are null or currency/period is null. Reason wording: `job pays about <rounded> on average, ...` with ` (<average> <jobCurrency> per <jobPeriod> on average)` inserted after the converted amount only when currency or period differs.
- [ ] **Step 4: Load `salaryMax`** in `matcher.repository.ts` next to `salaryMin`; add `salaryMax: null` to both fixtures in `fixtures.testing.ts` and the other `MatchProfile` literals the typecheck flags.
- [ ] **Step 5: Bump** `MATCHER_VERSION` to 22; rewrite the README **Salary** paragraph to the new rule.
- [ ] **Step 6: Run** `npx nx test xjobs -- matcher` and `npx nx typecheck xjobs` → PASS.
- [ ] **Step 7: Commit** `feat(matcher): salary range on the job's average pay`.

### Task 4: rates older than 7 days are not used

**Files:**

- Modify: `apps/xjobs/src/modules/rates/config/rates.config.ts`, `rates.repository.ts` (`all`), `rates.service.ts` (`refresh` catch)
- Test: `apps/xjobs/src/modules/rates/rates.postgres.spec.ts`, `rates.service.spec.ts`

**Interfaces:**

- Produces: `export const RATES_MAX_AGE_DAYS = 7;` `RatesRepository.all()` returns only rows with `"fetchedAt" > now() - RATES_MAX_AGE_DAYS days`. `hasRates()` therefore returns false on a fully stale table, so `ensureRates` refreshes at start.

- [ ] **Step 1: Failing tests**:
  - postgres: `all() leaves out rates fetched more than 7 days ago` (insert EUR at now − 8 days, USD now → map has only USD).
  - service: `warns when a failed refresh leaves no rate newer than 7 days` (fetch rejects, repo `all()` returns empty map → `logger.warn` called with a message containing `no exchange rate is newer than 7 days`).
- [ ] **Step 2: Run** `npx nx test xjobs -- rates` → FAIL.
- [ ] **Step 3: Implement** the filter in SQL (`make_interval(days => ${RATES_MAX_AGE_DAYS}::int)`) and, in `refresh`'s catch, after the existing warn: `if ((await this.repo.all()).size === 0) this.logger.warn('Rates refresh failed and no exchange rate is newer than 7 days: salary checks across currencies stay unknown')`.
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(rates): ignore rates older than 7 days`.

### Task 5: web form "Add a salary range"

**Files:**

- Modify: `apps/web/src/lib/setup/answers.ts:257-266` (`salary` shape + `termsSchema` refine), `apps/web/src/lib/setup/mapping.ts:121-123,225-250`, `apps/web/src/components/setup/salary-fields.tsx`, `apps/web/src/components/setup/terms-form.tsx:198-310`, `apps/web/src/components/setup/review.tsx:44-55,213-214`
- Test: `apps/web/src/lib/setup/mapping.spec.ts`, `apps/web/src/components/setup/terms-form.spec.tsx`, `apps/web/src/components/setup/review.spec.tsx`

**Interfaces:**

- Consumes: `profiles.salaryMax` and the creation functions (Task 1).
- Produces: `TermsAnswers['salary']: { min: number | null; max: number | null; currency: string; period: 'hour'|'day'|'month'|'year' } | null`; `SalaryDraft = { min: string; max: string; currency: string | null; period: SalaryPeriod | null } | null`; `termsColumns` writes `salaryMax`.

- [ ] **Step 1: Failing tests**:
  - mapping: `termsColumns writes salaryMax`; `fromProfile reads a maximum-only row as { min: null, max: 150000, ... }`.
  - terms-form: button reads `Add a salary range`; opened with only Maximum `150000`, EUR, year → `onSave` gets `salary: { min: null, max: 150000, currency: 'EUR', period: 'year' }`; both amounts empty → error `Enter a minimum, a maximum or both` on `salary.min`; min 100000 and max 90000 → error `The maximum can't be below the minimum` on `salary.max`; remove button `Remove salary range`.
  - review: term `Salary range` with values `At least €100,000 per year`, `At most €150,000 per year`, `€100,000–€150,000 per year`, and `No range` when null.
- [ ] **Step 2: Run** `npx nx test web -- setup` → FAIL.
- [ ] **Step 3: Implement.** zod: `min` and `max` each `.number().int('Use a whole amount').positive('Use an amount above 0').nullable()`, refine at least one and `max >= min`. `SalaryFields`: label `Salary range`, two amount inputs `Minimum` and `Maximum` (each optional), hint under Maximum `Jobs paying well above this are left out. Leave it empty for no limit.`, then currency and period as today. `terms-form` maps empty strings to null. `review.tsx` formats with the existing `formatSalary` logic per amount.
- [ ] **Step 4: Run** `npx nx test web` and `npx nx typecheck web` → PASS.
- [ ] **Step 5: Commit** `feat(web): salary range in Location and terms`.

### Task 6: `db:rematch -- --days <n>`

**Files:**

- Modify: `apps/xjobs/src/scripts/rematch-args.ts`, `apps/xjobs/src/scripts/rematch-jobs.ts`, `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (`listMatchableJobs`), `CLAUDE.md` (the `db:rematch` command line)
- Test: `apps/xjobs/src/scripts/rematch-jobs.spec.ts`, `matcher.postgres.spec.ts`

**Interfaces:**

- Produces: `RematchSelector = { all: true } | { days: number } | { jobIds: string[] }`; `listMatchableJobs(sinceDays?: number): Promise<string[]>` (adds `AND j."firstSeenAt" > now() - make_interval(days => n)`).

- [ ] **Step 1: Failing tests**: `parses --days 7 to { days: 7 }`; `refuses --days 0, --days 31 and --days abc` (1–30, the backfill window); `refuses --days with --all or --job`; postgres `listMatchableJobs(7) leaves out a matchable job first seen 8 days ago`.
- [ ] **Step 2: Run** `npx nx test xjobs -- rematch matcher.postgres` → FAIL.
- [ ] **Step 3: Implement**; usage becomes `usage: db:rematch -- --all | --days <n> | --job <id> [--job <id> ...]`. CLAUDE.md line: add `--days <n>` (matchable jobs first seen in the last n days, 1–30).
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(scripts): db:rematch --days`.

### Task 7 (PR 1 close): verify and open the PR

- [ ] Run `npx nx affected -t lint test build typecheck` → all green.
- [ ] `git push -u origin feat/salary-range`, `gh pr create` to `main`, body with the rollout checks from Phase 3 (part A).

---

## PR 2: bare "$" marks the salary unsure

Branch: `feat/salary-dollar-unsure` from `origin/main` **after PR 1 merges**.

### Task 8: bare-"$" rule in facts

**Files:**

- Create: `apps/xjobs/src/modules/facts/rules/dollar.ts`
- Modify: `apps/xjobs/src/modules/facts/rules/combine.ts` (`combineSalary` call in `combineFacts`, ~line 624), `apps/xjobs/src/modules/facts/config/facts.config.ts` (`FACTS_VERSION = 16`)
- Test: `apps/xjobs/src/modules/facts/rules/dollar.spec.ts`, `combine.spec.ts`

**Interfaces:**

- Produces: `hasBareDollar(quote: string): boolean`; `namesPlaceOutsideUsOnly(openings: FactOpening[]): boolean` (true when the openings' `places` plus `scope.places` hold ≥ 1 place and none is `{kind:'country', code:'US'}` or a city with `countryCode: 'US'`, codes compared upper-cased).

- [ ] **Step 1: Failing tests** in `dollar.spec.ts`:
  - `hasBareDollar`: true for `"$120k–$150k"`, `"$50/hr"`; false for `"US$120k"`, `"C$120k"`, `"CA$ 90,000"`, `"A$100k"`, `"AU$"`, `"NZ$"`, `"S$"`, `"HK$"`, `"MX$"`, `"$120k CAD"`, `"120,000 USD ($)"`, `"€70k"`, `""`.
  - `namesPlaceOutsideUsOnly`: Toronto city (CA) → true; country US → false; city with countryCode `us` → false; region `NA` only → true; no places → false; one US and one CA opening → false.
- [ ] **Step 2: Failing tests** in `combine.spec.ts`:
  - `bare $ on a Toronto job read as USD becomes unsure`.
  - `bare $ read as CAD stays sure`.
  - `bare $ on a US job stays sure`; `bare $ with no place stays sure`.
  - `listing salary (LinkedIn) is never changed by the $ rule`.
  - `facts.version is 16`.
- [ ] **Step 3: Run** `npx nx test xjobs -- dollar combine` → FAIL.
- [ ] **Step 4: Implement** `dollar.ts` (marker regex: a currency code `[A-Z]{3}` from the ISO list or a letter prefix directly before `$`), then in `combineFacts` compute `openings` first and pass it to `combineSalary(extraction, listing, openings)`; when the fact came from the description, `value.currency === 'USD'`, `hasBareDollar(quote)` and `namesPlaceOutsideUsOnly(openings)`, set `confidence: 'unsure'`. Bump `FACTS_VERSION`.
- [ ] **Step 5: Run** `npx nx test xjobs` → PASS.
- [ ] **Step 6: Count before merging** (read-only, dev, Supabase dev MCP): description salaries in the last 7 days that the rule would mark unsure, to put in the PR body (expected: a small share of the 2,404 bare-"$" quotes per 14 days).
- [ ] **Step 7: Commit** `feat(facts): bare $ outside the US makes the salary unsure`; run `npx nx affected -t lint test build typecheck`; push and open the PR with Phase 3 (part B).

---

## Phase 3: rollout on dev, ending with the 7-day rematch

The owner merges; merges deploy dev. Claude runs read-only checks through the Supabase dev MCP and the scripts with `XJOBS_ALLOW_REMOTE_DB=1` only when the owner asks.

**Part A, after PR 1 deploys:**

- [ ] Migration applied: `profiles."salaryMax"` exists and the three new checks are listed.
- [ ] Set a range on a test profile (owner, in the web app): saving minimum only, maximum only and both works; maximum below minimum is refused.
- [ ] Rates: `select count(*) from exchange_rates where "fetchedAt" > now() - interval '7 days'` = 158 (or the source's count).

**Part B, after PR 2 deploys (last phase):**

- [ ] Facts rebuild: the match sweep rebuilds facts below version 16 by itself (`STALE_FACTS`); watch the count of `job_facts` with version < 16 in the 30-day window fall to 0.
- [ ] **Re-decide the last 7 days:** `pnpm --filter @xjobs/xjobs db:rematch -- --days 7` (needs the match worker running). This re-decides every matchable job first seen in the last 7 days against every published profile, including every match still pending in Matches, so they read the new salary rule and the new facts at once. Log the enqueued count.
- [ ] Spot checks on the test profile: one job each that passes, fails low, fails high, and is `unknown` within the margin; one bare-"$" non-US job above the maximum that is `review`, not `rejected`.
- [ ] `pnpm --filter @xjobs/xjobs db:match-shares -- --days 7`: salary reviews stay a small share of reviews.
- [ ] Record the rollout result in the PR thread.
