# Recent and Top sorting, week tab of older jobs: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Matches lists sort by Recent (default, newest posted) or Top (today's tier order), and the second time tab shows only jobs older than 24 hours.

**Architecture:** `match_list_page` gains a trailing `p_sort` (`'recent'` default) and its `'7d'` window drops the 24-hour rows; under Recent each row carries tier 9 and missing 99, so the existing keyset cursor pages correctly. The web adds `sort` to the URL state, `ListParams` and the list cache key, a `Select` beside the time tabs on the Matches list, and derives the older tab's count as week less 24 hours.

**Tech Stack:** Postgres SQL functions via Prisma raw-SQL migrations, Supabase RPC, Next.js + TanStack Query, Vitest (`apps/db-tests` against the local Supabase stack, `apps/web` unit and component specs).

**Spec:** `docs/superpowers/specs/2026-12-16-week-tab-older-only-design.md`

Work in the worktree `/home/lab/apps/10xjobs-week-tab`, branch `feat/week-tab-older`. One PR to `main`.

## Global Constraints

- Sort values: `'recent' | 'top'`; Recent is the default everywhere. URL: `sort=top`, Recent left out.
- Sort labels: "Recent", "Top". Time tab labels: "Last 24 hours (n)" and "1–7 days ago (n)" (an en dash).
- Top order is unchanged: `tier, missing, k1 DESC, k2 DESC, jobId`. Recent: `k1 DESC, k2 DESC, jobId`.
- Only the `matches` list has a sort. Every other list keeps its order, its params carry `sort: 'recent'`, and a `sort=top` in its URL is ignored.
- The `'24h'` window is unchanged (`in24h`). The `'7d'` window is `NOT in24h`. The data window stays 7 days.
- Counts: the RPC and the `Counts` cache shape keep `'24h'` and `'7d'` = whole week. Only the tab label shows week less 24 hours. List counts (Matches, Review, …) show the whole week.
- The web deploys before the database migrates: send `p_sort` only when it is `'top'`.
- UI only from `components/ui` and theme tokens (`apps/web/DESIGN.md`), fitting at 360 px.
- Migrations: create with `pnpm --filter @xjobs/database exec prisma migration new --name <slug>`, edit only the `operations` getter, self-emit with `node <package>/migration.ts`. Same-hash raw-SQL shape as `libs/database/src/migrations/app/20261213T0048_stack_missing/migration.ts` (function ops with an invariant id). Add the new invariant to `libs/database/src/migrations/app/refs/db.json`, keeping every existing one. Regenerate `libs/database/src/supabase/database.types.ts` with `pnpm db:types` (CI diffs it).

## Review Focus

1. Paging under Recent across jobs of mixed tiers: no gap and no repeat at the page boundary (the cursor carries tier 9 / missing 99). Test in Task 1.
2. A stale `sort=top` in the URL on Review, Held, Disqualified or Junk: the list reads with Recent params and no second cache entry is made. Test in Task 3.
3. Leaving a job (dismiss/apply) while the Top list is the one on screen: the job leaves the cached pages of both sorts and both windows, and counts drop once. Test in Task 2.
4. Switching the sort keeps the tab, profile, source and selected job. Test in Task 3.
5. The filtered-empty check on the older tab uses week less 24 hours, so an empty older tab with only 24-hour jobs never says "Clear filters". Test in Task 4.

---

### Task 1: `match_list_page` takes `p_sort`, `'7d'` means older than 24 hours

**Files:**
- Create: `libs/database/src/migrations/app/<timestamp>_list_sort_week/` (via `prisma migration new --name list_sort_week`)
- Modify: `libs/database/src/migrations/app/refs/db.json` (add `list-sort-week-page`)
- Modify: `libs/database/src/supabase/database.types.ts` (regenerated)
- Test: `apps/db-tests/src/match-list-page.db.spec.ts`

