# One week list Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every list page (job board, Indeed, posts) shows one list of the last 7 days with no time tabs. Recent is the default sort and Top stays available.

**Architecture:** One same-hash migration puts `match_list_page`'s `'7d'` window back to the whole week (the pre-#260 predicate). The function keeps its signature, its grants and the generated types. The web app drops the window everywhere: list params, cache keys, URL state, tabs, per-window empty states and per-window count edits. The web always sends `p_window: '7d'`.

**Tech Stack:** Postgres SQL functions via Prisma raw-SQL migrations, Supabase RPC, Next.js and TanStack Query, Vitest (`apps/db-tests` against the local Supabase stack, plus `apps/web` specs).

**Spec:** `docs/superpowers/specs/2026-12-17-one-week-list-design.md`

## Global Constraints

- One list per list type covering the last 7 days, for Matches, Held, Review, Disqualified and Junk, on `/`, `/indeed` and `/posts`.
- Recent (newest posted first) is the default. Top stays on Matches only, as #260 built it.
- The "New" badge is unchanged (posted in the last 12 hours). No day dividers and no seen state.
- A stale `tab=` in a URL is ignored, and the page never writes one.
- While the web is deployed but the database not yet migrated, the list must not error. It may show only jobs older than 24 hours.
- **Migrations:**
  - Create with `pnpm --filter @xjobs/database exec prisma migration new --name one_week_list`.
  - Edit only the `operations` getter, then self-emit with `node <dir>/migration.ts`.
  - Same-hash shape as `libs/database/src/migrations/app/20261216T0904_list_sort_week/migration.ts`. The start and end snapshot is the current `refs/db.json` hash (`bd0137de…`), not `14fc5b9a…`.
  - Add the invariant to `libs/database/src/migrations/app/refs/db.json`, keeping every existing one.
- UI is built only from `components/ui` and theme tokens (`apps/web/DESIGN.md`).

## Review Focus

1. **The deploy gap:** the new web against a database still on #260 sends `p_window: '7d'` and gets jobs older than 24 hours with no error. Task 1's database test pins the new meaning. Task 2's fetch spec pins that `p_window` is always `'7d'`.
2. **Old links:** `/?tab=24h&job=<id>` or `/posts?tab=7d&list=held` opens the one list with the job or list kept. The next href written has no `tab`. View-state specs in Task 2 cover this.
3. **Top paging across the week:** a cursor from page 1 under Top continues with jobs from both under and over 24 hours, with no repeats. Covered by the db test in Task 1.
4. **Leaving a job and undoing:** leaving takes the job out of both sorts' cached pages and lowers the list's count by exactly 1 (never below 0). Undo restores both. Covered by the cache-edits spec in Task 2.
5. **The filtered-empty check:** "Clear filters" shows only when the list's all-sources week count is above 0. Covered by the matches-view spec in Task 2.

---

### Task 1: `match_list_page` reads the whole week

**Files:**

