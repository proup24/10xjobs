# Paged lists that never freeze: Matches and Applications

Date: 2026-12-04. Status: draft for the owner's approval.

## Why

Matches and Applications feel slow: switching between posts, switching from the job board to Social posts (up to 10 s) and marking a job (about 5 s before the UI moves). The dev project's edge logs for the owner's account (2026-12-04, 16:38–16:41 UTC) show the cause. It is not React re-rendering:

- Every click is a URL change on a `force-dynamic` page with no `loading.tsx`, so the old screen stays frozen until the whole server render is done.
- Every render reads every list again. One Social posts render took about 6.3 s in three serial steps: profiles and the 12 value lists (~0.65 s), then the five lists in parallel (Matches, Review, Disqualified with full details, Junk, Rescues; the Disqualified read alone 3.2 s), then `post_list_extras` for every listed job (1.5 s), then the payload.
- Marking a job runs `router.push` and `router.refresh` together (`use-job-decisions.ts`), so two full renders compete. In the logged case the Disqualified read slowed to 8.7 s and the UI moved about 12 s after the save.
- The Disqualified read returns exactly 1000 rows (PostgREST `max_rows`) out of about 5,400 in 7 days: that list is silently cut off today.

Applications works the same way: every decision in every status is read on each render, the split by status happens in the browser, and a move does `push` + `refresh`.

## Goals

1. **Read only the list on screen.** One list (Matches, Review, Disqualified, Junk; or an Applications status) and one window (24h or 7d) at a time. Other lists and the other window are not read until opened.
2. **Page by 20, then 10.** The first 20 jobs load; when the user scrolls near the end, 10 more load, and so on until the list ends.
3. **Never freeze.** A click answers at once. The list area and the detail area each show a placeholder (`skeleton`) while they have nothing to show; the rest of the screen stays usable.
4. **Stale-while-revalidate.** A list, count or detail already seen shows its cached data at once and refreshes in the background. The placeholder shows only when nothing is cached.
5. **Opening a job reads only its detail.** The list, its loaded pages and its scroll position stay as they are.
6. **Counts stay, without slowing anything.** Each list tab and each window tab keeps its count, read by a count query in its own boundary: the list never waits for a count.
7. **A decision moves at once.** The decided job leaves the list in the browser immediately (with Undo as today), the counts follow, and one background refresh confirms. No double render.
8. **Every list is complete.** No silent cap: Disqualified shows all of its rows by paging.

Pages in scope: the job board (`/`), Indeed (`/indeed`), Social posts (`/posts`), Applications (`/applications`).

## Non-goals

- No change to what a list contains, how it sorts, or what the detail shows. Same jobs, same order, same rules (published profiles only, undecided only, channel switches, rescues, review choices, closed jobs hidden).
- No change to the engine, matching, or the decision rules.
- No search box or new filters.
- Admin pages, Preferences and Setup are not touched.

## Anti-goals (failure even if it works)

- **A job goes missing or shows twice** while paging, for example because new matches arrived between pages or a decision moved a job. Paging must be stable: a job is in exactly one page.
- **A count disagrees with the list** it labels (same filters, same rules).
- **Stale data drives an action**: a decision must never be offered on a job that has already been decided elsewhere. The server-side guards stay; a refused save says so and refreshes.
- **A data leak across users.** Browser reads go through RLS and `SECURITY DEFINER` functions keyed on `auth.uid()`, as `match_details` is today; no read takes a user id from the browser.
- **The first view gets slower.** A fresh load of `/posts` must be faster than today, not only the clicks after it.

## Constraints

- Next.js 16.4 App Router, React 19. UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens (`skeleton` for placeholders).
- Supabase Postgres; the Prisma contract is the only schema source. New or changed functions go in a migration; advance `app/refs/db.json`'s hash and regenerate `database.types.ts` (CI diffs it).
- The browser already reads Supabase directly (`lib/supabase/client.ts`, used by `match-detail.tsx`); RLS isolates users.
- Server actions run one at a time per client, so they are not used for reads.

## Approaches