**Interfaces:**
- Produces: `public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid, p_source text, p_after_k1 timestamptz, p_after_k2 timestamptz, p_after_job uuid, p_limit integer, p_after_tier smallint, p_after_missing smallint, p_sort text DEFAULT 'recent')`, same return columns as today. Under `'recent'` the returned `tier` is 9 and `missing` 99 on every row, and `tierReason` stays as computed (cards keep the tier label). An unknown `p_sort` returns no rows, like an unknown window.

- [ ] **Step 1: Update and add the failing tests**

In the spec's `PageArgs` add `sort?: 'recent' | 'top'`. In `args` add `p_sort: p.sort ?? 'recent'`. Then:
  - Pass `sort: 'top'` in the two existing sort tests ("matches sort by location tier…", "matches at one tier sort by fewest missing technologies…") and in "a job's missing count is its best row's at the chosen tier". Their assertions stay as they are.
  - `it('matches under recent sort newest first whatever the tier; every row has tier 9 and missing 99')`: seed the four jobs of the tier test (A tier 3 newest, B tier 1 oldest, C tier 2, D none). Give C and D explicit posted times between A's and B's, with C newer than D. Expect ids `[A, C, D, B]`, `tier` all 9, `missing` all 99, and A's `tierReason` still set.
  - `it('recent paging over mixed tiers: pages of 2 follow the full order with no gap or repeat')`: the same four jobs, read with `limit: 2`, then `after` built from the last row (`tier`, `missing`, `k1`, `k2`, `jobId`). Expect the concatenation to equal the one-read order.
  - `it('an unknown sort returns no rows')`: `sort: 'oldest' as never` gives `[]`.
  - Change "24h window keeps jobs posted within 24 hours…": the `'7d'` expectation becomes `[old.jobId]` only, and rename the test to `'24h window keeps jobs posted within 24 hours; 7d keeps only the older ones'`.
  - `it('posts junk 7d window leaves out junk first seen within 24 hours')`, next to the junk 24h test, in the same style.

- [ ] **Step 2: Run and see them fail**

Run: `pnpm db:test -- match-list-page` (local stack up: `pnpm db:start`).
Expected: the new tests and the changed 24h test FAIL (unknown argument `p_sort`).

- [ ] **Step 3: Write the migration**

One op, invariant `list-sort-week-page`, function id `functions.match_list_page_sort`, label `match_list_page: p_sort (recent default) and 7d is older than 24 hours`. Copy `matchListPage` from `20261213T0048_stack_missing`. Drop the old 11-argument signature and create the 12-argument one. Add `AND p_sort IN ('recent', 'top')`. Replace `(p_window = '7d' OR k."in24h")` with `(CASE WHEN p_window = '24h' THEN k."in24h" ELSE NOT k."in24h" END)`. Read the rows through a subquery that sets `tier` to `CASE WHEN p_sort = 'top' THEN k.tier ELSE 9 END` and `missing` likewise (99), then keep the existing cursor predicate and `ORDER BY` over those columns. Recent then orders by `k1 DESC, k2 DESC, jobId` with no second code path. Keep the REVOKE from `PUBLIC, anon` and the GRANT to `authenticated` on the new signature. Self-emit. Add the invariant to `refs/db.json`.

- [ ] **Step 4: Apply and regenerate**

Run: `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:migrate`, then `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types`.
Expected: the migration applies (not "Already up to date"). `database.types.ts` shows `p_sort?: string` on `match_list_page`.

- [ ] **Step 5: Run the db tests**

Run: `pnpm db:test -- match-list`
Expected: PASS, `match-list-counts` included and unchanged.

- [ ] **Step 6: Commit**

```bash
git add libs/database apps/db-tests/src/match-list-page.db.spec.ts
git commit -m "feat(database): match_list_page sorts recent or top; 7d window is older than 24 hours"
```

### Task 2: Sort in the list params, cache key and page read

**Files:**
- Modify: `apps/web/src/lib/lists/keys.ts`, `fetch.ts`, `cache-edits.ts`, `use-list-decisions.ts`
- Test: `apps/web/src/lib/lists/fetch.spec.ts`, `cache-edits.spec.ts`, and `use-list-decisions` spec if one exists

