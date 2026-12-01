# Paused searches per channel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The LinkedIn job board, Indeed and Social posts searches each pause and resume on their own; post searches run while Gmail sends; Matches gets an Indeed tab with its own notice.

**Architecture:** One pause query returns `(userId, scope)` for scopes `board`, `indeed`, `posts`; builders pause against their channel's scope; per-scope Resume lives in a new engine-only `search_resumes` table. The engine API and client return one state per scope; each Matches tab's notice reads its own scope.

**Tech Stack:** Prisma Next contract + migrations (Postgres), NestJS engine, `@xjobs/engine-client`, Next.js App Router, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-paused-per-list-design.md`

## Global Constraints

- Scopes are exactly `'board' | 'indeed' | 'posts'` (the switch names `job_switch_first_seen` takes). Builder channel → scope: `LINKEDIN_JOB_BOARD`, `LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY` → `board`; `INDEED` → `indeed`; `LINKEDIN_POSTS` → `posts`; `GREEN_HOUSE`, `ASHBY` → none (never paused).
- A job belongs to scope `s` when `public.job_switch_first_seen(job, s) IS NOT NULL`; for activity only, a Junk post (`normalized_jobs.kind = 'post'`) also belongs to `posts`.
- Activity per scope: a decision (any source) or review choice counts for every scope its job belongs to; `boardSearchOnAt` / `indeedSearchOnAt` / `postSearchOnAt` of a published profile for its own scope; `publishedAt` for all three; a `search_resumes` row for its scope (the profile trigger writes all three on an edit).
- Gmail state at `t`: `none` (no `gmail_connections` row); `expired` (row `status = 'revoked'`, or `expiresAt <= t`); `paused` (otherwise, and `email_settings.paused` is true); `sending` (otherwise; no `email_settings` row counts as not paused). `sendingSince` and `email_runtime.sendingOn` are not read.
- Posts rule: `sending` → never paused; `expired` → paused when no posts signal in `(t − hours, t]`, no waiting role needed; `paused` / `none` → the waiting rule, as `board` and `indeed`.
- The pause query stays one SQL definition in `apps/xjobs/src/modules/activity/activity.sql.ts`, shared by collection, the posts budget and `GET /me/searches`.
- `search_resumes` is engine-only: RLS on, no policies, no grants.
- Migrations: after `pnpm --filter @xjobs/database db:migration:plan`, set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the new migration's `to`; keep every existing invariant and add each new rawSql `invariantId`. Then `pnpm db:reset` and `pnpm db:types` (CI diffs `database.types.ts`). Functions keep `SECURITY DEFINER` and `SET search_path = ''`, with fully qualified names.
- Notice copy (exact):
  - board — title `LinkedIn job board searches only you need are paused`, button `Resume job board searches`
  - indeed — title `Indeed searches only you need are paused`, button `Resume Indeed searches`
  - posts — title `Social post searches only you need are paused`, button `Resume post searches`
  - posts with `gmail = 'expired'`: description `Gmail stopped sending. Reconnect it, or mark a post.` plus a `Reconnect Gmail` link to the Sending page; with `gmail = 'paused'`: description `Sending is paused. Turn it back on, or mark a post.` plus a `Sending settings` link to the Sending page.
  - The other descriptions keep today's form: `No activity since <date>.` / `No recent activity.` then `Mark a job, or resume now.` (posts: `Mark a post, or resume now.`).
- UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens. Notices stay inside `<Suspense fallback={null}>` and render nothing on any engine error.
- PostgreSQL specs need `PROCESSOR_TEST_DATABASE_URL` (memory note `processor-test-db-recipe`); they skip without it, so run them, don't rely on CI skipping.

## Review Focus

1. A job seen by both the LinkedIn job board and Indeed: one decision keeps both scopes active, and it is listed in both tabs (Task 2 `a shared job's decision keeps board and indeed active`; Task 5 `lists a shared job in both tabs`).
2. A shared builder whose owners are paused in different scopes: a `board` builder pauses only when every owner is paused in `board` (Task 2 `a board builder ignores an owner paused only in posts`).
3. Gmail that expires mid-week with no posts activity: posts pause on the first tick after `expiresAt` + no signal, even with no waiting role (Task 3 `expired Gmail pauses posts with no waiting role`).
4. An old `/?job=<id>` link (webhook, email) to an Indeed-only job still opens the job (Task 5 `redirects an Indeed-only job link to the Indeed tab`).
5. Deploy day: nobody's pause state changes when the migration runs (Task 1 hand check `copies searchesResumedAt into all three scopes`).

