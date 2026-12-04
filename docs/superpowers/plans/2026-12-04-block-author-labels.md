# Block author labels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Blocking a LinkedIn post author dismisses ("Not for me") the user's undecided matches from that author in the same transaction; unblocking removes those automatic dismissals.

**Architecture:** Two triggers on `public.blocked_authors` (AFTER INSERT, AFTER DELETE) write and delete `job_decisions` rows with `reason = 'blocked_author'` and `source = 'block'`. A SQL helper `public.post_author_keys(jsonb)` mirrors the engine's `postAuthors` so both agree on "from that author". The web shows the new reason as "You blocked this author", outside the picker.

**Tech Stack:** Prisma contract + `@prisma/orm-postgres` migrations (rawSql ops), Supabase Postgres, Vitest db-tests (`apps/db-tests`), Next.js web app.

**Spec:** `docs/superpowers/specs/2026-12-04-block-author-labels-design.md`

## Global Constraints

- Reason code `blocked_author`, label exactly `You blocked this author`; source value `block`.
- `blocked_author` is never offered in the "Not for me" picker nor accepted by webhook callbacks (`DISMISS_REASONS` stays as is).
- A job that already has a `job_decisions` row (applied, expired or dismissed) is never changed by a block.
- Unblock deletes only `source = 'block'` rows, and only on jobs with no remaining blocked author of that user.
- A user's edit of an automatic decision makes it theirs: `saveDecision` already sets `source: 'app'` on update (`apps/web/src/lib/applications/decide.ts:109`); keep it.
- No backfill for existing blocks.
- Migration: advance `libs/database/src/migrations/app/refs/db.json` `hash` to the new `to`, keep every existing invariant and add the new ones; regenerate `libs/database/src/supabase/database.types.ts` (`pnpm db:types`). If another merged PR moved the ref first, rebase and re-plan the migration.

## Review Focus

