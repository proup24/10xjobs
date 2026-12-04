# Paged Lists That Never Freeze Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Matches (job board, Indeed, Social posts) and Applications read only the list and window on screen, 20 jobs then 10 more on scroll, from a browser cache that shows what it has at once and refreshes in the background, so no click ever freezes the app.

**Architecture:** New `SECURITY DEFINER` SQL functions pick a page of job ids by keyset (`match_list_page`, `job_decision_page`) and count lists (`match_list_counts`, `job_decision_counts`) from one shared key function (`match_list_keys`), so a page and its count use the same rules. `match_details` gains `p_job_ids` to read only the page's rows. In the browser, TanStack Query holds pages, counts and details; views change the URL with `window.history.pushState`, open a job by reading only its detail, and decide jobs by editing the cache and invalidating once.

**Tech Stack:** Prisma Next contract + migrations (Postgres SQL functions), Supabase JS, Next.js 16.4 App Router, React 19, `@tanstack/react-query` v5, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-paged-lists-design.md`

## Global Constraints

- Four PRs, opened one at a time: each next PR is branched from `main` **after** the previous one merged (never stacked; memory note `stacked-pr-merge-trap`). Branches and worktrees: `feat/paged-lists-db` (Tasks 1–4), `feat/paged-lists-posts` (Tasks 5–8), `feat/paged-lists-board` (Task 9), `feat/paged-lists-applications` (Task 10). Worktrees under `.worktrees/<branch-suffix>`; never switch branches in the main checkout.
- Page sizes: first page `20`, later pages `10` (constants `FIRST_PAGE = 20`, `MORE_PAGE = 10` in `apps/web/src/lib/lists/keys.ts`). Freshness: `staleTime: 30_000`, `refetchOnWindowFocus: true`.
- Lists keep today's contents and order exactly (spec Non-goals). Sort orders, all ending in `jobId` ascending:
  - board, Indeed, posts Matches and Review: effective posted time descending;
  - posts Disqualified: the job's newest `decidedAt` descending, then effective posted time descending;
  - Junk: `firstSeenAt` descending;
  - Applications: `decidedAt` descending.
- Effective posted time: `postedAt`, else `publishedAt`'s date at `00:00 UTC`, else `firstSeenAt` (as `effectivePostedAt` in `lib/matches/freshness.ts`).
- Windows: `24h` = effective posted time (Junk: `firstSeenAt`) within 24 h of `now()`; `7d` = `lastSeenAt >= now() - 7 days` (Junk: `post_junk_rows`' own `p_since`). Live undecided rescues are on posts Matches 7d regardless of age. List-tab counts are always 7-day counts; the window tabs show the current list's 24h and 7d counts.
- Migrations: one migration per PR that touches SQL (only PR 1 here). Edit nothing in `contract.prisma` (functions only): add `rawSql` ops with `operationClass: 'data'`, copy replaced functions whole from their latest migration (`match_details`: `20261130T0918_channel_switch_gates`), keep `SECURITY DEFINER`, `SET search_path TO ''`, `REVOKE … FROM PUBLIC, anon` and `GRANT … TO authenticated` (internal helpers: revoke from `authenticated` too, grant nothing). Set `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the migration's `to` and append each new `invariantId`. Then `pnpm db:reset` and `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types` (CI diffs `database.types.ts`).
- Every new function reads the user only from `(SELECT auth.uid())`; none takes a user id.
- UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens. Placeholders are `Skeleton`; a failed read shows an inline `Alert` with a `Button` "Retry". A count with no data yet renders `–`.
- No `router.refresh()` and no `revalidatePath('/posts')` remain on these four pages once their PR lands; changes reach the screen through the query cache.
- Prettier runs on edited files. CI: `npx nx affected -t lint test build typecheck`, plus `pnpm db:test` for PR 1.

## Review Focus

1. **Equal sort keys across a page boundary.** Many jobs have only a `publishedAt` date, so they all sort at `00:00 UTC` of that day. A page that ends in the middle of such a run must continue with the next job id, skipping none and repeating none (Task 2 `keyset tie: 25 jobs with the same publishedAt page as 20 + 5 with no gap or repeat`).
2. **A list that ends exactly on a page boundary** (20, 30, 40… jobs) must stop fetching after one empty page and must not loop on the sentinel (Task 6 `stops after a page shorter than its limit, including an empty one`).
3. **Back and forward buttons** after in-page `pushState` changes must bring back the list, window, profile and open job the URL names (Task 6 `popstate restores the view the URL names`).
4. **A save that fails after the job was removed from the list** must put the job back in the same position, with its counts, and show today's error toast (Task 7 `a refused decision puts the job back where it was and restores the counts`).
5. **A stale or foreign `profile` in the URL** (a draft, a deleted profile) must fall back to the default profile before the query key is built, not show an empty list (Task 8 `a foreign profile in the URL reads the default profile's list`).