---

## PR 1: engine, database and notices (branch `feat/paused-per-channel`)

### Task 1: `search_resumes` table, backfill, trigger, and readers moved (behaviour unchanged)

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (new `SearchResume` model; drop `User.searchesResumedAt` at line ~130 and its comment)
- Create: `libs/database/src/migrations/app/<timestamp>_search_resumes/` (planned by `db:migration:plan`, then rawSql ops added)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts` (regenerated), `libs/database/src/contract/contract.d.ts` / `contract.json` (emitted)
- Modify: `apps/xjobs/src/modules/activity/activity.sql.ts`, `apps/xjobs/src/modules/activity/activity.repository.ts`, `apps/xjobs/src/modules/users/testing/fakes.ts` (only if it references the column)
- Test: `apps/db-tests/src/paused-searches.db.spec.ts`, `apps/db-tests/src/channel-switches.db.spec.ts`, `apps/xjobs/src/modules/activity/activity.postgres.spec.ts`
- Create: `docs/roadmap/phase-3-find-quality/15-paused-per-channel.md` (status `**Planned.**`, links to spec and plan, owner's decisions as bullets, rollout checks from PR 1 Task 4 Step 6); add row 15 to `docs/roadmap/phase-3-find-quality/README.md` (`Planned`)

**Interfaces:**

- Produces: table `public.search_resumes ("userId" uuid, scope text, "resumedAt" timestamptz(3))`, primary key `("userId", scope)`, check `search_resumes_scope` = `scope IN ('board','indeed','posts')`, FK to `users` on delete cascade, RLS on, no policies. `users."searchesResumedAt"` no longer exists.
- Produces: `ActivityRepository.resume(userId, at)` still resumes every scope (Task 2 adds the scope).

- [ ] **Step 1: Failing tests**
  - `paused-searches.db.spec.ts`: rename the describe to `search_resumes`; `edit of a published profile writes all three scopes` (after an edit, service-role select of `search_resumes` for the user returns scopes `['board','indeed','posts']`, each `resumedAt` within the last minute); `a profile_skills change of a published profile writes all three scopes`; `an edit never moves resumedAt back` (seed a row with a future `resumedAt`, edit, value unchanged); `owner cannot read or write search_resumes` (authenticated select returns no rows, insert fails). Replace the old `owner cannot write searchesResumedAt` test.
  - `channel-switches.db.spec.ts:142`: seed through `search_resumes` instead of the dropped column.
  - The backfill can't be a db-test (the source column is gone after migrating); it is checked by hand in Step 4, `copies searchesResumedAt into all three scopes`.
  - `activity.postgres.spec.ts`: replace every write of `users."searchesResumedAt"` with inserts into `search_resumes` (all three scopes); existing test names and expectations unchanged.
- [ ] **Step 2: Run** `pnpm db:test` and the activity PostgreSQL spec (`PROCESSOR_TEST_DATABASE_URL=… npx vitest run --config apps/xjobs/vitest.config.mts src/modules/activity/activity.postgres.spec.ts` from `apps/xjobs`). Expected: the new tests FAIL (no table).
- [ ] **Step 3: Implement**
  - Contract: `SearchResume` model as in Interfaces (`@@id([userId, scope])`, `@@check`, `@@map("search_resumes")`, `@@rls`); relation on `User`. Drop `searchesResumedAt`.
  - Plan the migration, then add rawSql ops in this order, each with its own `invariantId`: (1) backfill: one `INSERT INTO public.search_resumes … SELECT u.id, s.scope, u."searchesResumedAt" FROM public.users u CROSS JOIN unnest(ARRAY['board','indeed','posts']) AS s(scope) WHERE u."searchesResumedAt" IS NOT NULL`, after the table is created and before the column drop (reorder the planned ops so the drop runs last); (2) `bump_profile_match_version` copied whole from `20261130T0858_channel_switches/migration.ts` (the latest definition) with both `UPDATE public.users SET "searchesResumedAt" = now() …` statements replaced by an upsert of all three scopes: `INSERT INTO public.search_resumes ("userId", scope, "resumedAt") SELECT …, s.scope, now() FROM unnest(ARRAY['board','indeed','posts']) AS s(scope) ON CONFLICT ("userId", scope) DO UPDATE SET "resumedAt" = GREATEST(public.search_resumes."resumedAt", EXCLUDED."resumedAt")`.
  - `activity.sql.ts`: the resume signal reads `EXISTS (SELECT 1 FROM public.search_resumes sr WHERE sr."userId" = u.id AND sr."resumedAt" > w."since" AND sr."resumedAt" <= w."at")` (any scope, for now).
  - `activity.repository.ts`: `lastActiveAt` reads `(SELECT max(sr."resumedAt") FROM public.search_resumes sr WHERE sr."userId" = u.id)` in place of `u."searchesResumedAt"`; `resume` upserts all three scopes with `GREATEST`, never moving a row back.
- [ ] **Step 4: Run** `pnpm db:reset`, `pnpm db:types`, the two db-test files, the activity PostgreSQL spec, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS. Check `copies searchesResumedAt into all three scopes` by hand: on a database at the previous migration, set one user's `searchesResumedAt`, run `pnpm db:migrate`, select that user's `search_resumes` rows (three, same `resumedAt`); paste the queries and output into the report.
- [ ] **Step 5: Commit** `feat(database): search_resumes per scope, replacing searchesResumedAt`.

### Task 2: Pause per scope (waiting rule for all three scopes)

**Files:**

- Modify: `apps/xjobs/src/modules/activity/activity.sql.ts`, `activity.repository.ts`, `searches.controller.ts`, `dto/searches-state.response.dto.ts`, `testing/fakes.ts`, `index.ts`
- Test: `apps/xjobs/src/modules/activity/activity.postgres.spec.ts`, `searches.controller.spec.ts`; callers' specs only if they break (`collection.service.spec.ts`, `posts-budget.service.spec.ts`)

**Interfaces:**

- Consumes: `search_resumes` (Task 1).
- Produces (exported from `src/modules/activity`):
  - `type SearchScope = 'board' | 'indeed' | 'posts'`, `const SEARCH_SCOPES: readonly SearchScope[] = ['board', 'indeed', 'posts']`
  - `scopeOfChannel(channel: Channel): SearchScope | null` (the Global Constraints map)
  - `pausedScopesCte(raw, at, hours): Cte` → `paused_scopes ("userId", scope)`, replacing `pausedUsersCte`
  - `pausedBuildersCte(raw)` keeps `(id, channel)`, now after `paused_scopes`
  - `ActivityRepository.pausedBuilderIds(channel, at, hours)` unchanged signature
  - `ActivityRepository.userStates(userId, at, hours): Promise<Record<SearchScope, SearchesState>>` (replaces `userState`)
  - `ActivityRepository.resume(userId, scope: SearchScope, at): Promise<void>`
  - `GET /me/searches` → `{ board: View, indeed: View, posts: View }`, `View = { paused: boolean; lastActiveAt: string | null }`; `POST /me/searches/resume` body `{ scope }` (400 on a missing or unknown scope) → the same shape after the resume.

- [ ] **Step 1: Failing tests** in `activity.postgres.spec.ts` (`pausedBuilderIds` per channel, `userStates` per scope):
  - `pauses board but not indeed when only a board match waits` (board-only job waiting 25 h, no signal: `pausedBuilderIds(LINKEDIN_JOB_BOARD)` holds the user's board builder, `pausedBuilderIds(INDEED)` is empty).
  - `a decision on an Indeed-only job keeps indeed active, not board` (waiting board match and waiting Indeed match, a decision 1 h ago on another Indeed-only job: board builder paused, Indeed builder not).
  - `a shared job's decision keeps board and indeed active` (job with raw items from both `LINKEDIN_JOB_BOARD` and `INDEED`).
  - `a decision on a Junk post keeps posts active` (`kind = 'post'` job decided 1 h ago; waiting post role; posts builder not paused).
  - `a post switch turn-on keeps only posts active`; `publishing keeps all three active`; `a resume of posts keeps only posts active`.
  - `a waiting match counts for a scope only while that switch is on` (board switch off, Indeed on, job seen by both: waits only for indeed).
  - `a board builder ignores an owner paused only in posts` (two owners of one board builder: A paused in board, B paused only in posts and active in board → builder not paused).
  - `never pauses Greenhouse or Ashby builders` (owner paused in all scopes: `pausedBuilderIds(GREEN_HOUSE)` and `(ASHBY)` empty).
  - `userStates: lastActiveAt per scope` (a decision on a board-only job sets only `board.lastActiveAt`; a posts resume only `posts`; `publishedAt` all three).
  - Keep every existing test, rewritten per scope where it asserted the per-user pause.
  - `searches.controller.spec.ts`: `GET returns the three scopes`; `POST resume passes the scope`; `POST resume rejects an unknown scope with 400`.
