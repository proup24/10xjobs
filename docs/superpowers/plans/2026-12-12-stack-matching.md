# Simpler Stack Matching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the stack score with three plain rules (built on, required languages, otherwise qualified with "Missing: X, Y"), make profile skills a flat list with a main-stack mark, and rank Matches by location tier, then missing count, then date.

**Architecture:** Two stack PRs plus additions to the location spec's PR 3, never stacked:

- **Stack PR 1, profiles and vocabulary** (branch `feat/stack-profile-skills`, from `main` now).
  - `profile_skills` loses `mastery`, `importance` and `domain`, and gains a seeded `isMain`.
  - `tech_tags` gains `isLanguage` and the missing framework → language `implies` rows.
  - Searches rank main skills first and take their domain from the position.
  - The old matcher keeps running, reading mastery as 10.
- **Stack PR 2, matcher and display** (branch `feat/stack-rules`, from `main` after location PR 2 merges, because it needs `locationTier` and the list keyset location PR 2 adds).
  - The new `checkStack`.
  - `job_matches.stackMissing` replaces `stackScore`.
  - The list sort, the email fit, cards, webhooks.
- **Location PR 3 additions** (Part C): the stack's part of schema v5 and the prompt. Its builder runs Part C's task with location Tasks 9–10.

**Tech Stack:** NestJS engine and Vitest (`apps/xjobs`); Prisma contract and raw-SQL migrations (`libs/database`); Next.js web with Vitest and Testing Library (`apps/web`); zod.