---

## PR 1: Database (`feat/paged-lists-db`)

### Task 1: `effective_posted_at` and `match_details(p_job_ids)`

**Files:**

- Create: `libs/database/src/migrations/app/<timestamp>_paged_lists/` (`migration.ts`, `migration.json`, `ops.json`, via `pnpm --filter @xjobs/database db:migration:plan`)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Test: `apps/db-tests/src/match-details.db.spec.ts`, Create `apps/db-tests/src/effective-posted-at.db.spec.ts`

**Interfaces:**

- Produces: `public.effective_posted_at(p_posted_at timestamptz, p_published_at text, p_first_seen_at timestamptz) RETURNS timestamptz` (`IMMUTABLE`, internal, no grant: a `publishedAt` that does not start with `YYYY-MM-DD` falls through to `firstSeenAt`). `public.match_details(…, p_job_ids uuid[] DEFAULT NULL)`: same columns; with `p_job_ids` only those jobs' rows.

- [ ] **Step 1: Failing tests.**
  - `effective-posted-at.db.spec.ts` (through the admin `withCatalog` client): `postedAt wins`; `publishedAt date at 00:00 UTC when postedAt is null` (`'2026-12-01T15:00:00'` → `2026-12-01T00:00:00Z`); `firstSeenAt when both are null`; `a malformed publishedAt falls back to firstSeenAt` (`'last week'`).
  - `match-details.db.spec.ts`: `p_job_ids returns only the named jobs' rows` (seed three jobs on one profile, ask for two, get exactly their rows); `p_job_ids null keeps today's result` (same rows as a call without the argument).