- [ ] **Step 2: Run** the activity PostgreSQL spec and `npx nx test xjobs -- src/modules/activity`. Expected: new tests FAIL.
- [ ] **Step 3: Implement** `pausedScopesCte`: `users × SEARCH_SCOPES × window`; keep PR #184's waiting-match filters whole and add `public.job_switch_first_seen(m."jobId", s.scope) IS NOT NULL` and the profile's switch for `s.scope` (`CASE s.scope WHEN 'board' THEN p."boardSearch" WHEN 'indeed' THEN p."indeedSearch" ELSE p."postSearch" END`); each signal filtered to jobs in scope as Global Constraints say (a decision or review on job `J` counts when `job_switch_first_seen(J, s.scope) IS NOT NULL OR (s.scope = 'posts' AND J.kind = 'post')`); the switch on-time is the scope's own; resume reads `search_resumes` for `s.scope`. `pausedBuildersCte` maps `q.channel` to a scope with a SQL `CASE` mirroring `scopeOfChannel` (no scope → never paused) and requires every owner in `paused_scopes` for that scope. `userStates` returns, per scope, `paused` = scope paused AND one of the user's builders of that scope is paused, and `lastActiveAt` from the same per-scope signals. Update the doc comments: the CTE's comment is the definition. Validate the resume body with the project's DTO/validation pattern (`class-validator` `@IsIn(SEARCH_SCOPES)`).
- [ ] **Step 4: Run** the activity PostgreSQL spec, `npx nx test xjobs`, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(activity): pause and resume per search scope`.

### Task 3: Posts follow Gmail

**Files:**

- Modify: `apps/xjobs/src/modules/activity/activity.sql.ts`, `activity.repository.ts`, `searches.controller.ts`, `dto/searches-state.response.dto.ts`, `testing/fakes.ts`
- Test: `activity.postgres.spec.ts`, `searches.controller.spec.ts`

**Interfaces:**

- Consumes: Task 2's `pausedScopesCte`, `userStates`.
- Produces: `type GmailState = 'none' | 'sending' | 'expired' | 'paused'`; `gmailStatesCte(raw, at): Cte` → `gmail_states ("userId", gmail)` (one row per user with a connection; absent means `none`), spliced before `paused_scopes`; `userStates(...)` returns `posts: SearchesState & { gmail: GmailState }`; `GET /me/searches` `posts.gmail`.

- [ ] **Step 1: Failing tests** in `activity.postgres.spec.ts`:
  - `Gmail sending keeps posts running with a waiting role and no activity`.
  - `a connected Gmail with sendingSince null counts as sending`.
  - `expired Gmail pauses posts with no waiting role` (`expiresAt` 1 h before `at`, no post roles at all, no posts signal: posts builder paused).
  - `expired Gmail with a posts decision in the span keeps posts running`.
  - `a revoked Gmail counts as expired`.
  - `Gmail with sending paused follows the waiting rule` (no waiting role → not paused; waiting role 25 h → paused), for both `pausedReason` `user` and `burst`.
  - `no Gmail row follows the waiting rule` (today's posts tests cover it: keep them).
  - `Gmail never affects board or indeed`.
  - `userStates: posts.gmail is each of none, sending, expired, paused`.
  - `searches.controller.spec.ts`: `GET returns posts.gmail`.
- [ ] **Step 2: Run** the activity PostgreSQL spec. Expected: new tests FAIL.
- [ ] **Step 3: Implement** `gmailStatesCte` from `gmail_connections` left-joined to `email_settings`, with the Global Constraints' order of cases (`expired` before `paused`); in `paused_scopes`, for `s.scope = 'posts'`: `sending` → excluded; `expired` → the waiting-match condition is replaced by true; otherwise unchanged.
- [ ] **Step 4: Run** the activity PostgreSQL spec, `npx nx test xjobs`, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(activity): post searches run while Gmail sends`.