**A. Browser query cache (TanStack Query). Picked.** The server renders the page shell and the first page of the current list, handed to the browser cache. After that the browser reads pages, counts and details directly from Supabase. `useSuspenseInfiniteQuery` suspends only when a query has no cached data; with data it shows it and refetches in the background, which is stale-while-revalidate by design. Decisions update the cache optimistically. Cost: one dependency (`@tanstack/react-query`).

**B. Server-rendered only.** Per-part `Suspense` boundaries and a server action for "more". Rejected: a revisited list waits for the server again (Next's `staleTimes` is experimental and time-based, not stale-while-revalidate, and does not keep rows loaded by scrolling); keeping scrolled pages across opening a job and updating lists after a decision would be hand-built; server actions queue reads behind each other.

**C. A home-made cache hook.** Rejected: it rebuilds A by hand, with its edge cases (dedup, invalidation, background refetch, infinite pages).

The owner picked A on 2026-12-04.

## Design

### Database: paged reads and counts

New `SECURITY DEFINER` SQL functions keyed on `auth.uid()`, granted to `authenticated` only, the same way `match_details` is. They take the filters the browser applies today and return one page of **jobs** (not rows):

- **List page** for Matches and Review on the board, Indeed and posts, and Disqualified on posts (the only page with that tab; no new tabs): arguments `kind` (`job` or `post_role`), scope (board, Indeed, posts), list, window (`24h` or `7d`), profile (`all` or an id), source (`all` or a channel group; board and Indeed only), a cursor and a limit. Returns the page's jobs with their list rows, as `match_details` does today with `p_details => false`, grouped so one page holds whole jobs.
- **Junk page** and the **rescue** merge on posts: the same cursor rules over `post_junk_list` and `post_rescue_list`.
- **Applications page**: status (`applied`, `dismissed`, `expired`), cursor, limit, over `job_decision_list`.
- **Counts**: one call per page view returns every count its tabs show, as today: each list tab's count is its **7-day** count whatever window is selected (`listCounts` and `countOf` use `7d` today), and the window tabs show the current list's 24h and 7d counts. Both for the current profile (and source on the board and Indeed), applying exactly the page query's filters.
- **Sources**: the source dropdown's options (channel groups present in the current list and profile), small and separate.

Rules each read must keep, today applied in the browser:

- published profiles only (`publishedRows`), undecided jobs only on Matches lists (`undecidedRows`), closed jobs dropped (`groupByJob`), the list's tab scope (`inScope`: Indeed-only jobs live on `/indeed`);
- on posts, `buildPostLists`: rescued jobs and jobs a live Junk rescue covers are hidden from the other lists; live rescues join Matches; Review leaves out jobs with a review choice;
- the 24h window as today: Junk by `firstSeenAt`, the others by effective posted time; 7d by `lastSeenAt >= now - 7 days` as `match_details` does;
- rescues as today: `post_rescue_list` has no date limit, so every live, undecided rescue stays on posts Matches 7d however old (24h still by effective posted time), and the hiding of rescued and covered jobs uses all rescues, not only recent ones;
- extras (`post_list_extras`) and a Disqualified row's first failed check reason, for the page's jobs only, in the same call or a follow-up read per page. Full `checks` are not read for the whole list.

**Order and cursor.** Pages use a keyset cursor on each list's current sort, never `OFFSET`:

- board, Indeed, posts Matches and Review: effective posted time (`postedAt`, else `publishedAt` at 00:00 UTC, else `firstSeenAt`; `effectivePostedAt`) descending, then job id;
- posts Disqualified: newest `decidedAt` descending, then effective posted time, then job id;
- Junk: `firstSeenAt` descending, then job id;
- Applications: newest decision first, as `job_decision_list` orders today, then job id.

Paging is plain keyset with no snapshot (my call). New matches arriving at the top never disturb loaded pages. A job whose sort key moves while the user scrolls (a `db:renormalize` or `db:role-links` rewrite, a job ageing out of 7d, a re-decided rejected match) can be skipped or seen twice until the next background refetch, which recomputes every cursor from the first page. The browser drops a job id it has already listed, so a duplicate never shows. These moves are rare and heal within the 30 s freshness window, so a snapshot (`asOf`) is not worth the extra signatures.

The effective posted time becomes a SQL expression (or a stored column; builder's call) so the cursor and an index can use it. Every list is complete: there is no row cap.

**Indexes.** The count and page queries must be fast for the owner's volume (about 20,000 rejected matches a week). Add indexes as `EXPLAIN ANALYZE` shows they're needed; targets under "Done when".

### Browser data layer

- Add `@tanstack/react-query`. One `QueryClient` per browser session in a provider under `app/(app)/layout.tsx`.
- Query keys name exactly what a read depends on, for example `['list', scope, list, window, profile, source]`, `['counts', scope, window, profile, source]`, `['job', scope, jobId]`, `['apps', status]`.
- Lists use `useSuspenseInfiniteQuery` with a first page of 20 and later pages of 10; `getNextPageParam` returns the last job's cursor, or nothing at the end.
- Scrolling: an `IntersectionObserver` on a sentinel near the end of the loaded rows fetches the next page. A small `skeleton` row shows while it loads. A keyboard user reaches the next page by moving past the last row (the sentinel comes into view), so no button is needed.
- Freshness: `staleTime` 30 s; refetch on window focus and on remount when stale. Only loaded pages are refetched.
- The server render prefetches the first page of the URL's list, the counts, and the open job's detail, and hands them over with `HydrationBoundary`, so the first view shows data rather than skeletons.
- Value lists (labels) are read once on the server as today, but alongside the list reads, not before them.

### Navigation

- The view state stays in the URL (`list`, `tab`, `profile`, `source`, `job`; Applications `status`, `job`), so links and the back button work.
- In-page changes (open a job, change list, tab, profile or source) update the URL without a server round trip (`window.history.pushState`, which Next's router keeps in sync) and change the query keys. The new key's cached data shows at once, or its boundary's skeleton.
- Opening a job reads only that job's detail (`selectedRows`, postings, post details, hand email; `loadEmail` on Applications). The list keeps its loaded pages and scroll position.
- A full load or a shared link still goes through the server, which keeps today's redirects: a decided job opened by link goes to Applications; an Indeed-only job opened on `/` goes to `/indeed`; a page whose source is off goes where it does today.
- A job opened by link that isn't in the loaded pages still shows its detail; the list shows from the top.
- Switching between `/`, `/indeed` and `/posts` is a normal route change. Its shell renders at once (a `loading.tsx` per route with the list and detail skeletons), and the browser cache fills in what it already has.

### Decisions

- Marking a job (Applied, Not for me, Expired), a review choice, a rescue and an Applications move all update the cache at once: the job leaves the list it was in, the counts change by one, and on a wide screen the next job opens, as today.
- Then the affected keys are invalidated once (the source list, the destination list, the counts). There's no `router.refresh`.
- A refused save rolls the change back and shows the error toast as today. Undo restores the cache and invalidates the same keys.
- `mark-viewed` updates the job's `viewed` flag in the cache instead of refreshing the page.

### Loading and errors

- Each page has a list boundary, a detail boundary and a counts boundary. A count with no data yet shows nothing (a dash), not a skeleton.
- A failed page read shows an inline error in its area with a Retry button; the rest of the page stays usable. A failed count hides the number.

## Done when

Measured on dev with the owner's account through the edge logs, as in the investigation:

- opening a post or job: the list makes no new read; the detail shows from cache at once when seen before, else within about 1 s;
- switching list, window or profile: cached shows at once; uncached first page within about 1 s;
- a first load of `/posts` is faster than the 6.3 s measured today;
- marking a job: the job leaves the list at once; one round of invalidation reads follows, not a second page render;
- Disqualified pages past 1000 jobs;
- every count matches its list's length when the list is scrolled to the end (test on seeded data).

## Left to the builder

- Function names, signatures, return shapes, and whether the page and count functions extend `match_details` or are new ones.
- How cursors are encoded.
- Whether effective posted time is computed or stored, and which indexes are needed.
- How the lists' current tests (`group.spec.ts`, `lists.spec.ts`, view specs) move to the SQL functions and the new hooks; the rules they pin stay pinned.
- How the PRs are split. A sensible order: database functions and indexes; the query layer and Social posts; the job board and Indeed; Applications.
