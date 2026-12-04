# Accept Posts Written in Other Languages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-profile preference, off by default, under which the language a post is written in never rejects a job; required languages still decide.

**Architecture:** One migration adds `profiles.acceptsOtherPostingLanguages` with its column grants and teaches both profile-creating functions to store it. The matcher's `postingLanguage` rule turns every non-pass into a pass (marked `detail.acceptsOtherLanguages`) when the flag is on, and `MATCHER_VERSION` goes to 15. The Matches page words that pass with language names; the web job form gains a checkbox saved with the other job answers.

**Tech Stack:** Prisma Next contract + migrations (Postgres, plpgsql), NestJS engine, Next.js App Router, zod, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-posting-language-preference-design.md`

## Global Constraints

- One PR, branch `feat/posting-language-preference`, worktree `.worktrees/posting-language-preference` (already made from `main` at 62f69f9c; it also carries the spec's updates and this plan). Commit from the worktree only.
- Column name everywhere: `acceptsOtherPostingLanguages` (contract, `MatchProfile`, `JobAnswers`, `ProfileWrite`). Check detail key: `acceptsOtherLanguages`.
- `MATCHER_VERSION` 14 → 15. Nothing else in the matcher config changes.
- Exact copy:
  - Matcher reason, detected: `you accept posts written in other languages (written in ${written.join(', ')})`, where `written` is today's fail list: `[...codes, ...closeCalls.map((set) => \`one of ${set.join('/')}\`)]`.
  - Matcher reason, not confident or nothing found: `you accept posts written in other languages (language not detected with confidence)`.
  - Matches page: same sentence with labels: `you accept posts written in other languages (written in Italian)`, close call `(written in one of French/Italian)`.
  - Checkbox label `Accept posts written in other languages`; description `Jobs still need the languages they ask for.`
  - Review row: term `Posts in other languages`, value `Accepted` or `Not accepted`.
- Migrations: edit `contract.prisma`, run `pnpm --filter @xjobs/database db:migration:plan` (it also emits `contract.json` / `contract.d.ts`), add the rawSql ops, set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the new migration's `to`, keep every invariant and append each new `invariantId`. Then `pnpm db:reset` and `pnpm db:types` (CI diffs `database.types.ts`). Replaced functions are copied whole from their latest migration (`create_profile_from_setup`: `20261108T1324_create_profile_from_setup_idempotent`; `create_profile_from_draft`: `20261109T2238_create_profile_from_draft`), with their `SECURITY INVOKER`, `SET search_path = ''`, `REVOKE` and `GRANT` lines unchanged.
- UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens; a `Checkbox` (it saves with the form), not a `Switch`.
- PostgreSQL engine specs need `PROCESSOR_TEST_DATABASE_URL` (memory note `processor-test-db-recipe`); they skip without it, so run them.

## Review Focus

1. **A setup or new-profile draft saved before the deploy** (no `acceptsOtherPostingLanguages` key) must still load; a required boolean would make `parseDraft` return null and start the step over (Task 4 `an old draft without the key still parses, as false`).
2. **Ticking the box in setup or "new profile", before the profile exists**, must reach the row: both creation functions list their insert columns, so a missing column is silently dropped (Task 1 `create_profile_from_setup stores acceptsOtherPostingLanguages` and the `create_profile_from_draft` twin).
3. **An old web build or seed calling a creation function without the key** must get `false`, not a NOT NULL error (Task 1 `… without the key defaults to false`).
4. **The flag on, post in a language the profile speaks:** keeps today's "which you speak" reason and no detail, so the Matches page and `db:analyze` still tell the two passes apart (Task 2 `on, a spoken language keeps today's reason`).
5. **The flag on, the post requires a language the profile lacks:** still rejected by `languages`; the preference must not leak into that rule (Task 2 `decide: a Spanish post requiring Spanish is rejected either way`).

---

### Task 1: The column, its grants and the creation functions

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (after `acceptedCurrencies`: `acceptsOtherPostingLanguages Boolean @default(false)` with the comment `// Posts written in a language not listed pass the matcher's postingLanguage rule.`)
- Create: `libs/database/src/migrations/app/<timestamp>_posting_language_preference/` (`migration.ts`, `migration.json`, `ops.json`, from the plan command)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/contract/contract.json`, `libs/database/src/contract/contract.d.ts`, `libs/database/src/supabase/database.types.ts`
- Test: `apps/db-tests/src/profile-edits.db.spec.ts`, `apps/db-tests/src/setup-draft.db.spec.ts`, `apps/db-tests/src/new-profile.db.spec.ts`

**Interfaces:**

- Produces: `profiles.acceptsOtherPostingLanguages` (Supabase `ProfileRow['acceptsOtherPostingLanguages']: boolean`); `create_profile_from_setup(p_profile jsonb, p_skills jsonb)` and `create_profile_from_draft(p_profile_id uuid, p_profile jsonb, p_skills jsonb)` read `p_profile ->> 'acceptsOtherPostingLanguages'`.

- [ ] **Step 1: Failing tests** (db-tests, with each file's existing fixtures):
  - `profile-edits.db.spec.ts`: `a new profile has acceptsOtherPostingLanguages false`; `the owner sets acceptsOtherPostingLanguages on a published profile and matchVersion bumps` (the owner's client `update({ acceptsOtherPostingLanguages: true })` succeeds, the row reads `true`, `version` is before + 1).
  - `setup-draft.db.spec.ts`: `create_profile_from_setup stores acceptsOtherPostingLanguages` (`p_profile` with `true` → row `true`); `create_profile_from_setup without the key defaults to false`.
  - `new-profile.db.spec.ts`: the same two for `create_profile_from_draft`.

- [ ] **Step 2: Run** `pnpm db:test`. Expected: the new tests FAIL (no column).

- [ ] **Step 3: Implement.** Edit the contract, run the plan command, then add rawSql ops after the generated `addColumn`:
  1. `invariantId: 'profile-posting-languages-grants'`: `GRANT INSERT ("acceptsOtherPostingLanguages") ON public.profiles TO authenticated;` and `GRANT UPDATE ("acceptsOtherPostingLanguages") ON public.profiles TO authenticated;`
  2. `invariantId: 'create-profile-posting-languages'`, one execute step per function: each copied whole from its latest migration, with `"acceptsOtherPostingLanguages"` appended to the insert column list and `COALESCE(p."acceptsOtherPostingLanguages", false)` to the values.
     The file's NOTE header names both new invariants (as the earlier migrations do). Advance `db.json`, `pnpm db:reset`, `pnpm db:types`.

- [ ] **Step 4: Run** `pnpm db:test`, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS. Check by hand that `pg_get_functiondef('public.create_profile_from_draft(uuid,jsonb,jsonb)'::regprocedure)` names the column, and paste it into the report.

- [ ] **Step 5: Commit** `feat(database): profiles.acceptsOtherPostingLanguages, granted and set by both create functions`.

### Task 2: The rule, the profile type, the engine read and the version

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/types.ts` (`MatchProfile`)
- Modify: `apps/xjobs/src/modules/matcher/rules/posting-language.ts`
- Modify: `apps/xjobs/src/modules/matcher/rules/fixtures.testing.ts` (`exampleProfile` gets `acceptsOtherPostingLanguages: false`)
- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (`acceptsOtherPostingLanguages: p.acceptsOtherPostingLanguages` in the profile map)
- Modify: `apps/xjobs/src/modules/matcher/config/matcher.config.ts` (`MATCHER_VERSION = 15`)
- Modify: `apps/xjobs/src/modules/matcher/README.md` (the `postingLanguage` rule's paragraph: one sentence on the preference)
- Test: `apps/xjobs/src/modules/matcher/rules/posting-language.spec.ts`, `apps/xjobs/src/modules/matcher/rules/decide.spec.ts`, `apps/xjobs/src/modules/matcher/repositories/matcher.postgres.spec.ts`

**Interfaces:**

- Consumes: `profiles.acceptsOtherPostingLanguages` (Task 1; the ORM row has it after the contract emit).

- Produces: `MatchProfile.acceptsOtherPostingLanguages: boolean` (doc comment: "Posts written in a language not listed pass the postingLanguage rule."). `checkPostingLanguage(facts, profile): Check` keeps its signature; with the flag on and a non-pass result it returns `{ ...base, outcome: 'pass', unsure: false, unsureField: null, detail: { acceptsOtherLanguages: true }, reason }`.

- [ ] **Step 1: Failing tests** in `posting-language.spec.ts`, a `describe('accepting other languages')` with `const accepting = { ...profile, acceptsOtherPostingLanguages: true }`:
  - `on, a Spanish post passes and names es`: `checkPostingLanguage(doc(['es']), accepting)` matches `{ outcome: 'pass', unsure: false, unsureField: null, detail: { acceptsOtherLanguages: true } }`, reason `'you accept posts written in other languages (written in es)'`.
  - `on, a close call passes`: `doc([], true, [['da', 'nb']])` → pass, reason `'you accept posts written in other languages (written in one of da/nb)'`.
  - `on, a close call with a spoken member passes too`: profile languages `[{ lang: 'nb', level: 'fluent' }]` + flag, `doc([], true, [['da', 'nb']])` → `outcome: 'pass'`, detail set.
  - `on, not confident passes`: `doc(['es'], false)` → pass, reason `'you accept posts written in other languages (language not detected with confidence)'`; same for `doc([])`.
  - `on, a spoken language keeps today's reason`: `doc(['fr'])` → pass, reason `'posting is written in fr, which you speak'`, `detail` undefined.
  - Existing cases stay as they are (the fixture is off).
    In `decide.spec.ts`, using `passingDoc` with `x.postingLanguages = { codes: ['es'], closeCalls: [], confident: true }`:
  - `decide: a Spanish post requiring fluent English qualifies with the preference on`: `x.requiredLanguages.value = [{ lang: 'en', level: 'fluent', … }]` (the fact's schema fields), profile `{ ...exampleProfile(), acceptsOtherPostingLanguages: true }` → `outcome: 'qualified'`; the same job with `exampleProfile()` → `'rejected'`.
  - `decide: a Spanish post requiring Spanish is rejected either way`: `requiredLanguages.value = [{ lang: 'es', level: 'fluent', … }]` → `'rejected'` with the flag on and off, and the `languages` check is `fail` both times.

  In `matcher.postgres.spec.ts`: `loads acceptsOtherPostingLanguages with the profile` (seed a published profile with `true`; the loaded `MatchProfile` has `true`).

- [ ] **Step 2: Run** `npx vitest run src/modules/matcher/rules/posting-language.spec.ts src/modules/matcher/rules/decide.spec.ts` and the matcher PostgreSQL spec (`PROCESSOR_TEST_DATABASE_URL=… npx vitest run src/modules/matcher/repositories/matcher.postgres.spec.ts`), from `apps/xjobs`. Expected: the new tests FAIL (typecheck error on the unknown field, or a `fail`/`unknown` outcome).

- [ ] **Step 3: Implement.** Add the field to `MatchProfile` and `exampleProfile`. In `checkPostingLanguage`, compute today's result unchanged; if `profile.acceptsOtherPostingLanguages` and the result's outcome is not `pass`, return the accepted pass with the reason from Global Constraints (not confident / nothing found → the "not detected" reason; otherwise the `written` list). Update the function's doc comment. Bump `MATCHER_VERSION`. Map the column in `matcher.repository.ts`.

- [ ] **Step 4: Run** the Step 2 commands, then `npx nx test xjobs`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(matcher): accept posts written in other languages per profile (MATCHER_VERSION 15)`.

### Task 3: The Matches page line

**Files:**

- Modify: `libs/database/src/matches/checks.ts` (`structuredText`, the `postingLanguage` branch)
- Test: `libs/database/src/matches/checks.spec.ts`

**Interfaces:**

- Consumes: the check shape from Task 2 (`detail: { acceptsOtherLanguages: true }` on a pass). `checkLines(checks, labels)` keeps its signature.

- [ ] **Step 1: Failing tests** in `checks.spec.ts` (the file's `labels`: `en` English, `fr` French, `it` Italian):
  - `an accepted posting language names the language`: a `postingLanguage` check `{ outcome: 'pass', jobValue: { codes: ['it'], closeCalls: [], confident: true }, profileValue: ['en'], detail: { acceptsOtherLanguages: true }, reason: 'you accept posts written in other languages (written in it)', unsure: false }` → text `'you accept posts written in other languages (written in Italian)'`, mark `pass`.
  - `an accepted close call names each member`: `codes: [], closeCalls: [['fr', 'it']]`, profile `['en']` → `'you accept posts written in other languages (written in one of French/Italian)'`.
  - `an accepted, not confident language keeps the matcher's reason`: `confident: false` → the check's own `reason`.

- [ ] **Step 2: Run** `npx vitest run src/matches/checks.spec.ts` from `libs/database`. Expected: the first two FAIL (today's pass branch finds no shared language and returns the raw reason).

- [ ] **Step 3: Implement.** In the `postingLanguage` branch, after the existing not-confident and empty returns, when `outcome === 'pass'` and `(c.detail as { acceptsOtherLanguages?: unknown } | null)?.acceptsOtherLanguages === true`, return the labelled sentence, built from the same `written` list the fail branch builds.

- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(matches): word an accepted posting language with its name`.

### Task 4: The job answer, the checkbox and the review row

**Files:**

- Modify: `apps/web/src/lib/setup/answers.ts` (`jobShape`)
- Modify: `apps/web/src/lib/setup/mapping.ts` (`ProfileWrite`, `jobColumns`, `fromProfile`)
- Modify: `apps/web/src/components/setup/job-form.tsx`
- Modify: `apps/web/src/components/setup/review.tsx` (`jobRows`)
- Test: `apps/web/src/lib/setup/answers.spec.ts`, `apps/web/src/lib/setup/mapping.spec.ts`, `apps/web/src/lib/setup/save.spec.ts`, `apps/web/src/components/setup/job-form.spec.tsx`, `apps/web/src/components/setup/review.spec.tsx`

**Interfaces:**

- Consumes: `ProfileRow['acceptsOtherPostingLanguages']` (Task 1's regenerated types); both creation functions read the key (Task 1).
- Produces: `JobAnswers.acceptsOtherPostingLanguages: boolean` (zod `z.boolean().default(false)`: missing in input → `false`); `jobColumns(job)` returns it, so `saveProfileJob`'s update and `toProfileWrite`'s `p_profile` carry it; `fromProfile(row, skills).job.acceptsOtherPostingLanguages === row.acceptsOtherPostingLanguages`.

- [ ] **Step 1: Failing tests:**
  - `answers.spec.ts`: `an old draft without the key still parses, as false`: `parseDraft({ version: 1, job: <a valid job without the key> })?.job?.acceptsOtherPostingLanguages` is `false`; the same for `parseNewProfileDraft` (version 2).
  - `mapping.spec.ts`: extend `writes exactly the create_profile_from_setup keys` with `acceptsOtherPostingLanguages`; `round-trips the answers` covers `true`; `jobColumns carries acceptsOtherPostingLanguages`.
  - `save.spec.ts`: `saveProfileJob sends acceptsOtherPostingLanguages with the job columns` (the update payload has `acceptsOtherPostingLanguages: true`).
  - `job-form.spec.tsx`: `the accept-other-languages checkbox has the exact copy` (label `Accept posts written in other languages`, description `Jobs still need the languages they ask for.`, unchecked by default); `ticking accept-other-languages is saved` (the `onSave` answers have `true`); `a saved true answer starts ticked`.
  - `review.spec.tsx`: `lists posts in other languages`: `Posts in other languages` → `Accepted` with `true`, `Not accepted` with `false`.

- [ ] **Step 2: Run** `npx vitest run src/lib/setup src/components/setup` from `apps/web`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** Add the field to `jobShape` (`.default(false)`); add the key to `ProfileWrite`'s `Pick`, `jobColumns`'s return type and body, and `fromProfile`'s `job`. In `JobForm`: `useState(initial?.acceptsOtherPostingLanguages ?? false)`, included in `useDirty` and in `answers`; under `<LanguageRows …/>` in the Languages `FieldSet`, one `Field orientation="horizontal"` with a `Checkbox` (id `${ids}-other-languages`), and a `FieldContent` holding the `FieldLabel` and `FieldDescription` (as the terms form's hinted checkboxes do). In `review.tsx` add the row after Languages.

- [ ] **Step 4: Run** the Step 2 command, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS. Then run the app (`/run` skill, local stack), tick the box on `/preferences/profiles/<id>/job`, save, reload: still ticked; in Supabase Studio the row's `matchVersion` went up by one. Paste both into the report.

- [ ] **Step 5: Commit** `feat(web): accept posts written in other languages on the job preferences`.

### Task 5: Open the PR

- [ ] **Step 1:** `git push -u origin feat/posting-language-preference`, then `gh pr create --base main` with a body that lists: what changes per spec section, the two new invariants, `MATCHER_VERSION` 15 (one full re-decide, outcomes unchanged), and the spec's Rollout steps as unchecked boxes for after merge.
- [ ] **Step 2:** Watch CI. If the database or e2e job fails at Supabase start (port in use), rerun the failed job (memory note `ci-database-port-flake`).