### Task 4: Client and per-scope notices on Job board and Social posts

**Files:**

- Modify: `libs/engine-client/src/client.ts` (`SearchesStateView`, `parseSearchesState`, `resumeSearches`), `libs/engine-client/src/client.spec.ts`
- Modify: `apps/web/src/components/matches/searches-notice.tsx`, `paused-notice.tsx`, `apps/web/src/app/(app)/searches-actions.ts`, `apps/web/src/app/(app)/page.tsx`, `apps/web/src/app/(app)/posts/page.tsx`
- Test: `searches-notice.spec.tsx`, `paused-notice.spec.tsx`, `searches-actions.spec.ts`, `apps/web/src/app/(app)/page.spec.tsx`, `apps/web/src/app/(app)/posts/page.spec.tsx`
- Modify: `docs/roadmap/phase-3-find-quality/15-paused-per-channel.md` (PR 1 built); any doc under `docs/` that names `searchesResumedAt` or the single `{ paused, lastActiveAt }` shape (`git grep` both; specs and plans are history, leave them)

**Interfaces:**

- Consumes: Task 2/3 API shapes.
- Produces:
  - `type ScopeStateView = { paused: boolean; lastActiveAt: string | null }`; `SearchesStateView = { board: ScopeStateView; indeed: ScopeStateView; posts: ScopeStateView & { gmail: 'none' | 'sending' | 'expired' | 'paused' } }`; `resumeSearches(scope: 'board' | 'indeed' | 'posts')` posts `{ scope }`.
  - `SearchesNotice({ scope }: { scope: SearchScope })`, `PausedNotice({ scope, lastActiveAt, gmail? })`, `resumeSearchesAction(scope): Promise<{ ok: boolean }>` revalidating the scope's tab path (`board` → `/`, `indeed` → `/indeed`, `posts` → `/posts`). Web keeps its own `SearchScope` type next to the action (the engine's isn't importable).