**Interfaces:**
- Consumes: Task 1's `p_sort`.
- Produces: in `keys.ts`, `export type ListSort = 'recent' | 'top'` and `ListParams.sort: ListSort`. `listKey(p)` returns `['list', p.scope, p.list, p.window, p.profile, p.source, p.sort]`: appended last, so the positional reads in `dropJob` stay valid. `countsKey` is unchanged (counts do not depend on the sort).

- [ ] **Step 1: Failing tests**
  - fetch.spec: `it('sends p_sort only for top')`: with `sort: 'top'` the rpc args contain `p_sort: 'top'`. With `'recent'` they have no `p_sort` key.
  - cache-edits.spec: `it('removeJob takes the job out of both sorts and both windows, lowering counts once')`: seed cached pages for `recent/24h` and `top/24h` holding the job, plus counts `{ '24h': 3, '7d': 5 }`. After `removeJob`, neither page holds it and the counts are `{ '24h': 2, '7d': 4 }`. The undo restores both pages and the counts.
  - cache-edits.spec: `dropJob` over cached `top` and `recent` entries of one list removes the job from both, with counts lowered once.

- [ ] **Step 2: Run and see them fail**

Run: `npx nx test web -- lists`
Expected: FAIL.

- [ ] **Step 3: Implement**

`fetchListPage` spreads `...(p.sort === 'top' ? { p_sort: 'top' } : {})`. `removeJob` loops over both sorts × both windows. Its `seen`/`in24h` logic must count the job once, whatever number of caches hold it. `dropJob` passes `sort: 'recent'` (removeJob covers both). `use-list-decisions` cancels `listKey` for both sorts × both windows in the non-everywhere branch. Every other `ListParams` literal in `lib/lists` and its specs gets `sort`.

- [ ] **Step 4: Run tests**

Run: `npx nx test web -- lists` then `npx nx typecheck web`.
Expected: PASS. Typecheck errors are left only in the view-state and view files Task 3 fixes. Fix any outside those files here.

- [ ] **Step 5: Commit**: `feat(web): list params, key and page read carry the sort`

### Task 3: Sort in the URL state of both pages

**Files:**
- Modify: `apps/web/src/lib/matches/view-state.ts`, `apps/web/src/lib/posts/view-state.ts`, the posts `toParams` in `apps/web/src/components/posts/posts-view.tsx`
- Test: `apps/web/src/lib/matches/view-state.spec.ts`, `apps/web/src/lib/posts/view-state.spec.ts`

**Interfaces:**
- Consumes: `ListSort` from Task 2.
- Produces: `ViewState.sort: ListSort` and `PostsViewState.sort: ListSort`, default `'recent'`. Reading takes `'top'` or `'recent'`, else the default. The href writers set `sort` only when it is not the default. `matchesListParams(scope, s)` and the posts `toParams` set `sort: s.list === 'matches' ? s.sort : 'recent'`.

- [ ] **Step 1: Failing tests** (both view-state specs):
  - `?sort=top` reads `'top'`; no param or `?sort=bogus` reads `'recent'`.
  - The href of a state with `sort: 'recent'` has no `sort`; with `'top'` it has `sort=top`. A state with `tab: '7d'`, a profile, a source, a job and `sort: 'top'` round-trips unchanged through href → read.
  - `matchesListParams('board', { ...state, list: 'review', sort: 'top' }).sort === 'recent'`, and `'top'` on `list: 'matches'`.

- [ ] **Step 2: Run, see failures**: `npx nx test web -- view-state`

- [ ] **Step 3: Implement** to the interface above.

- [ ] **Step 4: Run tests**: `npx nx test web -- view-state`, expected PASS.

- [ ] **Step 5: Commit**: `feat(web): sort in the matches and posts URL state`

### Task 4: Sort control, tab label, older count and empty states