- Create: `libs/database/src/migrations/app/<timestamp>_one_week_list/` (via `prisma migration new`)
- Modify: `libs/database/src/migrations/app/refs/db.json` (add `one-week-list-page`)
- Modify: `libs/database/src/migrations-step/plan-steps.spec.ts` (the real-history test's invariant count goes up by 1, from 118 to 119)
- Test: `apps/db-tests/src/match-list-page.db.spec.ts`

**Interfaces:**

- Produces: `match_list_page(...)`, with the same 12 arguments and return columns. `p_window = '7d'` returns every row of `match_list_filtered` (under and over 24 hours), and `'24h'` still returns only `in24h` rows. Any other window returns no rows. Generated types are unchanged.

- [ ] **Step 1: Update the db tests.** In `match-list-page.db.spec.ts`, change the #260 window tests:
  - `'7d'` returns both a job posted 2h ago and one posted 3 days ago, ordered newest first under Recent.
  - `'7d'` under Top pages with `p_limit: 1` across a tier-1 job older than 24 hours and a tier-2 job under 24 hours, and returns each exactly once in tier order.
  - `'24h'` still returns only the 2h job.
  - `p_window: 'bogus'` returns no rows.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm db:test -- match-list-page` (local stack up: `pnpm db:start`). Expected: the `'7d'` tests FAIL, because `'7d'` lacks the 2h job.
- [ ] **Step 3: Write the migration.**
  - One `rawSql` op with id `functions.match_list_page_week`, invariant `one-week-list-page`, label `match_list_page: 7d is the whole week again (one list, no time tabs)`.
  - Its SQL is `CREATE OR REPLACE FUNCTION` with the exact body from `20261216T0904_list_sort_week`, with one change: `(CASE WHEN p_window = '24h' THEN k."in24h" ELSE NOT k."in24h" END)` becomes `(p_window = '7d' OR k."in24h")`.
  - Update the comment above it. No DROP, REVOKE or GRANT: `CREATE OR REPLACE` keeps the grants.
  - Self-emit, then add the invariant to `refs/db.json`.
- [ ] **Step 4: Migrate and check the types.** Run `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:migrate`, then the same prefix with `pnpm db:types`. Expected: the migration applies (not "Already up to date"), and `git diff libs/database/src/supabase/database.types.ts` is empty.
- [ ] **Step 5: Run the tests and see them pass.** Run `pnpm db:test -- match-list` and `pnpm --filter @xjobs/database test`. Expected: PASS, with plan-steps reporting 119 invariants, every step ≤ 8.
- [ ] **Step 6: Commit** with `feat(database): match_list_page's week window is the whole week again`.

### Task 2: One list in the web app

The window type is threaded through the lib layer and the components, so this task changes them together. It ends with green typecheck and specs.

**Files:**

- Modify: `apps/web/src/lib/lists/keys.ts`, `fetch.ts`, `cache-edits.ts`, `use-list-decisions.ts`
- Delete: `apps/web/src/lib/lists/tab-count.ts` and `tab-count.spec.ts`
- Modify: `apps/web/src/lib/matches/group.ts` (delete `Tab`), `lib/matches/view-state.ts`, `lib/posts/view-state.ts`
- Modify: `apps/web/src/components/matches/match-filters.tsx`, `match-empty.tsx`, `matches-view.tsx`; `components/posts/posts-view.tsx`, `post-section.tsx`; `components/lists/list-page-loading.tsx` and its callers
- Test: the specs beside each file above (`keys.spec.ts`, `fetch.spec.ts`, `cache-edits.spec.ts`, `matches-view.spec.tsx`, `posts-view.spec.tsx`, `post-section.spec.tsx`, the view-state specs, `match-detail.spec.tsx` and `rescue-dialog.spec.tsx` where they build `ListParams` or a state with `tab`, and the list-page-loading spec)

**Interfaces:**

- Consumes: Task 1's `p_window: '7d'` meaning.
- Produces:
  - `ListParams = { scope; list; profile; source; sort }`, with no `window`.
  - `listKey(p) = ['list', p.scope, p.list, p.profile, p.source, p.sort]`.
  - `WINDOWS`, `Tab`, `tabCount` and `tabText` no longer exist.
  - `fetchCounts(...)` returns `Promise<Record<ListName, number>>` (the week count from `count7d`). The `Counts` type in `cache-edits.ts` follows it.
  - `ViewState` and `PostsViewState` lose `tab`.
  - `MatchFilters` loses `tab`, `counts` and `onTab`.
  - `EmptyKind` loses `weekHref`, and the per-window kinds become `no-matches`, `no-held`, `no-review`, `no-disqualified` and `no-junk`.
  - `MatchEmpty` loses `onWeek`.

- [ ] **Step 1: Update the specs first.**
  - `keys.spec`: `listKey` has no window element.
  - `fetch.spec`:
    - `fetchListPage` always sends `p_window: '7d'` (both a first page and a cursor page).
    - `fetchCounts` maps `[{ list: 'matches', count24h: 3, count7d: 9 }]` to `matches: 9`, with every other list at 0.
  - `cache-edits.spec`:
    - `removeJob` takes the job out of the cached Recent and Top pages of the list.
    - It lowers `counts[list]` from 5 to 4 once, even when both sorts held it.
    - It leaves a 0 count at 0.
    - Undo restores the pages and the count to 5.
  - View-state specs:
    - `readViewState(new URLSearchParams('tab=7d&job=j1'))` gives a state with `job: 'j1'` and no `tab` key.
    - `viewStateHref` never writes `tab`. The same holds for `readPostsViewState` and `postsViewStateHref` with `tab=24h&list=held`.
  - `matches-view.spec` and `posts-view.spec`:
    - No `tablist` named "Posted" renders.
    - The List select shows `Matches (9)` from `count7d: 9`.
    - An empty Matches list shows "No matches in the last 7 days" with no "1–7 days ago" link.
    - Under a source, with the all-sources week count at 2 and an empty filtered list, "Clear filters" shows. With the count at 0, the plain empty state shows.
  - `list-page-loading` spec: no `window-tabs` skeleton.
  - Drop the #260 tests that exercise the tabs, `tabCount`, or the 24h-only count lowering.
- [ ] **Step 2: Run them and see them fail.** Run `npx nx test web`. Expected: the specs above FAIL.
- [ ] **Step 3: Change the lib layer.**
  - Remove `window` from `ListParams` and `listKey`.
  - `fetchListPage` sends `p_window: '7d'`. Keep a one-line comment: until the migration, the database reads `'7d'` as older than 24 hours.
  - Change `fetchCounts`'s return type to week counts.
  - Rewrite `removeJob` to loop `SORTS` only and lower one count by at most 1.
  - In `use-list-decisions`, cancel `listKey({ ...params, sort })` per sort.
  - Remove `tab` from both view-state modules (state, defaults, readers, hrefs and the `read*View` defaults) and from `matchesListParams` and `postsListParams`.
  - Delete `Tab` and `tab-count.ts`.
- [ ] **Step 4: Change the UI.**
  - **`MatchFilters`:** remove the `Tabs` block and its props.
  - **`match-empty.tsx`:** one empty kind per list, with this exact copy (descriptions unchanged from today's 24h kinds):
    - `no-matches`: "No matches in the last 7 days"
    - `no-held`: "Nothing held in the last 7 days"
    - `no-review`: "Nothing to review from the last 7 days"
    - `no-disqualified`: "Nothing disqualified in the last 7 days"
    - `no-junk`: "No junk in the last 7 days"

    Remove the `weekHref` action and `onWeek`.

  - **`matches-view.tsx`:**
    - List counts read `counts.data?.<list>`.
    - `PlainEmpty` picks `no-review` or `no-matches`.
    - `FilteredEmpty` checks `data[params.list] > 0`.
  - **`posts-view.tsx` and `post-section.tsx`:** the same, and `EMPTY[list]` becomes one kind per list.
  - **`list-page-loading.tsx`:** remove the window-tabs skeleton and the `windowTabs` prop from it and its callers.

- [ ] **Step 5: Run the checks and see them pass.** Run `npx nx run-many -t test typecheck lint -p web`. Expected: PASS, and `grep -rn "tabCount\|WINDOWS\|1–7 days\|'24h'" apps/web/src` finds nothing outside unrelated code.
- [ ] **Step 6: Commit** with `feat(web): one list of the last 7 days, no time tabs`.

### Task 3: Verify and open the PR

- [ ] **Step 1: Run CI's checks.** Run `npx nx affected -t lint test build typecheck` and `pnpm db:test`. Expected: PASS.
- [ ] **Step 2: Push and open the PR.** Push with `git push -u origin feat/one-week-list`, then `gh pr create` to `main`. The PR body carries:
  - The rollout: the web deploys first, and until the engine deploy migrates dev, the list shows only jobs older than 24 hours.
  - The owner's dev checks:
    - One list, newest first, holding jobs from both under and over 24 hours.
    - Top ranks across the week, and scrolling past 20 rows works under both sorts.
    - The counts in the List select match the list.
    - An old `?tab=24h` link opens fine.
    - At 360 px and 1280 px.