- [ ] **Step 1: Failing tests**
  - `client.spec.ts`: `searchesState maps the three scopes`; `searchesState rejects a body without posts.gmail` (→ the client's malformed-response result, as other parsers do); `resumeSearches posts the scope`.
  - `paused-notice.spec.tsx`: for each scope, the exact title and button from Global Constraints; `posts with gmail expired shows Reconnect Gmail linking to the Sending page`; `posts with gmail paused shows Sending settings`; `resume calls the action with its scope`.
  - `searches-notice.spec.tsx`: `renders the posts notice only when posts is paused` (board paused, posts not → nothing for `scope="posts"`); `renders nothing on an engine error`.
  - `page.spec.tsx` (Matches): the notice slot renders the board notice (`Resume job board searches`); `posts/page.spec.tsx`: the posts notice (`Resume post searches`).
  - `searches-actions.spec.ts`: `resumes the given scope and revalidates its tab`.
- [ ] **Step 2: Run** `npx vitest run` for those web spec files (from `apps/web`) and `npx nx test engine-client`. Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces; find the Sending page's route by grepping `apps/web/src/app/(app)/preferences` for the Gmail connect page and link there.
- [ ] **Step 4: Run** the specs, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): per-channel paused notices`.
- [ ] **Step 6: Rollout checks in the PR body** (owner runs on dev after merge and deploy): (1) the migration applied and `search_resumes` holds three rows per user who had `searchesResumedAt`; (2) on the next ticks each builder's `pausedAt` follows its scope; (3) Resume on Social posts wakes only the posts builders; (4) with Gmail connected, posts builders stay unpaused with no activity; after the 2026-12-07 expiry without reconnect, they pause within a tick + 24 h.

## PR 2: Indeed tab (branch `feat/matches-indeed-tab`, from `main` after PR 1 merges)

### Task 5: Matches gets an Indeed tab

**Files:**

- Create: `apps/web/src/app/(app)/indeed/page.tsx`, `apps/web/src/app/(app)/indeed/page.spec.tsx`
- Create: `apps/web/src/lib/matches/scope.ts` (+ `scope.spec.ts`)
- Modify: `apps/web/src/app/(app)/page.tsx` (extract the shared loading into a function both pages call, e.g. `apps/web/src/app/(app)/matches-page.tsx` `MatchesPage({ scope, searchParams })`), `apps/web/src/components/matches/source-switch.tsx` (+ spec), `apps/web/src/app/(app)/posts/page.tsx` (switch condition), `apps/web/src/app/(app)/actions.ts` (revalidate `/indeed` wherever `/` is revalidated)
- Modify: `docs/roadmap/phase-3-find-quality/15-paused-per-channel.md` and the README row (built, both PRs)

**Interfaces:**

- Consumes: `SearchesNotice({ scope })` (Task 4).
- Produces: `inScope(job: { channels: string[] }, scope: 'board' | 'indeed'): boolean` in `lib/matches/scope.ts`: `board` when any channel is a LinkedIn job-board channel (`isLinkedinJobBoard`), `GREEN_HOUSE` or `ASHBY`; `indeed` when any channel is `INDEED`. `SourceSwitch({ current, tabs })` with `current: 'job_board' | 'indeed' | 'posts'` and `tabs: { indeed: boolean; posts: boolean }`; items in order Job board `/`, Indeed `/indeed`, Social posts `/posts`.

- [ ] **Step 1: Failing tests**
  - `scope.spec.ts`: `a LinkedIn-only job is board, not indeed`; `an Indeed-only job is indeed, not board`; `lists a shared job in both tabs` (channels `['LINKEDIN_JOB_BOARD','INDEED']` → both true); `a Greenhouse or Ashby job is board`; `a trial actor channel is board`.
  - `source-switch.spec.tsx`: `shows Indeed only when tabs.indeed`; `marks the current tab`.
  - `indeed/page.spec.tsx`: `lists only Indeed jobs` (view gets the Indeed job and the shared one, not the LinkedIn-only one); `passes the indeed notice` (`Resume Indeed searches` after streaming, engine mocked as in `posts/page.spec.tsx`); `renders without waiting on the engine`.
  - `page.spec.tsx` (Matches): `lists only job board jobs` (Indeed-only job absent, shared present); `redirects an Indeed-only job link to the Indeed tab` (`/?job=<id>` whose rows' channels are only `INDEED` → `redirect('/indeed?job=<id>')`, other params kept); `shows the switch when only Indeed is on`.
- [ ] **Step 2: Run** those spec files from `apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement**: both pages call the shared function, which filters list rows with `inScope` before `groupByJob`, picks the scope's notice, and builds `SourceSwitch` from the profiles (`indeed`: any profile with `indeedSearch`; `posts`: any with `postSearch`; the switch shows when either is true). The redirect sits beside the existing `decidedJobHref` redirect and runs only on `/`. `listingSearchesOff` on the Indeed tab means no published profile has Indeed on.
- [ ] **Step 4: Run** the specs, then `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): Indeed tab in Matches`.