**Files:**
- Modify: `apps/web/src/components/matches/match-filters.tsx`, `match-empty.tsx`, `matches-view.tsx`, `apps/web/src/components/posts/posts-view.tsx`
- Create: `apps/web/src/lib/lists/tab-count.ts`
- Test: `apps/web/src/components/matches/matches-view.spec.tsx`, `match-empty` cases in that spec or a sibling, `apps/web/src/lib/lists/tab-count.spec.ts`, the posts-view spec if present

**Interfaces:**
- Consumes: Task 3's `state.sort`, Task 2's counts shape.
- Produces: `tabCount(c: { '24h': number; '7d': number }, tab: Tab): number`, which returns `c['24h']` for `'24h'` and `max(0, c['7d'] - c['24h'])` for `'7d'`. `MatchFilters` gains `sort: ListSort | null` (null hides the control) and `onSort: (sort: ListSort) => void`.

- [ ] **Step 1: Failing tests**
  - tab-count.spec: `{ '24h': 3, '7d': 10 }` gives 3 and 7. `{ '24h': 4, '7d': 3 }` (a stale cache) gives 0 for `'7d'`.
  - matches-view.spec:
    - The tabs read "Last 24 hours (3)" and "1–7 days ago (7)" for counts `{ '24h': 3, '7d': 10 }`.
    - On the Matches list a "Sort" select shows "Recent". Choosing "Top" pushes a URL with `sort=top` that keeps `tab`, `profile`, `source` and `job`.
    - On the Review list there is no sort select.
    - The older tab with a source filter, whose all-sources counts are `{ '24h': 2, '7d': 2 }`, shows the plain empty state, not "Clear filters".
  - match-empty: the 24-hour empty action link reads "1–7 days ago". The `no-matches-7d` title reads "No matches from 1–7 days ago".
  - posts-view: the Matches list shows the sort select, and Junk does not.

- [ ] **Step 2: Run, see failures**: `npx nx test web -- matches posts tab-count`

- [ ] **Step 3: Implement**
  - `MatchFilters`: the second trigger becomes `1–7 days ago ({counts['7d']})`. Add the `Select` (from `components/ui/select`, `aria-label="Sort"`, items Recent and Top) on the tabs' row, or beside it when 360 px is too narrow. It is hidden when `sort` is null or `sourceItems` is null (a draft).
  - `matches-view` and `posts-view`: pass `tabCount(...)` for both tab counts (list counts stay `['7d']`). Pass `sort={state.list === 'matches' ? state.sort : null}` and `onSort={(sort) => go({ sort })}`. `FilteredEmpty` checks `tabCount(data[params.list], params.window) > 0`.
  - `match-empty`: the action text becomes "1–7 days ago". The 7d titles become: `no-matches-7d` "No matches from 1–7 days ago", `no-held-7d` "Nothing held from 1–7 days ago", `no-review-7d` "Nothing to review from 1–7 days ago", `no-disqualified-7d` "Nothing disqualified from 1–7 days ago", `no-junk-7d` "No junk from 1–7 days ago". Descriptions stay.

- [ ] **Step 4: Run all web checks**

Run: `npx nx run-many -t lint test typecheck build -p web`
Expected: PASS.

- [ ] **Step 5: Check at 360 px**

Run the web app against the local stack (`run` skill). Open `/` at 360 px wide, then 1280 px. Expected: the tabs and the Sort select fit with no overflow, and Top reorders by tier with the tier labels shown.

- [ ] **Step 6: Commit**: `feat(web): Recent and Top sort, and a 1–7 days ago tab`

### Task 5: PR

- [ ] Run `npx nx affected -t lint test build typecheck` and `pnpm db:test`, both PASS.
- [ ] `git push -u origin feat/week-tab-older`, then `gh pr create` to `main`. In the body, give the rollout: the web deploys first, and Top errors until the engine deploy migrates dev (Recent keeps today's order meanwhile). After the deploy, the owner checks on dev: Matches opens on Recent newest first, Top matches the old order, and the "1–7 days ago" tab has no job under 24 hours.