- A role shared by two people where only the sharer is blocked (the original author's key under `original.author`): it is labelled, as the matcher rejects it. Test in Task 1.
- Author keys in `postSources` with mixed case: compare lowercased (`blocked_authors` keys are lowercased by an existing trigger). Test in Task 1.
- A job matched by two of the user's profiles: one decision, not a unique-violation error that fails the block. Test in Task 1.
- Another user's matches of the same post are untouched by the block and by the unblock. Test in Task 1.
- Blocking through the user's own client (RLS, not the service role) still writes the decisions: the triggers are `SECURITY DEFINER`. Test in Task 1 uses `a.client`.

---

### Task 1: Triggers that label and unlabel

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (the `JobDecision` checks `job_decisions_source` and `job_decisions_reason`; the `BlockedAuthor` and `JobDecision` comments)
- Create: `libs/database/src/migrations/app/<generated>_block_author_labels/` (via `db:migration:plan`)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Test: `apps/db-tests/src/block-author-labels.db.spec.ts`

**Interfaces:**

- Produces: `public.post_author_keys(p_sources jsonb) RETURNS text[]` (IMMUTABLE, `search_path = ''`): the lowercased `key` of each `sources[].author` and `sources[].original.author`, empty and null keys left out, deduplicated. Triggers `label_blocked_author_jobs` (AFTER INSERT) and `unlabel_blocked_author_jobs` (AFTER DELETE) on `public.blocked_authors`, FOR EACH ROW, functions `SECURITY DEFINER SET search_path = ''`.

- [ ] **Step 1: Write the failing tests** in `block-author-labels.db.spec.ts`, using fixtures `seedProfile`, `publishProfile`, `seedPost` / `postDetail`, `seedPostRole`, `seedMatchOn`, `cleanupDetailedJobs`, `createTestUser`. Users A and B; post P1 by `profile:jane-<uuid>` with role R1 (A matched qualified on profile p1 and review on profile p2; B matched qualified); post P2 by `company:acme-<uuid>` shared by Jane (original author Acme, sharer Jane) with role R2 (A rejected); post P3 by someone else with role R3 (A qualified); role R4 from Jane's post P4 already marked applied by A.
  - `blocking Jane as A (a.client insert) dismisses R1 and R2 with reason blocked_author and source block`: read `job_decisions` with admin for A: exactly R1 and R2 have `{ status: 'dismissed', reason: 'blocked_author', source: 'block' }`, `matchSnapshot` is an array of 2 entries for R1 (one per profile) with `profileId`, `outcome`, `matcherVersion`, `checks`.
  - `leaves R3, R4's applied decision, and B's decisions untouched`: R3 has no row; R4 is still `applied` with `source: 'app'`; B has no rows.
  - `matches the key case-insensitively`: a post whose `postSources` author key is `profile:Mixed-<uuid>`; blocking `profile:mixed-<uuid>` dismisses its role.
  - `unblocking Jane removes only the block rows`: before unblocking, A edits R1's decision (`update({ reason: 'company', source: 'app' })`); after `delete` of the block via `a.client`: R1 stays (`source: 'app'`), R2's row is gone, R4 is still applied.
  - `a role with two blocked authors stays dismissed until both are unblocked`: block Acme and Jane, then unblock Jane: R2 is still dismissed with `source: 'block'`; unblock Acme: R2's row is gone.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm db:test -- src/block-author-labels.db.spec.ts`
Expected: FAIL (no decisions written; then check violations for `blocked_author`).

- [ ] **Step 3: Contract checks.** In `contract.prisma`: `job_decisions_source` becomes `source IN ('app','webhook','email','block')`; `job_decisions_reason` adds `'blocked_author'` to the list. Update the `source` comment (`'block'`: written by the blocked-author trigger) and the `BlockedAuthor` comment (a block also dismisses the user's undecided matches from that author; an unblock removes those dismissals).

- [ ] **Step 4: Plan the migration** with `pnpm --filter @xjobs/database db:migration:plan`, then add `rawSql` ops after the planned check changes, each with its own `invariantId`, following `20261204T0319_posting_language_preference/migration.ts` (header NOTE about re-adding invariants):
  - `block-author-labels-keys`: `post_author_keys`.
  - `block-author-labels-triggers`: the two trigger functions and triggers.

  Insert trigger body (the decision for each of the user's matched role jobs whose parent post has `NEW."authorKey"` among `post_author_keys(pj."postSources")`):

  ```sql
  INSERT INTO public.job_decisions ("userId", "jobId", status, reason, source, "matchSnapshot")
  SELECT NEW."userId", m."jobId", 'dismissed', 'blocked_author', 'block',
         jsonb_agg(jsonb_build_object('profileId', m."profileId", 'outcome', m.outcome,
                   'matcherVersion', m."matcherVersion", 'checks', m.checks))
  FROM public.job_matches m
  JOIN public.normalized_jobs j ON j.id = m."jobId" AND j.kind = 'post_role'
  JOIN public.normalized_jobs pj ON pj.id = j."parentJobId"
  WHERE m."userId" = NEW."userId"
    AND NEW."authorKey" = ANY (public.post_author_keys(pj."postSources"))
  GROUP BY m."jobId"
  ON CONFLICT ("userId", "jobId") DO NOTHING;
  ```

  Delete trigger: delete the user's `source = 'block'` rows whose job's parent post has `OLD."authorKey"` among its keys and no remaining `blocked_authors` row of `OLD."userId"` whose key is among them (AFTER DELETE: the removed row is already gone). The new row needs an `id`: check `job_decisions.id` has a database default (it does, `gen_random_uuid()`).

- [ ] **Step 5: Advance the ref and apply.** Set `refs/db.json` `hash` to the migration's `to`, keep all invariants and append the two new ones. `pnpm db:reset`, then `pnpm db:types`. Check with `select pg_get_functiondef('public.post_author_keys(jsonb)'::regprocedure)`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `pnpm db:test -- src/block-author-labels.db.spec.ts src/blocked-authors.db.spec.ts src/job-decisions.db.spec.ts src/eligibility-version.db.spec.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add libs/database apps/db-tests/src/block-author-labels.db.spec.ts
git commit -m "feat(database): blocking an author dismisses their matched roles"
```

### Task 2: Show the reason, keep it out of the counts

**Files:**

- Modify: `libs/database/src/enums/dismiss-reason.enum.ts`, `libs/database/src/enums/index.ts`
- Modify: `apps/web/src/components/applications/decision-row.tsx`, `apps/web/src/components/applications/applications-view.tsx:215`
- Modify: `apps/web/src/components/posts/block-author-button.tsx:37`, `apps/web/src/app/(app)/preferences/actions.ts:180-183`
- Modify: `apps/xjobs/src/scripts/analyze-matches/sections.ts:206`
- Test: `apps/web/src/components/applications/applications-view.spec.tsx`, `apps/web/src/components/posts/post-section.spec.tsx:243`, `apps/web/src/components/matches/dismiss-dialog.spec.tsx`

**Interfaces:**

- Consumes: reason `blocked_author`, source `block` (Task 1).
- Produces: in `@xjobs/database/enums`: `AUTO_DISMISS_REASON_LABELS: Record<'blocked_author', string>` (`{ blocked_author: 'You blocked this author' }`) and `dismissReasonLabel(reason: string | null): string | null` (a `DISMISS_REASON_LABELS` or `AUTO_DISMISS_REASON_LABELS` entry, else null).

- [ ] **Step 1: Write the failing tests**
  - `applications-view.spec.tsx`: `a decision the block wrote reads "Not for me · You blocked this author"` (a dismissed row with `reason: 'blocked_author'`: the list line contains `You blocked this author`, and the open detail's reason shows `You blocked this author`, not `No reason`).
  - `dismiss-dialog.spec.tsx`: `the picker never offers the block reason` (open the reason select: no option named `You blocked this author`).
  - `post-section.spec.tsx:243`: the confirm description is `Their posts are marked Not for me and move to Disqualified within a few minutes. They are never emailed.`

- [ ] **Step 2: Run to verify they fail**

Run: `npx nx test @xjobs/web -- applications-view dismiss-dialog post-section`
Expected: the first and third FAIL; the picker test passes already (it guards the change).

- [ ] **Step 3: Implement.** Add the enum exports; `decisionLine` and the detail's `<dd>` use `dismissReasonLabel(row.reason)`. `dismissReason` keeps returning only picker codes (the edit dialog opens with no reason for an automatic one). New block confirm copy as above. `revalidateBlocked()` also revalidates `/applications` and `/`. In `sections.ts` add `AND d.source <> 'block'` to the dismissed-decisions filter, with a comment: automatic dismissals say nothing about the matcher's rules.

- [ ] **Step 4: Run to verify they pass**

Run: `npx nx affected -t lint test build typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add libs/database/src/enums apps/web apps/xjobs/src/scripts/analyze-matches/sections.ts
git commit -m "feat(web): show the blocked-author reason on Not for me decisions"
```

### Task 3: PR

- [ ] **Step 1:** `git push -u origin feat/block-author-labels`; `gh pr create` to `main`. The body lists the dev check after merge and deploy: block an author with a qualified role on Social posts → the role leaves Matches on the confirm's refresh and Applications shows "Not for me · You blocked this author"; unblock → the role is back and the decision is gone.