- [ ] **Step 2: Run** `pnpm db:test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Op `invariantId: 'paged-lists-effective-posted-at'` creates the helper. Op `invariantId: 'paged-lists-match-details-ids'` drops `match_details(uuid, text, timestamptz, uuid, boolean, text, boolean)` and recreates it from `20261130T0918_channel_switch_gates` with `p_job_ids uuid[] DEFAULT NULL` appended and `AND (p_job_ids IS NULL OR m."jobId" = ANY (p_job_ids))` in its `WHERE`; the `REVOKE`/`GRANT` lines name the new argument list. Advance `db.json`, `pnpm db:reset`, `pnpm db:types`.
- [ ] **Step 4: Run** `pnpm db:test` and `npx nx run-many -t test typecheck -p web`. Expected: PASS (web callers use named arguments, so they compile unchanged).
- [ ] **Step 5: Commit** `feat(database): effective_posted_at and match_details by job ids`.

### Task 2: `match_list_keys` and `match_list_page`

**Files:**

- Modify: the Task 1 migration (`migration.ts`, `ops.json`), `refs/db.json`, `database.types.ts`
- Test: Create `apps/db-tests/src/match-list-page.db.spec.ts`

**Interfaces:**

- Consumes: `effective_posted_at` (Task 1); `post_junk_rows(uuid, timestamptz)` and the rescue rules of `post_rescue_list` (`20261127T2247_post_rescue_wins`); `group_decision_status(uuid, uuid)`.
- Produces:
  - `public.match_list_keys(p_scope text, p_list text, p_profile_id uuid) RETURNS TABLE("jobId" uuid, k1 timestamptz, k2 timestamptz, "postedAt" timestamptz, "firstSeenAt" timestamptz, "lastSeenAt" timestamptz, "profileIds" uuid[], channels text[], "rescueOrigin" text)`. Internal (no grant). Every job of one list over the 7-day window, after every rule the browser applies today: `p_scope` `'board' | 'indeed' | 'posts'`; `p_list` `'matches' | 'review'` for board and Indeed, plus `'disqualified' | 'junk'` for posts; `p_profile_id` null for all published profiles. `k1`, `k2` are the sort keys (`k2 = k1` except Disqualified, where `k1` is the newest `decidedAt` and `k2` the effective posted time; Junk's `k1` is `firstSeenAt`).
  - `public.match_list_page(p_scope text, p_list text, p_window text, p_profile_id uuid, p_source text, p_after_k1 timestamptz, p_after_k2 timestamptz, p_after_job uuid, p_limit int) RETURNS TABLE("jobId" uuid, k1 timestamptz, k2 timestamptz, "rescueOrigin" text)`, granted to `authenticated`. Applies the window and `p_source` (null for all; a LinkedIn trial channel counts as `LINKEDIN_JOB_BOARD`, as `sourceOf` does) to `match_list_keys`, then the keyset `(k1, k2) < (after_k1, after_k2) OR (= AND "jobId" > p_after_job)` with `k1 DESC, k2 DESC, "jobId" ASC`, `LIMIT p_limit` (all three `p_after_*` null for the first page).

The rules `match_list_keys` encodes, each one ported from the TS named:

| Rule                                                                                                                                                                                                                                             | Today in                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| effective outcome per list (`qualified`, `review` without a review choice on posts, `rejected`), `j.status = 'active'`, `lastSeenAt >= now() - 7 days`, `kind` (`job` for board/Indeed, `post_role` for posts), channel switches (`p_seen_only`) | `match_details`                              |
| published profiles only                                                                                                                                                                                                                          | `publishedRows`                              |
| undecided (`COALESCE(jd.status, group_decision_status(uid, jobId)) IS NULL`) on Matches and Review lists                                                                                                                                         | `undecidedRows`, `buildPostLists`            |
| closed jobs dropped (the `closed` expression of `match_details`)                                                                                                                                                                                 | `groupByJob`                                 |
| board: a LinkedIn job-board channel, `GREEN_HOUSE` or `ASHBY`; Indeed: `INDEED`                                                                                                                                                                  | `inScope`                                    |
| posts: rescued and covered jobs hidden from every list; live undecided rescues joined to Matches (no date limit, `rescueOrigin` set); Junk rows grouped per job                                                                                  | `buildPostLists`, `groupJunk`, `rescueItems` |

- [ ] **Step 1: Failing tests** in `match-list-page.db.spec.ts`, each seeding with the existing fixtures (`seedDetailedJob`, `seedMatchOn`, `seedProfile`, `publishProfile`, `seedPostRole`, `seedPost`, …) and calling as the test user:
  - `board matches: qualified, undecided, published, open, board-channel jobs only` (one seeded job per excluded case: rejected, decided, on a draft profile, closed, Indeed-only; only the good one is returned);
  - `indeed matches: an INDEED job only`;
  - `review: a review row the user moved to Matches is on Matches, not Review`;
  - `posts: a rescued job leaves Disqualified and joins Matches with its rescueOrigin, even when last seen 10 days ago`;
  - `posts junk: one item per job, newest firstSeenAt first`;
  - `24h window keeps jobs posted within 24 hours by effective posted time`;
  - `source LINKEDIN_JOB_BOARD includes a LINKEDIN_JOB_BOARD_CHEAP job`;
  - `profile filter keeps jobs one of whose rows is that profile's`;
  - `keyset tie: 25 jobs with the same publishedAt page as 20 + 5 with no gap or repeat` (Review Focus 1: the union of both pages' job ids has 25 distinct ids, in `jobId` order);
  - `disqualified orders by newest decidedAt, then posted time`;
  - `another user's matches never appear` (a second test user's job is absent);
  - `anon cannot execute match_list_page`.
- [ ] **Step 2: Run** `pnpm db:test`. Expected: FAIL (no function).
- [ ] **Step 3: Implement** both functions in one op, `invariantId: 'paged-lists-page'`. `match_list_keys` must not build facts or conflicts: it reads `job_matches`, `normalized_jobs`, `job_facts.closed`, `job_decisions`, `match_reviews` (for the effective outcome), `profiles`, and channels from `normalized_job_sources` × `raw_items`. Advance `db.json` (keep invariants, append), `pnpm db:reset`, `pnpm db:types`.
- [ ] **Step 4: Run** `pnpm db:test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(database): match_list_page, one keyset page of a Matches list`.

### Task 3: `match_list_counts` and `match_list_sources`

**Files:**

- Modify: the PR 1 migration, `refs/db.json`, `database.types.ts`
- Test: Create `apps/db-tests/src/match-list-counts.db.spec.ts`

**Interfaces:**

- Consumes: `match_list_keys` (Task 2).
- Produces:
  - `public.match_list_counts(p_scope text, p_profile_id uuid, p_source text) RETURNS TABLE(list text, "count24h" int, "count7d" int)`: one row per list of the scope (board/Indeed: `matches`, `review`; posts: `matches`, `review`, `disqualified`, `junk`), with exactly `match_list_page`'s window and source rules.
  - `public.match_list_sources(p_scope text, p_list text, p_profile_id uuid) RETURNS TABLE(source text)`: the `sourceOf` values present in that list over 7d, distinct.
  - Both granted to `authenticated`.

- [ ] **Step 1: Failing tests:** `each count equals the number of jobs match_list_page returns when paged to the end` (seed 23 board matches, 4 review rows, a mix of 24h and older; page with limit 10 until empty and compare per list and window); `posts counts include junk and disqualified`; `a source filter narrows the counts`; `sources lists LINKEDIN_JOB_BOARD once for a harvestapi and a cheap job`; `anon cannot execute either`.
- [ ] **Step 2: Run** `pnpm db:test`. Expected: FAIL.
- [ ] **Step 3: Implement** in op `invariantId: 'paged-lists-counts'`. Advance `db.json`, `pnpm db:reset`, `pnpm db:types`.
- [ ] **Step 4: Run** `pnpm db:test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(database): match_list_counts and match_list_sources`.

### Task 4: Applications pages and counts, indexes, timing check

**Files:**

- Modify: the PR 1 migration, `refs/db.json`, `database.types.ts`
- Test: `apps/db-tests/src/job-decision-list.db.spec.ts`
- Create: `apps/db-tests/src/support/volume.ts` (a seeding helper used only by the timing step)

**Interfaces:**

- Produces:
  - `public.job_decision_page(p_status text, p_after_at timestamptz, p_after_job uuid, p_limit int) RETURNS` the same columns as `job_decision_list()`, filtered to one status, ordered `"decidedAt" DESC, "jobId" ASC`, keyset on `(decidedAt, jobId)`.
  - `public.job_decision_counts() RETURNS TABLE(status text, count int)`.
  - Both granted to `authenticated`. `job_decision_list()` stays (removed in Task 10).

- [ ] **Step 1: Failing tests** in `job-decision-list.db.spec.ts`: `job_decision_page pages one status by decidedAt with no gap or repeat` (12 applied, limit 5: 5 + 5 + 2 then empty); `same decidedAt ties break by jobId`; `job_decision_counts counts each status`; `another user's decisions never appear`.
- [ ] **Step 2: Run** `pnpm db:test`. Expected: FAIL.
- [ ] **Step 3: Implement** in op `invariantId: 'paged-lists-applications'`.
- [ ] **Step 4: Timing check.** With `volume.ts`, seed one user with 600 qualified, 700 review and 20,000 rejected board matches and 5,000 rejected post roles over 7 days into the local stack. Run `EXPLAIN (ANALYZE, BUFFERS)` as that user (`SET LOCAL role authenticated; SET LOCAL request.jwt.claims = …`) on the posts Disqualified first page, its counts, and the board Matches first page. Target: each under 300 ms locally. Add indexes in op `invariantId: 'paged-lists-indexes'` only where the plan shows a sequential scan on `job_matches` or `normalized_job_sources` costing over half the time. Paste the before and after timings into the PR body.
- [ ] **Step 5: Run** `pnpm db:test` and `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS. Check by hand that `pg_get_functiondef('public.match_list_page(text,text,text,uuid,text,timestamptz,timestamptz,uuid,integer)'::regprocedure)` exists on the reset database.
- [ ] **Step 6: Commit** `feat(database): Applications pages and counts; list indexes`. Push, open PR 1, and stop until it merges.

---

## PR 2: Query layer and Social posts (`feat/paged-lists-posts`)

### Task 5: Query client, keys and fetchers

**Files:**

- Modify: `apps/web/package.json` (add `@tanstack/react-query` ^5), `apps/web/src/app/(app)/layout.tsx` (wrap `AppShell`'s children in `QueryProvider`)
- Modify: `apps/web/src/lib/matches/freshness.ts` (`effectivePostedAt` falls back to `firstSeenAt` for a `publishedAt` that does not start with a valid `YYYY-MM-DD`, as SQL `effective_posted_at` does, so a row's shown time agrees with its sort position)
- Create: `apps/web/src/lib/lists/query-client.ts`, `apps/web/src/components/lists/query-provider.tsx`, `apps/web/src/lib/lists/keys.ts`, `apps/web/src/lib/lists/fetch.ts`
- Test: Create `apps/web/src/lib/lists/keys.spec.ts`, `apps/web/src/lib/lists/fetch.spec.ts`; Modify `apps/web/src/lib/matches/freshness.spec.ts`

**Interfaces:**

- Consumes: `match_list_page` (its rows carry `profileIds`), `match_list_counts`, `match_list_sources`, `match_details(p_job_ids)`, `post_rescue_list` (PR 1 and earlier); `matchedJobItems`, `rescueItems`, `groupJunk` (`lib/posts/load.ts`), `toListRow`, `failedReasons` (`lib/posts/lists.ts`), `groupByJob`, `publishedRows` (`lib/matches/group.ts`), `loadPostExtras`.
- Produces:
  - `makeQueryClient(): QueryClient` (defaults `staleTime: 30_000`, `refetchOnWindowFocus: true`); `getServerQueryClient = cache(makeQueryClient)` for server components; `<QueryProvider>` holding one browser client for the session.
  - `keys.ts`: `FIRST_PAGE = 20`, `MORE_PAGE = 10`; `type PageScope = 'board' | 'indeed' | 'posts'` (named apart from `ListScope` in `lib/matches/scope.ts`, which has no `posts`); `type ListName = 'matches' | 'review' | 'disqualified' | 'junk'`; `type ListParams = { scope: PageScope; list: ListName; window: '24h' | '7d'; profile: string | 'all'; source: string | 'all' }`; `type Cursor = { k1: string; k2: string; jobId: string }`; `listKey(p: ListParams)`, `countsKey(p: Omit<ListParams, 'list' | 'window'>)`, `sourcesKey(p: Omit<ListParams, 'window' | 'source'>)`, `jobKey(scope: PageScope, jobId: string)`, `appsKey(status: AppStatus)`, `appCountsKey()`, each a readonly tuple starting with its name (`['list', …]`, `['counts', …]`, …).
  - `fetch.ts` (browser- and server-safe, takes a `SupabaseClient<Database>`): `fetchListPage(supabase, p: ListParams, after: Cursor | null): Promise<ListPage>` where `ListPage = { items: PostListItem[]; jobs: MatchedJob[]; extras: Record<string, PostExtras>; failedReasons: Record<string, Record<string, string>>; next: Cursor | null }` (`items` for posts lists, `jobs` for board and Indeed; `next` null when fewer jobs than the limit came back). Limit is `FIRST_PAGE` when `after` is null, else `MORE_PAGE`. It calls `match_list_page`, then in parallel `match_details(p_job_ids => ids, p_since => null, p_details => list === 'disqualified', p_outcome => the list's outcome or null for rescues, p_kind)` (`p_since` stays null: the page already chose the ids, and a client-computed `since` can drop a boundary job), `loadPostExtras` (posts) and, for Junk, `post_junk_list` with a `since` one day earlier than 7 days, filtered to the ids. For posts Matches it also calls `post_rescue_list()` filtered to the page's rescue ids (rows with `rescueOrigin` set) and builds those rescue items with `rescueItems`, using the page's `profileIds` (the browser cannot recompute the merge of a rescue's profiles with its match job's). It assembles items in the page's order with today's mappers. The cursor keeps `k1` and `k2` as the exact strings the rpc returned, never `Date` objects (a `Date` drops microseconds and skips tied rows). `fetchCounts(supabase, p): Promise<Record<ListName, { '24h': number; '7d': number }>>`; `fetchSources(supabase, p): Promise<{ value: string; label: string }[]>` (labels from `CHANNEL_LABELS`, sorted by label).

- [ ] **Step 1: Failing tests:** `keys.spec.ts`: `listKey differs by every ListParams field`; `countsKey ignores list and window`. `fetch.spec.ts` with a stubbed Supabase client (`rpc` returning fixtures from `components/matches/test-fixtures.ts`): `first page asks for 20, later pages for 10`; `next is the last job's keys, null on a short page`; `items keep the page's order even when match_details returns rows in another order`; `the cursor passes k1 and k2 through as the strings the rpc returned`; `a malformed publishedAt shows firstSeenAt` (`freshness.spec.ts`); `disqualified reads details and fills failedReasons`; `a rescue with no match rows becomes a rescue item`.
- [ ] **Step 2: Run** `npx nx test web -- src/lib/lists`. Expected: FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run** `npx nx test web -- src/lib/lists` and `npx nx typecheck web`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): query client, list keys and page fetchers`.

### Task 6: Paged list, view URL and loading parts

**Files:**

- Create: `apps/web/src/lib/lists/use-paged-list.ts`, `apps/web/src/lib/lists/use-view-url.ts`, `apps/web/src/components/lists/scroll-sentinel.tsx`, `apps/web/src/components/lists/list-skeleton.tsx`, `apps/web/src/components/lists/detail-skeleton.tsx`, `apps/web/src/components/lists/list-error.tsx`
- Test: Create `apps/web/src/lib/lists/use-paged-list.spec.tsx`, `apps/web/src/lib/lists/use-view-url.spec.tsx`, `apps/web/src/components/lists/list-error.spec.tsx`

**Interfaces:**

- Consumes: Task 5's keys and `fetchListPage`.
- Rule: each page call recomputes the whole list, so a refetch of an infinite query must not re-read every loaded page. On invalidation and on focus only the first page refetches; later pages load again on scroll. The exact TanStack v5 mechanism (v5 has no `refetchPage`; for example trimming the cached pages to the first before invalidating, or `maxPages`) is the implementer's to verify against the v5 docs. PR 1's signatures as built (defaults, `profileIds`) are in its migration; Tasks 2–4's interface lines above predate those additions.
- Produces:
  - `usePagedList(p: ListParams): { items: PostListItem[]; jobs: MatchedJob[]; extras; failedReasons; hasMore: boolean; loadMore: () => void; loadingMore: boolean }`, built on `useSuspenseInfiniteQuery`; pages are flattened and a job id already seen in an earlier page is dropped.
  - `useViewUrl<S>(read: (q: URLSearchParams) => S, href: (s: S) => string): [S, (next: S) => void]`: state read from `useSearchParams`; the setter calls `window.history.pushState(null, '', href(next))`. Back and forward work through Next's sync of `useSearchParams`.
  - `<ScrollSentinel onVisible={() => void} disabled={boolean} />`: an `IntersectionObserver` with `rootMargin: '400px'`; renders one `Skeleton` row while `disabled` is false and a load is running.
  - `<ListSkeleton rows={6} />`, `<DetailSkeleton />`, `<ListError onRetry={() => void} />` (an `Alert` "Couldn't load this list." with a `Button` "Retry"), and `<ListBoundary>` = `QueryErrorResetBoundary` + an error boundary rendering `ListError` + `Suspense` with `ListSkeleton`.

- [ ] **Step 1: Failing tests:**
  - `use-paged-list.spec.tsx` (a `QueryClientProvider` around `renderHook`, `fetchListPage` mocked): `shows the first 20, then 10 more on loadMore`; `stops after a page shorter than its limit, including an empty one` (Review Focus 2: 20 + an empty page → `hasMore` false and no third call); `drops a job id an earlier page already listed`; `a cached list renders at once without suspending, then refetches`.
  - `use-view-url.spec.tsx`: `pushes the href and the state follows`; `popstate restores the view the URL names` (Review Focus 3).
  - `list-error.spec.tsx`: `Retry calls onRetry`.
- [ ] **Step 2: Run** `npx nx test web -- src/lib/lists src/components/lists`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): paged list hook, view URL and list loading states`.

### Task 7: Decisions through the cache

**Files:**

- Modify: `apps/web/src/components/matches/use-job-decisions.ts`, `apps/web/src/components/matches/match-detail.tsx` (`PostLinks`: after `markViewed` resolves, `setViewed` instead of `router.refresh`), `apps/web/src/components/posts/rescue-dialog.tsx`, `apps/web/src/components/posts/block-author-button.tsx`, `apps/web/src/app/(app)/actions.ts` (drop the four `revalidatePath('/posts')`)
- Create: `apps/web/src/lib/lists/cache-edits.ts`
- Test: Create `apps/web/src/lib/lists/cache-edits.spec.ts`; Modify `apps/web/src/components/matches/match-detail.spec.tsx`, `apps/web/src/components/posts/rescue-dialog.spec.tsx`

**Interfaces:**

- Consumes: keys (Task 5), `useViewUrl` (Task 6).
- Rule: invalidation follows Task 6's: on invalidation only the first page refetches; later pages load again on scroll.
- Produces:
  - `removeJob(qc: QueryClient, p: ListParams, jobId: string): () => void`: takes the job out of every cached page of that list and lowers that list's 7d count (and 24h count when it counts the job) by one; returns an undo that restores the pages and counts as they were.
  - `invalidateAfterDecision(qc: QueryClient, scope: PageScope, jobId: string): Promise<void>`: invalidates `['list', scope]`, `['counts', scope]`, `jobKey(scope, jobId)`, `['apps']` and `['appCounts']`.
  - `setViewed(qc: QueryClient, scope: PageScope, jobId: string): void`: sets the job's `viewed` in every cached page of the scope.
  - `useJobDecisions(job: string | null, params: ListParams, openJob: (job: string | null) => void)`: same `decide` and `decideJob` contract as today; on save it calls `removeJob` first, opens the next job (wide screens), then `invalidateAfterDecision`; on refusal it runs the undo and shows today's toast; the toast's Undo calls `clearJobDecisionAction` then `invalidateAfterDecision`.

- [ ] **Step 1: Failing tests:** `cache-edits.spec.ts`: `removeJob takes the job out of whichever page holds it`; `removeJob lowers the counts by one`; `the undo restores pages and counts`; `setViewed marks the job in every cached page`. `match-detail.spec.tsx`: `a refused decision puts the job back where it was and restores the counts` (Review Focus 4); `a saved decision opens the next job and invalidates once` (spy on `invalidateQueries`; `router.refresh` never called). `cache-edits.spec.ts`: `an invalidation refetches one page, not every loaded page` (three loaded pages, one `invalidateAfterDecision`, one `match_list_page` call). `rescue-dialog.spec.tsx`: `a saved rescue invalidates the posts lists instead of refreshing`.
- [ ] **Step 2: Run** `npx nx test web -- src/lib/lists src/components/matches src/components/posts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): decisions edit the list cache instead of re-rendering the page`.

### Task 8: Social posts on the query layer

**Files:**

- Modify: `apps/web/src/app/(app)/posts/page.tsx`, `apps/web/src/components/posts/posts-view.tsx`, `apps/web/src/components/posts/post-row.tsx` (an `onOpen` click instead of a full navigation; the `href` stays for open-in-new-tab)
- Create: `apps/web/src/app/(app)/posts/loading.tsx`, `apps/web/src/lib/lists/use-job-detail.ts`
- Test: `apps/web/src/app/(app)/posts/page.spec.tsx`, `apps/web/src/components/posts/posts-view.spec.tsx`, Create `apps/web/src/lib/lists/use-job-detail.spec.tsx`

**Interfaces:**

- Consumes: Tasks 5–7.
- Produces:
  - `useJobDetail(scope: 'posts', jobId: string | null, list: PostList)`: `useSuspenseQuery` on `jobKey` reading, in parallel, `selectedRows` (with today's `SELECTED_OUTCOME` and the Matches/rescue filter from `posts/page.tsx`), `loadPostDetails`, `loadHandEmail`; returns `{ selected, details, handEmail }`.
  - The page (server) keeps today's auth, `redirect('/')` without post search, and the decided-job redirect for the URL's job. It prefetches into `getServerQueryClient()`: the URL's list first page, its counts, and the URL's job detail, in parallel with `preferenceLists()` and `loadEmailEnv`, and renders `<HydrationBoundary state={dehydrate(qc)}>` around `PostsView`. It no longer reads every list.
  - `PostsView` takes `{ profiles, labels, initial, now, userId, emailEnv, tabs, notice }`; holds the view in `useViewUrl` (with `knownProfile` and `defaultProfile` applied before building `ListParams`); renders the list inside `ListBoundary` with `ScrollSentinel`, the detail inside its own `Suspense` with `DetailSkeleton`, and counts from `useQuery(countsKey)` (`–` while pending).

- [ ] **Step 1: Failing tests:**
  - `page.spec.tsx`: `prefetches only the URL's list, its counts and the open job` (the `rpc` stub records calls: one `match_list_page`, one `match_list_counts`, no `post_junk_list` unless the list is junk, no `match_details` without `p_job_ids`); keep today's redirect tests.
  - `posts-view.spec.tsx`: `opening a post reads its detail and not the list` (no new `match_list_page` call); `switching to Disqualified shows a skeleton then its first page`; `a foreign profile in the URL reads the default profile's list` (Review Focus 5); `list tab counts show – until counts arrive`; keep today's row, rescue and junk tests passing on the new props.
  - `use-job-detail.spec.tsx`: `on Matches a rescued job keeps all its rows`; `a malformed job id gives empty rows, no throw`.
- [ ] **Step 2: Run** `npx nx test web -- 'src/app/(app)/posts' src/components/posts src/lib/lists`. Expected: FAIL.
- [ ] **Step 3: Implement.** `loading.tsx` renders the page heading with `ListSkeleton` and `DetailSkeleton` in the two columns.
- [ ] **Step 4: Run** `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Check in the app:** `npx nx dev web` against the local stack seeded with Task 4's `volume.ts`. Opening a post makes no `match_list_page` request (browser network tab); scrolling loads 10 at a time; a second visit to a list shows rows with no skeleton.
- [ ] **Step 6: Commit** `feat(web): Social posts read one list a page at a time`. Push, open PR 2 with the dev rollout checks below, and stop until it merges.

---

## PR 3: Job board and Indeed (`feat/paged-lists-board`)

### Task 9: `/` and `/indeed` on the query layer

**Files:**

- Modify: `apps/web/src/app/(app)/matches-page.tsx`, `apps/web/src/components/matches/matches-view.tsx`, `apps/web/src/components/matches/match-list.tsx`, `apps/web/src/components/matches/match-row.tsx` (`onOpen` as in Task 8), `apps/web/src/lib/lists/use-job-detail.ts` (scopes `board` and `indeed`: `selectedRows` + `loadPostings`)
- Create: `apps/web/src/app/(app)/loading.tsx`, `apps/web/src/app/(app)/indeed/loading.tsx`
- Test: `apps/web/src/app/(app)/page.spec.tsx`, `apps/web/src/components/matches/matches-view.spec.tsx`

**Interfaces:**

- Consumes: Tasks 5–8; `fetchSources`.
- Produces: `MatchesPage` keeps today's redirects (decided job, Indeed-only job opened on `/`, `/indeed` without Indeed) and prefetches like Task 8; `MatchesView` takes `{ profiles, labels, initial, now, userId, listingSearchesOff, basePath, notice }` and reads list, counts, sources and detail through the hooks. The source select's options come from `useQuery(sourcesKey)`, plus the URL's source when absent (as today).

- [ ] **Step 1: Failing tests:** `page.spec.tsx`: `prefetches only the URL's list, its counts and sources`; keep the redirect tests. `matches-view.spec.tsx`: `opening a job reads its detail and not the list`; `the source filter changes the list key and the counts`; `the empty states still pick the right kind` (filtered, no listing search, no 24h matches, draft profile).
- [ ] **Step 2: Run** `npx nx test web -- 'src/app/(app)' src/components/matches`. Expected: FAIL.
- [ ] **Step 3: Implement.** Delete what nothing calls any more: `loadMatches`, `selectJobs`, `sourceOptions`, `undecidedRows` and their specs, after `npx nx typecheck web` shows no caller.
- [ ] **Step 4: Run** `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): job board and Indeed read one list a page at a time`. Push, open PR 3, stop until it merges.

---

## PR 4: Applications (`feat/paged-lists-applications`)

### Task 10: Applications on the query layer

**Files:**

- Modify: `apps/web/src/app/(app)/applications/page.tsx`, `apps/web/src/components/applications/applications-view.tsx`, `apps/web/src/lib/lists/fetch.ts` (`fetchAppsPage`, `fetchAppCounts`), `apps/web/src/lib/lists/use-job-detail.ts` (scope `applications`: `loadMatch(…, null, null, false)`, `loadPostings`, `loadEmail` with the page's `gmailFrom`)
- Create: `apps/web/src/app/(app)/applications/loading.tsx`
- Modify: the next migration only if `job_decision_list` has no caller left (drop it in a one-op migration, `invariantId: 'paged-lists-drop-decision-list'`; otherwise leave it)
- Test: `apps/web/src/app/(app)/applications/page.spec.tsx`, `apps/web/src/components/applications/applications-view.spec.tsx`

**Interfaces:**

- Consumes: `job_decision_page`, `job_decision_counts` (Task 4); Tasks 5–7.
- Produces: `fetchAppsPage(supabase, status: AppStatus, after: { at: string; jobId: string } | null): Promise<{ rows: DecisionRow[]; next: … | null }>`; `fetchAppCounts(supabase): Promise<Record<AppStatus, number>>`. The page reads `gmailAddress()` once on the server and passes it as `gmailFrom`. A move edits the cache like Task 7 (out of the old status, into the new one's count) and invalidates `['apps']`, `['appCounts']` and the Matches `['list']` and `['counts']` keys (an Undo or a move to a status returns nothing to Matches, but Undo of a Matches decision does).

- [ ] **Step 1: Failing tests:** `page.spec.tsx`: `prefetches only the URL's status page, the counts and the open job`. `applications-view.spec.tsx`: `scrolling loads 10 more decisions`; `moving a job to Not for me takes it out of Applied at once and opens it under Not for me`; `a refused move puts it back`; `opening a job reads its email with the server's Gmail address`.
- [ ] **Step 2: Run** `npx nx test web -- 'src/app/(app)/applications' src/components/applications`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx nx affected -t lint test build typecheck --base=origin/main` (and `pnpm db:test` if a migration was added). Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): Applications reads one status a page at a time`. Push, open PR 4.

---

## Dev rollout checks (each PR body carries its own)

Measured on dev with the owner's account through `edge_logs` (`request.path`, `response.origin_time`, user agent `node` for server reads and the browser's for client reads), as in the investigation of 2026-12-04:

- PR 1: the new functions exist (`list_migrations`), and the old pages are unchanged.
- PR 2: opening a post makes no `match_list_page` call; a fresh `/posts` load finishes faster than 6.3 s; Disqualified pages past 1000 jobs; marking a post makes one round of invalidation reads, not two page renders.
- PR 3: the same on `/` and `/indeed`; switching between `/` and `/posts` shows the shell at once.
- PR 4: moving a job between statuses moves at once; no `job_decision_list` call remains.
