# Matches list select Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Matches pages, the list tabs become a "List" select first in the filter row, and Social posts shows the page switch under its heading on the left.

**Architecture:** One change to the shared `MatchFilters` (`apps/web/src/components/matches/match-filters.tsx`): the list `Tabs` becomes a `FilterSelect` placed before Profile and Source. One change to the Social posts header in `posts-view.tsx`. Lists, URL state and counts are unchanged.

**Tech Stack:** Next.js, React, `components/ui` (`Select`), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-04-matches-list-select-design.md`

## Global Constraints

- The select's accessible name is `List`; each option reads `<Label> (<count>)` exactly as the tabs do today (`Matches (3)`, `Junk (–)` while counts load).
- Order in the row: List, Profile, Source. The "Posted" time tabs stay tabs.
- Job board and Indeed lists: Matches, Review. Social posts: Matches, Review, Disqualified, Junk. No Disqualified on the job board.
- Build only from `components/ui` and theme tokens (`apps/web/DESIGN.md`).

## Review Focus

- A draft profile (`sourceItems === null`): today the list tabs are hidden; the List select must be hidden too. Test in Task 1.
- Counts still loading (`–`) on Social posts: the select's options and its shown value carry the dash. Test in Task 1 (existing `Matches (–)` case, rewritten).
- Picking the list already selected does not push a new URL or close the open job. Test in Task 1.
- Narrow screens: the row keeps `flex-wrap`, so three selects wrap rather than overflow (checked by eye in Task 2).
- An open job on mobile hides the header (`state.job && 'hidden md:flex'`); the moved switch must hide with it. Test in Task 2.

---

### Task 1: List select in MatchFilters

**Files:**

- Modify: `apps/web/src/components/matches/match-filters.tsx`
- Test: `apps/web/src/components/matches/matches-view.spec.tsx:135-147`, `apps/web/src/components/posts/posts-view.spec.tsx:411,479-492,613-616`

**Interfaces:**

- Consumes: `MatchFilters` props unchanged (`lists`, `list`, `onList`, …).
- Produces: a combobox named `List` whose options are `${label} (${count})`.

- [ ] **Step 1: Rewrite the tests to the select.** In both specs, replace `within(getByRole('tablist', { name: 'List' }))…getByRole('tab', …)` with: open `getByRole('combobox', { name: 'List' })`, then `getByRole('option', { name: 'Review (1)' })` etc.; switching clicks the option. Keep every expected label and URL (`/?list=review`). Add:
  - `matches-view.spec.tsx`: `puts the List select before the Profile select` (`compareDocumentPosition` of the `List` and `Profile` comboboxes: List first).
  - `matches-view.spec.tsx`: `picking the current list changes nothing` (choose `Matches (3)` while on matches with `job: 'mid'` open: `push` not called).
  - `posts-view.spec.tsx`: the draft-profile case asserts `queryByRole('combobox', { name: 'List' })` is null.

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test @xjobs/web -- matches-view posts-view`
Expected: FAIL (no `List` combobox).

- [ ] **Step 3: Implement.** In `MatchFilters`, drop the list `Tabs`; render `FilterSelect label="List"` with `items={lists.map((l) => ({ value: l.value, label: \`${l.label} (${l.count})\` }))}`first inside the`flex flex-wrap gap-2`row, only when`sourceItems`is not null.`onChange`calls`onList`only when the value differs from`list`. Update the component's doc comment (List, Profile and Source selects, then the time tabs). Keep the `count` type as it is today (number, or the dash the posts page passes).

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx test @xjobs/web -- matches-view posts-view`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/matches apps/web/src/components/posts/posts-view.spec.tsx
git commit -m "feat(web): pick the matches list from a select"
```

### Task 2: Page switch on the left on Social posts

**Files:**

- Modify: `apps/web/src/components/posts/posts-view.tsx:384-393`
- Test: `apps/web/src/components/posts/posts-view.spec.tsx`

**Interfaces:**

- Consumes: `SourceSwitch` unchanged.

- [ ] **Step 1: Write the failing test** `posts-view.spec.tsx`: `shows the page switch under the heading` (the `navigation` named `Matches source` follows the `Social posts` heading in document order and is not in the same row: the heading and the nav are not children of the same element).

- [ ] **Step 2: Run to verify it fails**

Run: `npx nx test @xjobs/web -- posts-view`
Expected: FAIL.

- [ ] **Step 3: Implement.** Mirror the job board (`matches-view.tsx:195-198`): the `h1` alone, hidden on mobile with an open job (`state.job && 'hidden md:block'`), then `<SourceSwitch current="posts" tabs={tabs} />` in its own element with the same hiding, before `{notice}`. Drop the `justify-between` wrapper.

- [ ] **Step 4: Run and check by eye.** `npx nx affected -t lint test build typecheck` passes. Then run the web app (the `run` skill) and look at `/`, `/indeed` and `/posts` at 360 px and desktop width: the switch sits on the left under the heading on all three, and the List / Profile / Source row wraps without overflow.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/posts
git commit -m "feat(web): page switch under the heading on Social posts"
```

### Task 3: Roadmap note and PR

- [ ] **Step 1:** Add a later idea to `docs/roadmap/README.md` (where later ideas are listed): a rejection summary page for the job board (rejections per day by failed rule, a few samples per rule), instead of a Disqualified list (about 33,000 rejected matches a week on dev, 2026-12-04). Commit `docs(roadmap): rejection summary idea`.
- [ ] **Step 2:** `git push -u origin feat/matches-list-select`; `gh pr create` to `main`, with before/after screenshots of `/` and `/posts`.
