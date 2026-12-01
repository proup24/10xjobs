# Social posts paused notice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Social posts page shows the job board's paused-searches notice and its Resume button.

**Architecture:** `PostsView` gains a `notice` slot like `MatchesView`'s; `posts/page.tsx` passes the existing `SearchesNotice` inside `Suspense`. No engine or database change.

**Tech Stack:** Next.js (App Router, server components), React, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-01-posts-paused-notice-design.md`

## Global Constraints

- Reuse `SearchesNotice` (`apps/web/src/components/matches/searches-notice.tsx`) unchanged: same title, text and "Resume searches" button.
- Wrap it in `<Suspense fallback={null}>`: a slow or failing engine never holds up the posts list.
- UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens.

## Review Focus

1. The engine hangs on the state read: the posts list still renders (covered by `SearchesNotice` streaming; Task 1 test `renders without waiting on the engine`).
2. On a phone with a job open, the header row is hidden (`state.job && 'hidden md:flex'`); on both Matches and Social posts the notice sits right after the heading row, outside the phone-hidden heading, so it still shows on a phone with a job open (Task 1 test `renders the notice under the heading`).

---

### Task 1: Notice on the Social posts page

**Files:**

- Modify: `apps/web/src/components/posts/posts-view.tsx` (props near line 159; header block near line 377)
- Modify: `apps/web/src/app/(app)/posts/page.tsx` (the `<PostsView … />` return)
- Test: `apps/web/src/components/posts/posts-view.spec.tsx`, `apps/web/src/app/(app)/posts/page.spec.tsx`

**Interfaces:**

- Produces: `PostsView` prop `notice?: ReactNode` — "Shown under the heading, above the list: the paused searches notice, streamed in." (same doc line as `MatchesView`'s).

- [ ] **Step 1: Failing tests**
  - `posts-view.spec.tsx` › `renders the notice under the heading`: render `PostsView` with `notice={<p>paused-notice</p>}`; `expect(screen.getByText('paused-notice')).toBeTruthy()`.
  - `posts/page.spec.tsx` › `passes the paused notice to the view`: after rendering the page, `render(<>{viewProps.last?.notice as ReactNode}</>)` with `engineClient` mocked (`vi.mock('@/lib/engine/server', …)`, `searchesState` resolving `{ kind: 'ok', data: { paused: true, lastActiveAt: '2026-11-27T17:41:00.000Z' } }`); `expect(await screen.findByRole('button', { name: 'Resume searches' })).toBeTruthy()`.
  - `posts/page.spec.tsx` › `renders without waiting on the engine`: `searchesState` returns a never-settling promise; the page call resolves and `viewProps.last` is set.
- [ ] **Step 2: Run** `npx vitest run --config apps/web/vitest.config.mts src/components/posts/posts-view.spec.tsx "src/app/(app)/posts/page.spec.tsx"` (from the repo root; adjust to the web project's vitest config path). Expected: the new tests FAIL.
- [ ] **Step 3: Implement**: add the `notice` prop to `PostsView` and render `{notice}` directly under the heading row (inside the same hide-on-phone wrapper as Matches does, or right after the row with the same `state.job && 'hidden md:flex'` rule); in `posts/page.tsx` pass `notice={<Suspense fallback={null}><SearchesNotice /></Suspense>}`.
- [ ] **Step 4: Run** the two spec files → PASS; then `npx nx affected -t lint test build typecheck --base=origin/main` → PASS.
- [ ] **Step 5: Commit** `feat(web): paused searches notice on Social posts`, push `feat/posts-paused-notice`, open the PR to `main`.