**Spec:** `docs/superpowers/specs/2026-12-12-stack-matching-design.md` (and, for PR 2's list functions and PR 3, `docs/superpowers/plans/2026-12-11-remote-location-tiers.md`).

## Global Constraints

- Your technologies = your skills plus every code they imply (`tech_tags.implies`, one level). Your main technologies = your main skills plus what they imply. Exact codes only: `family` is never used by the matcher.
- A unit is a requirement on its own, or a group (covered when `min` of its members are covered). An uncoded requirement (`code: null`) is never covered.
- Rule 1: if the job has `main` units and none is covered by your _main_ technologies → `fail`. No `main` units → rule 1 is skipped.
- Rule 2: a `main` or `must` unit whose members are all `isLanguage` and that is not covered by your technologies → `fail`.
- Otherwise `pass`; missing = every other uncovered `main`/`must` unit; nice units are display only.
- No requirement at all, or only `nice` ones → `unknown` (decide turns it into review, or a sure reject when the position is unknown too, as today).
- Unsure: a fail is unsure when the fact is unsure or a deciding requirement is `unsure`; a pass is unsure when the fact is unsure. An unsure fail goes to review.
- Automatic email stack bar: `pass` and every `main` unit covered by your technologies (spec decision 22).
- Matches order: `locationTier`, then `stackMissing` (nulls last), then date.
- Seed: `isMain` = the skill's tag has a non-null `family`; a profile left with none gets every skill main.
- Language tags (`isLanguage = true`): `java, csharp, php, go, python, typescript, javascript, ruby, kotlin, scala, swift, rust, c, cpp, elixir, dart, objective_c, clojure, haskell, erlang, perl, r, lua, groovy, fsharp, ocaml, zig, julia`, as far as these codes exist in `tech_tags` (the task lists which do). Never `sql, html, css, bash, shell, yaml, powershell`.
- Every rejection carries a reason (CLAUDE.md). Copy: "built on X, Y; your main stack is A, B", "requires X, which is not in your skills", "Missing: X, Y".
- Migrations: after `db:migration:plan`, set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the migration's `to`, keep `invariants` (add one for rawSql-only migrations). Regenerate `libs/database/src/supabase/database.types.ts` (`XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`) and apply to the `processor_test` database too.
- Web UI builds only from `apps/web/src/components/ui` and theme tokens (`apps/web/DESIGN.md`).
- Engine tests: `npx vitest run --config apps/xjobs/vitest.config.mts <path>`. Web: `npx nx test web -- <path>`. DB: `pnpm db:test`. Before each PR: `npx nx affected -t lint test build typecheck`.
- The embeddings module (`embeddings/text/profile-text.ts`, PR #225) is not on `main`. If it lands first, its skill order becomes main first, then technology name, in PR 1.

## Review Focus

1. **A profile listing a framework but not its language** (FastAPI, no Python) on a job requiring Python passes rule 2 once `fastapi` implies `python`. Test in Task 4.
2. **A main group** ("Python, TypeScript or Go", `min: 1`) passes rule 1 for a TypeScript-main user and lists nothing missing for the others. Test in Task 4.
3. **A language group mixing a language and a non-language** ("Java or Kotlin or Spring") is not a rule-2 unit (not all members are languages), so it only shows as missing. Test in Task 4.
4. **A profile with two skills that differed only by domain** merges into one row with `isMain` true if any copy was. Test in Task 1.
5. **Paging Matches with equal tier and missing counts** keeps a stable order across pages. Test in Task 6.

---

## Part A, stack PR 1: profiles and vocabulary (branch `feat/stack-profile-skills`)

### Task 1: Database: flat skills, `isMain`, `isLanguage`, implies

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (`ProfileSkill`: drop `domain`, `mastery`, `importance` and their checks; add `isMain Boolean @default(false)`; unique `[profileId, technology]`. `TechTag`: add `isLanguage Boolean @default(false)`)
- New migration under `libs/database/src/migrations/app/` (`db:migration:plan`, then add rawSql ops):
  - merge duplicates before the unique change;
  - seed `isMain`;
  - set `isLanguage` and the `implies` rows on approved tags;
  - redefine `create_profile_from_setup`, `create_profile_from_draft` (latest bodies in `20261204T0319_posting_language_preference/migration.ts`) and `replace_profile_skills` (latest in `20261121T1831_profile_rpcs_no_key_lock/migration.ts`) so `p_skills` items are `{technology text, isMain boolean}`.
- Modify: `libs/database/src/seeds/vocab/seed-data.ts` (`SEED_TECH_EXTRAS` gains `isLanguage` and the same implies), `seeds/processor.seed.ts`
- Modify: refs, `database.types.ts`, `apps/db-tests/src/support/fixtures.ts`, `registry.ts`
- Test: a new `apps/db-tests/src/stack-skills.db.spec.ts`; `seed-data.spec.ts`

**Interfaces:**

- Produces: `profile_skills(id, userId, profileId, technology, isMain, timestamps)`. The RPCs take `p_skills jsonb` as `[{ "technology": "react", "isMain": true }]`. `tech_tags."isLanguage" boolean`.
- Implies rows to add (only where both codes exist; list the codes found in the PR body): `fastapi, django, flask → python`; `spring, spring_boot → java`; `laravel, symfony → php`; `rails → ruby`; `dotnet, aspnet → csharp`; `nestjs, express → nodejs`; `nodejs → javascript`; `nextjs → react`; `react_native → react`.

- [ ] **Step 1: Failing DB tests** in `stack-skills.db.spec.ts`:
  - The migration's merge: two rows `(p, react, frontend, isMain false)` and `(p, react, fullstack)` collapse into one, which is `isMain` true when any source qualifies. Run the merge-and-seed SQL as a function or a plain statement, so the test can call it on seeded rows.
  - The seed: `typescript` (family `js_ts`) becomes main and `docker` (no family) does not. A profile with only `docker` and `aws` gets both main.
  - `replace_profile_skills(p, '[{"technology":"go","isMain":true}]')` stores one main row.
  - `tech_tags` `python` is a language and `sql` is not. `fastapi` implies `python`.
- [ ] **Step 2: Run** `pnpm db:test -- stack-skills`, expect FAIL.
- [ ] **Step 3: Implement** the contract change, plan the migration and add the data ops in this order: merge, seed, drop columns, unique. The `profile_skills_check_codes` and `matchVersion` triggers stay. Advance the ref hash, regenerate types, and run `pnpm db:reset`.
- [ ] **Step 4: Run** `pnpm db:test` and the seeds specs, expect PASS. Check with SQL that the three RPC bodies no longer name `mastery`.
- [ ] **Step 5: Commit** `feat(database): flat profile skills with a main-stack mark; tech_tags language flag`.

### Task 2: Engine: skills without levels, searches, vocab flag

**Files:**

- Modify: `apps/xjobs/src/modules/users/types/profile.types.ts:41-80`, `users/dto/skill.dto.ts`, `skill.response.dto.ts`, `profile.response.dto.ts:79`, `users/services/profiles.service.ts:42-136`, `users/repositories/profiles.repository.ts:82`
- Modify: `queries/types/query-search.types.ts:17` (`RankedSkill`), `queries/sets/technology.ts`, `queries/steps/skills.ts`, `queries/posts/recipes.ts:31`, `queries/indeed/recipes.ts:112`, `queries/builders/recipe.ts` (`QUERY_SEARCH_RECIPE_VERSION` 16 → 17), and wherever `toQuerySearchInput` builds `RankedSkill`s
- Create: `queries/sets/domain.ts` (`domainFor(position: string): SkillDomain`, the same table as `apps/web/src/lib/setup/mapping.ts:70`)
- Modify: `matcher/repositories/matcher.repository.ts:283-293` (interim: `mastery: 10, importance: 5`)
- Modify: `email/repositories/email-sends.repository.ts:56-60, 257` (skills are `{ technology, isMain }`), `email/writer/pick-tech.ts`
- Modify: `scripts/vocab.ts` and `scripts/processor-args.ts` (`techTags approve <code> --language`), `processor/repositories/vocab.repository.ts:179`, `scripts/indeed-sample/queries.ts:161`
- Test: the specs next to each file, `apps/xjobs-e2e/src/support/profiles.ts`, `queries/testing/profiles.fixture.ts`

**Interfaces:**

- Consumes: Task 1's columns and RPC shape.
- Produces:
  - `type RankedSkill = { technology: string; isMain: boolean }`.
  - The profile API skill `{ technology: string; isMain: boolean }`, ordered main first, then technology.
  - `topSkills(skills, position)` orders main first, then technology name.
  - `TechnologySet.domain = domainFor(position)`.
  - `pickTech(requirements, skills: { technology: string }[], labels)` picks main units, then must, then label.
  - `SKILLS_REQUIRED` = `'at least one searchable technology and one main-stack skill are required to publish'`.

- [ ] **Step 1: Failing tests.**
  - `technology.spec`: `topSkills` puts `isMain` skills before the others, each group in name order. Every set's `domain` is `fullstack` for the position `fullstack_engineer`.
  - `skills.spec`: a profile with searchable skills and none main throws `SKILLS_REQUIRED`; one main skill passes.
  - `pick-tech.spec`: main before must, never nice.
  - `profiles.service.spec`: the API returns `{technology, isMain}` with main first.
  - `vocab` args spec: `approve go --language` parses to `{ action: 'approve', code: 'go', language: true }`.
  - The existing builder hash specs fail on the recipe bump; update their expected hashes.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/queries src/modules/users src/modules/email src/scripts`, expect FAIL.
- [ ] **Step 3: Implement.** The matcher repository keeps today's `MatchSkill` shape with constants, so the old score runs unchanged until PR 2.
- [ ] **Step 4: Run** the same command, then `npx nx e2e xjobs-e2e`, expect PASS.
- [ ] **Step 5: Commit** `feat(engine): skills without levels; searches rank the main stack first`.

### Task 3: Web: a main-stack switch in place of mastery

**Files:**

- Modify: `apps/web/src/lib/setup/answers.ts:132-170` (`TechAnswer = { code: string; main: boolean }`; the rule "at least one main skill", with the message `Mark at least one main-stack technology`), `lib/setup/mapping.ts:85-125, 213` (drop `ratingToMastery`, `masteryToRating`, `DEFAULT_IMPORTANCE` and the domain on skills), `lib/setup/save.ts`, `lib/preferences/new-profile.ts`
- Modify: `components/setup/tech-rows.tsx` (a `Switch` from `components/ui/switch.tsx` labelled `<label> main stack`, in place of `RatingBar`), `components/setup/job-form.tsx:136-243` (new techs start `main: false`)
- Test: `tech-rows.spec.tsx`, `job-form.spec.tsx`, `lib/setup/*.spec.ts`

**Interfaces:**

- Consumes: Task 1's RPC shape `{technology, isMain}`.

- [ ] **Step 1: Failing tests:**
  - `tech-rows.spec` toggles "PostgreSQL main stack" and sees `main: true` in `onChange`. There is no radiogroup.
  - `job-form.spec` blocks submit with no main tech and shows the message.
  - The mapping spec maps `{code:'react', main:true}` to `{technology:'react', isMain:true}`.
- [ ] **Step 2: Run** `npx nx test web -- src/components/setup src/lib/setup src/lib/preferences`, expect FAIL.
- [ ] **Step 3: Implement.** Keep `RatingBar` in `components/ui` (the design page still shows it).
- [ ] **Step 4: Run** the same, expect PASS. At 360px, check that the switch row doesn't overflow.
- [ ] **Step 5: Commit** `feat(web): mark main-stack skills instead of rating them`.
- [ ] **Step 6: PR.** Run `npx nx affected -t lint test build typecheck`, push, and run `gh pr create`. The body includes:
  - The rollout: the migration runs on dev at deploy, then `db:regenerate` (recipe 17). The owner corrects each profile's main stack, and the teammate is told their profiles were seeded.
  - The checks: the seeded main skills per profile (SQL). The owner's fullstack search count is unchanged.
  - The implies and language codes added, and those not found.

---

## Part B, stack PR 2: matcher and display (branch `feat/stack-rules`, after location PR 2 merges)

### Task 4: The new `checkStack`

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/rules/stack.ts` (rewrite), `rules/types.ts:45` (`MatchSkill`), `rules/decide.ts:36-117`, `rules/fixtures.testing.ts`, `config/matcher.config.ts` (drop `MIN_STACK_SCORE`; `MATCHER_VERSION` + 1)
- Modify: `matcher/repositories/matcher.repository.ts:283-293, 384` (load `isMain`; load `isLanguage` with `implies`), `testing/memory-matcher.repository.ts`
- Test: `rules/stack.spec.ts` (rewrite), `rules/decide.spec.ts`

**Interfaces:**

- Produces:
  - `interface MatchSkill { technology: string; isMain: boolean }`
  - `interface TechInfo { implies: Map<string, string[]>; languages: Set<string> }` (replaces `ImpliesMap` in the match context)
  - `checkStack(stack: TechStack | null, skills: MatchSkill[], tech: TechInfo, confidence?: Confidence): { check: Check; missing: number | null }`
  - `check.detail: StackDetail`:
    ```ts
    interface StackDetail {
      /** One entry per main unit, label "a or b". */
      mains: { unit: string; covered: boolean; mainCovered: boolean }[];
      missing: string[]; // uncovered main/must units, uncoded included, in reading order
      missingLanguages: string[]; // the rule-2 units
      niceCovered: string[];
      niceMissing: string[];
    }
    ```
  - `Decision.stackMissing: number | null` replaces `stackScore` (the count of `detail.missing` on a pass, else null).
  - Reasons: rule 1 `built on <mains>; your main stack is <main skills>`; rule 2 `requires <units>, which <is|are> not in your skills`; pass with missing `Missing: <list>`; pass with none `your skills cover the required stack`.
- Note: v4 requirements still carry `importance`, `domain` and `years`; ignore them.

- [ ] **Step 1: Failing tests** in `stack.spec.ts`, one per spec case. The owner profile is main `typescript, nodejs, react, nextjs, nestjs, react_native, python, fastapi`, with implies from the seed:
  - Twilio Flex: main `Twilio Flex` (uncoded), must JS, TS, React, TaskRouter → fail, reason starts `built on Twilio Flex`.
  - NetSuite: main SuiteScript, NetSuite (uncoded), must JS, Node.js → fail, rule 1.
  - Java + React: main java, react → fail, `requires Java, which is not in your skills` (rule 1 passes on React).
  - "Mostly TypeScript, Java a plus": main typescript, nice java → pass, `missing: 0`, `niceMissing: ['java']`.
  - Four separate mains python, csharp, typescript, java → fail, rule 2 names C# and Java.
  - main typescript, must kafka → pass, `detail.missing: ['kafka']`, `missing: 1`.
  - No requirements → `unknown`. Only nice → `unknown`.
  - No main, must python, docker; the teammate profile is `fastapi, langgraph` (no python) → pass, missing `['docker']`. The same profile with an empty implies map → fail, rule 2.
  - Main group python/typescript/go `min 1` → pass for the owner, nothing missing.
  - A must group java/kotlin/spring (spring not a language) uncovered → pass with the group missing, not a rule-2 fail.
  - The unsure cases: the fact unsure → `unsure` on pass and fail. A fail decided by an unsure main requirement → `unsure`. A fail decided by a sure one with an unrelated unsure requirement → sure.
  - `decide.spec`: `stackMissing` is carried, and a no-requirement stack still goes to review.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher`, expect FAIL.
- [ ] **Step 3: Implement.** Build units as today (same group key). For each unit: `covered` = at least `min` coded members in your technologies; `mainCovered` = the same against your main technologies. A unit is a rule-2 unit when every member is coded and in `tech.languages`. Then rule 1, rule 2 and pass, in that order.
- [ ] **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `feat(matcher): stack rules replace the score`.

### Task 5: Store `stackMissing`; list sort; email fit; webhooks

**Files:**

- Modify: `contract.prisma` (`JobMatch`: drop `stackScore`; add `stackMissing Int? @db.SmallInt` with check `>= 0`)
- New migration:
  - redefine every function whose latest body reads `m."stackScore"`: find them with `grep -l stackScore libs/database/src/migrations/app/*/migration.ts` and take the newest definition of each, including `match_details`, along with location PR 2's list functions;
  - `match_list_keys` adds `missing smallint`: on the `matches` list, the minimum `stackMissing` over the user's qualified rows of that job at the chosen tier, null → 99; 99 on other lists;
  - `match_list_page` gains `p_after_missing smallint DEFAULT NULL` and orders by `tier, missing, k1 DESC, k2 DESC, "jobId"`;
  - `email_send_fit`'s stack branch (latest body after location PR 2): `lead_stack_uncovered` unless `stack.outcome = 'pass'` and no element of `stack.detail.mains` has `covered = false`. A reviewed `stack` rule still waives it.
- Modify: `matcher/repositories/matcher.repository.ts:413-548` (write and read `stackMissing`), `webhooks/payload/build.ts:13, 71, 326, 393`, `webhooks/repositories/webhooks.repository.ts:154-230`
- Test: the postgres list-function spec location PR 2 added; a new `email_send_fit` case in its spec; `matcher.postgres.spec.ts`; `build.spec.ts`; `webhooks.postgres.spec.ts`

**Interfaces:**

- Consumes: `Decision.stackMissing`, `StackDetail` (Task 4); location PR 2's `tier` keyset.
- Produces:
  - `job_matches."stackMissing"`.
  - The `match_details` column `stackMissing` in place of `stackScore`.
  - The webhook match payload `stackMissing: number | null` and `missing: string[]` (labels from `detail.missing`), in place of `stackScore`.
  - The list cursor `(tier, missing, k1, k2, jobId)`.

- [ ] **Step 1: Failing tests:**
  - Lists: three qualified jobs at tier 1 with missing 2 (newest), 0 (oldest) and null → order 0, 2, null. Paging with limit 1 gives the same order; a tie on tier and missing falls back to date.
  - `email_send_fit`: a pass with all mains covered → null; a pass with a main `covered:false` → `lead_stack_uncovered`; a pass with `mains: []` → null.
  - Postgres upsert: stores and reads `stackMissing` 1.
  - `build.spec`: the payload has `stackMissing: 1, missing: ['Kafka']`.
- [ ] **Step 2: Run** `pnpm db:test` and `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/matcher src/modules/webhooks`, expect FAIL.
- [ ] **Step 3: Implement.** Write the migration (ref hash, types, `processor_test`), then the repository and the webhooks.
- [ ] **Step 4: Run**, expect PASS. Run `npx nx e2e xjobs-e2e` (the webhook callback spec reads the payload).
- [ ] **Step 5: Commit** `feat(matches): store missing technologies; sort and email fit use them`.

### Task 6: Web: "Missing" in place of the score

**Files:**

- Modify: `apps/web/src/lib/matches/group.ts:16-70` (`bestStackScore` → `fewestMissing: number | null`), `lib/lists/fetch.ts` (cursor `p_after_missing`), `components/matches/match-row.tsx:9-62` (drop `stackScoreText`; show `Missing: a, b, c +n`), `components/matches/match-detail.tsx:49, 580` (built-on, missing and nice lists from the stack check's `detail`), `components/posts/post-row.tsx:7, 197`, `components/matches/test-fixtures.ts`
- Modify: `apps/xjobs/src/modules/matcher/README.md` ("Tech stack" section, the outcome table, the `stackScore` column description), `email/README.md` (the send fit bullet)
- Test: `match-row.spec.tsx`, `match-detail.spec.tsx`, `group.spec.ts`, `fetch.spec.ts`, the post-row spec

**Interfaces:**

- Consumes: `match_details."stackMissing"`, `checks[rule=stack].detail` as `StackDetail`, and the cursor from Task 5.

- [ ] **Step 1: Failing tests:**
  - The card with `detail.missing` `['Kafka','Docker','Redis','gRPC']` shows `Missing: Kafka, Docker, Redis +1`. With none missing it shows no "Missing" line and no "Stack" number.
  - The detail lists "Built on", "Missing" and "Nice to have", and has no "Coverage".
  - `groupByJob` keeps the fewest missing.
  - `fetch` passes `p_after_missing`.
- [ ] **Step 2: Run** `npx nx test web -- src/lib/matches src/lib/lists src/components/matches src/components/posts`, expect FAIL.
- [ ] **Step 3: Implement** with labels from the existing tech label lookup that the detail already uses.
- [ ] **Step 4: Run**, expect PASS. Check by eye at 360px.
- [ ] **Step 5: Commit** `feat(web): missing technologies replace the stack score`.
- [ ] **Step 6: PR.** Run `npx nx affected -t lint test build typecheck`, push, and run `gh pr create`. The body includes:
  - The rollout: migrate at deploy. The `MATCHER_VERSION` bump lets the sweep re-decide everything.
  - The checks:
    - the owner's 39 stack dismissals from the last 30 days, re-decided by rule (the SQL in the body);
    - `db:match-shares -- --days 2`: the review share for stack is not above today's;
    - the automatic emails in the first day carry `mains` all covered.
  - No change to `EMAIL_SENDING_KEY`.

---

## Part C, additions to location PR 3 (branch `feat/hiring-scope-reading`)

The location PR 3 builder runs this task with location Tasks 9–10, in the same PR. There is no rereading (spec "Shipping" 5).

### Task 7: Schema v5 stack fields and the "built on" prompt

**Files:**

- Modify: `apps/xjobs/src/modules/processor/schema/shared.ts:24-66` (`requirementSchema` drops `importance`, `domain` and `years`; delete `IMPORTANCE_BANDS`, `SKILL_DOMAINS` and `rangeSchema` if nothing else uses it). `extraction-v4.ts` (location Task 9) keeps the old requirement shape for reading.
- Modify: `processor/rules/stack.ts` (no band or years checks; the duplicate key is the technology only; `isStronger` compares kind only)
- Modify: `processor/prompts/system.prompt.ts:26, 143-170` (the field list and the `techStack` section). The post prompt takes the same section (check `post-system.prompt.ts:65`).
- Modify: `processor/golden/score.ts`, `golden/golden.ts`, the golden cases (`golden/cases/*.json`, `golden/posts/cases.json`): drop the three fields from labels, and relabel `main` for platform jobs.
- Modify: `processor/testing/generator-output.ts`, `apps/xjobs-e2e/src/support/fake-claude/extraction.json`
- Create: golden cases for the spec table's Twilio Flex and NetSuite postings (copy the dev raw items' description text; the dev query is in the spec's "What dev shows").
- Test: `processor/rules/stack.spec.ts`, `prompts/prompt.spec.ts`, `schema/*.spec.ts`

**Interfaces:**

- Produces: `Requirement = { technology, kind, quote, confidence, group }`. `checkStack` (Task 4) already ignores the dropped fields, so the matcher needs no change.

- [ ] **Step 1: Failing tests:**
  - `prompt.spec`: the listing prompt contains no `importance`, `domain` or `years` in the `techStack` section. It contains the sentence `When the job is built on a platform or product (Twilio Flex, NetSuite, Salesforce, Shopify, SAP), that platform is main; JavaScript or React used to customise it is must.` and `List 1 to 3 main requirements.`
  - `stack.spec`: the same technology twice (a domain no longer exists) is a duplicate.
  - The schema rejects a requirement carrying `importance`.
- [ ] **Step 2: Run** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/processor`, expect FAIL.
- [ ] **Step 3: Rewrite** the `techStack` section: drop the three bullets, and add the platform rule and "1 to 3 main" (prompt only, no retry check). Keep the existing main and group examples. Update the golden labels in a separate commit (`test(golden): stack labels for v5`).
- [ ] **Step 4: Run**, expect PASS. Then run the paid evals together with location Task 10 Step 6, once for both changes. The new Twilio Flex and NetSuite cases read main as the platform.
- [ ] **Step 5: Commit** `feat(processor): stack requirements are main, must or nice, built on the platform`.
- [ ] **Step 6: Add to the location PR 3 body:**
  - the stack check after deploy: new platform jobs reject by rule 1;
  - spot-check 20 new readings for 1–3 sensible mains;
  - run `db:vocab techTags list` for new uncoded technologies.
