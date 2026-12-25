# Block author timeout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Blocking or unblocking a LinkedIn post author takes under 1 s and does what #220 defined.

**Architecture:** One raw-SQL migration adds a partial GIN index on `post_author_keys("postSources")` and rewrites the two trigger functions on `blocked_authors` to start from the author's posts. The link-group helpers and the triggers themselves stay. The Block dialog gets a true text.

**Tech Stack:** PostgreSQL 17 (Supabase), Prisma Next raw-SQL migrations, Vitest with `pg` and supabase-js, Next.js.

**Spec:** `docs/superpowers/specs/2026-12-24-block-author-timeout-design.md` (PR #282)

**Already tried:** the SQL below ran on the local stack in a rolled-back transaction, with 5,000 roles and 5 by the author. Block went from 9.4 s to 19 ms. Unblock with 5,000 `source = 'block'` decisions went from 10.2 s (starting from the author, but without the `linked` step) to 20 ms. The index took 0.4 s to build over 29,000 posts; dev has about 9,900, and a cold read of its table took 4 to 6 s. So the 30 s limit in the spec is not a concern and no further timing is needed before the merge.

## Global Constraints

- Branch `feat/block-author-timeout` from `origin/main` in a new worktree (`.worktrees/block-author-timeout`). Never stack it on PR #282. One PR for both tasks.
- "A block saves with its labels or not at all": no `EXCEPTION` block in either trigger function.
- `apps/db-tests/src/block-author-labels.db.spec.ts`: the existing tests pass unchanged; only add to the file.
- Don't change `link_group_all_blocked`, `link_group_has_author`, `job_link_group`, `post_author_keys` or the matcher.
- Both functions keep `LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''` and `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated`.
- Migrations: create with `pnpm --filter @xjobs/database exec prisma migration new --name <slug>`, edit only the `operations` getter, self-emit with `node <dir>/migration.ts`.
- Local database commands need the prefix `env XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres` (written `$LOCAL` below; set it with `LOCAL='env …'`). Without it they target the shared dev database. The local stack is shared with other sessions: migrate it, don't reset it.

## Review Focus

1. **A linked role among many block decisions:** Postgres may run `link_group_has_author` before the "has link keys" filter and walk every decision again. Unblock must stay cheap (Task 1, volume test for unblock, which has linked roles).
2. **An author known only as the original of a share:** blocking them labels the sharer's role (Task 1 `an author who is only the original of a share`).
3. **A listing that joins the group after the label:** an unblock must stop the other author's role from hiding it (Task 1 `a listing that joined later`).
4. **A labelling failure:** the block must not be saved without its labels (Task 1 `a labelling failure undoes the block`).
5. **Another user's matches on the same author's roles:** they must get no decision, although the lookup now starts from roles shared by all users (existing test `leaves R3, R4's applied decision, and B's decisions untouched`; no new test needed).

---

### Task 1: Triggers that start from the author

**Files:**

- Create: `libs/database/src/migrations/app/<timestamp>_block_author_index/`
- Modify: `libs/database/src/migrations/app/refs/db.json` (add the invariant, keep the hash)
- Modify: `libs/database/src/migrations-step/plan-steps.spec.ts` (invariant count in "real history from empty", plus one)
- Test: `apps/db-tests/src/block-author-labels.db.spec.ts` (add cases)
- Test: `apps/db-tests/src/block-author-volume.db.spec.ts` (create)

**Interfaces:**

- Consumes: `seedVolume(userId, volume)`, `cleanupVolume()`, `TIMING_VOLUME` from `support/volume.ts`; `withCatalog` from `support/pg.ts`. Volume post authors are `profile:author0` to `profile:author199`.
- Produces: index `normalized_jobs_post_author_keys_gin`; invariant `block-author-index`.

- [ ] **Step 1: Add the behaviour tests to `block-author-labels.db.spec.ts`**

In the outer `describe`:

- `an author who is only the original of a share is labelled`: `block(a, acme)` only. The decision on `r2` has `reason: 'blocked_author'`, `source: 'block'`; there is none on `r1`.
- `a labelling failure undoes the block`: in `withCatalog`, one transaction that always ends in `ROLLBACK`:

```ts
await c.query('BEGIN');
await c.query(`ALTER TABLE public.job_decisions ADD CONSTRAINT test_no_block CHECK (source <> 'block') NOT VALID`);
await c.query('SAVEPOINT s');
await expect(c.query(`INSERT INTO public.blocked_authors (id, "userId", "authorKey") VALUES (gen_random_uuid(), $1, $2)`, [a.id, jane])).rejects.toMatchObject({ code: '23514' });
await c.query('ROLLBACK TO SAVEPOINT s');
// then: no blocked_authors row for a.id and jane
```

In `describe('linked jobs')`:

- `a listing that joined later: unblocking one author frees the other's role`:
  1. Jane's role has link key `K` (`linkKey()`); Acme's role has `linkedin-job:<id>` with `id = linkedinJobId()`.
  2. Block both authors. Both roles have a `source: 'block'` decision.
  3. `seedKeyedListing({ jobKey: K, linkedinId: id })` joins the two groups.
  4. Unblock Acme. Neither role has a decision.

- [ ] **Step 2: Write `block-author-volume.db.spec.ts`**

One user (`createTestUser`), seeded once in `beforeAll` (timeout 120 s) with `seedVolume(user.id, { ...TIMING_VOLUME, boardQualified: 0, boardReview: 0, boardRejected: 0, junkPosts: 0, rescues: 0, applied: 0, dismissed: 0 })`: 5,060 roles over 200 authors. `afterAll`: `cleanupVolume()`, then `cleanupTestUsers()`.

The measured statements run over `withCatalog`, not a user client, because the counters are readable only inside the transaction. Say so in a comment. Each test runs in one transaction that ends in `ROLLBACK`, so the tests don't affect each other:

```ts
/** Calls of each public function so far in this transaction (needs track_functions = 'all'). */
const calls = async (c: pg.Client): Promise<Record<string, number>> => {
  const { rows } = await c.query<{ funcname: string; calls: string }>(`SELECT funcname, calls FROM pg_stat_xact_user_functions WHERE schemaname = 'public'`);
  return Object.fromEntries(rows.map((r) => [r.funcname, Number(r.calls)]));
};
const seqScans = async (c: pg.Client): Promise<number> => {
  const { rows } = await c.query<{ seq_scan: string }>(`SELECT seq_scan FROM pg_stat_xact_user_tables WHERE schemaname = 'public' AND relname = 'normalized_jobs'`);
  return Number(rows[0]?.seq_scan ?? 0);
};
```

Every test starts with `BEGIN`, then `SET LOCAL track_functions = 'all'`. Get `mine`, the number of roles whose parent post has author `profile:author7`, from the database, and expect it to be between 1 and 100. Compare counts taken just before and just after the measured statement.

- `a block walks only the author's roles`: insert the block for `profile:author7`. `mine` decisions have `source = 'block'`; `job_link_group` calls are at most `2 * mine`; `seqScans` rises by 0.
- `an unblock walks only the author's roles and the linked ones`:
  1. Set `"linkKeys"` to `ARRAY['ats:greenhouse:acme:volume-' || id]` on 3 roles of other authors.
  2. Insert the block for `profile:author7`, then a `dismissed` / `blocked_author` / `block` decision for every other volume role (`ON CONFLICT DO NOTHING`).
  3. `ANALYZE public.normalized_jobs; ANALYZE public.job_decisions;`
  4. Measure the delete of the block. The author's `mine` decisions are gone and every other one is still there; `link_group_has_author` calls are at most 3; `job_link_group` calls are at most `2 * mine + 6`.

- [ ] **Step 3: Run both files and see the volume tests fail**

Run: `$LOCAL pnpm exec vitest run --config apps/db-tests/vitest.config.mts block-author`
Expected: both volume tests FAIL on the number of `job_link_group` calls (about 5,000). The three new behaviour tests PASS already: they protect today's behaviour.

- [ ] **Step 4: Write the migration `block_author_index`**

Same-hash raw-SQL shape as `20261224T1234_input_trigger_columns/migration.ts` (start and end snapshot are the current `refs/db.json` hash). One `rawSql` op: id `indexes.post_author_keys`, `invariantId: 'block-author-index'`, `operationClass: 'data'`, table `normalized_jobs`, with these `execute` steps:

1. The index:

```sql
CREATE INDEX IF NOT EXISTS normalized_jobs_post_author_keys_gin
  ON public.normalized_jobs USING gin (public.post_author_keys("postSources"))
  WHERE kind = 'post';
COMMENT ON FUNCTION public.post_author_keys(jsonb) IS
  'Indexed by normalized_jobs_post_author_keys_gin: a migration that changes this function must also REINDEX it.';
```

2. `label_blocked_author_jobs()`, whose body is this statement, then `RETURN NULL`:

```sql
WITH author_roles AS MATERIALIZED (
  SELECT r.id, r."linkKeys"
    FROM public.normalized_jobs p
    JOIN public.normalized_jobs r ON r."parentJobId" = p.id AND r.kind = 'post_role'
   WHERE p.kind = 'post'
     AND public.post_author_keys(p."postSources") @> ARRAY[NEW."authorKey"]
), candidates AS MATERIALIZED (
  SELECT id FROM author_roles
  UNION
  SELECT g.id FROM author_roles a CROSS JOIN LATERAL public.job_link_group(a.id) g(id)
   WHERE cardinality(a."linkKeys") > 0
), labelled AS MATERIALIZED (
  SELECT c.id FROM candidates c
    JOIN public.normalized_jobs j ON j.id = c.id AND j.kind = 'post_role'
   WHERE EXISTS (SELECT 1 FROM public.job_matches m
                  WHERE m."userId" = NEW."userId" AND m."jobId" = c.id)
     AND public.link_group_all_blocked(NEW."userId", c.id)
)
INSERT INTO public.job_decisions ("userId", "jobId", status, reason, source, "matchSnapshot")
SELECT NEW."userId", m."jobId", 'dismissed', 'blocked_author', 'block',
       jsonb_agg(jsonb_build_object('profileId', m."profileId", 'outcome', m.outcome,
                 'matcherVersion', m."matcherVersion", 'checks', m.checks))
  FROM labelled l
  JOIN public.job_matches m ON m."jobId" = l.id AND m."userId" = NEW."userId"
 GROUP BY m."jobId"
ON CONFLICT ("userId", "jobId") DO NOTHING;
```

3. `unlabel_blocked_author_jobs()`, whose body is this statement, then `RETURN NULL`:

```sql
WITH author_roles AS MATERIALIZED (
  SELECT r.id
    FROM public.normalized_jobs p
    JOIN public.normalized_jobs r ON r."parentJobId" = p.id AND r.kind = 'post_role'
   WHERE p.kind = 'post'
     AND public.post_author_keys(p."postSources") @> ARRAY[OLD."authorKey"]
), linked AS MATERIALIZED (
  SELECT d.id, d."jobId"
    FROM public.job_decisions d
    JOIN public.normalized_jobs j ON j.id = d."jobId" AND cardinality(j."linkKeys") > 0
   WHERE d."userId" = OLD."userId" AND d.source = 'block'
), candidates AS MATERIALIZED (
  SELECT d.id, d."jobId"
    FROM public.job_decisions d JOIN author_roles a ON a.id = d."jobId"
   WHERE d."userId" = OLD."userId" AND d.source = 'block'
  UNION
  SELECT l.id, l."jobId" FROM linked l
   WHERE public.link_group_has_author(l."jobId", OLD."authorKey")
)
DELETE FROM public.job_decisions d USING candidates c
 WHERE d.id = c.id AND NOT public.link_group_all_blocked(OLD."userId", c."jobId");
```

The header comment of the migration records what the SQL can't show: `@>` is needed for the index (`= ANY` can't use it); `MATERIALIZED` is needed because Postgres otherwise runs the group walks before the cheap filters; and `linked` exists because a listing can join a group after the label was written.

Add `block-author-index` to the end of `invariants` in `refs/db.json`, keeping every other entry and the hash, and raise the count in `plan-steps.spec.ts`.

- [ ] **Step 5: Emit and apply**

Run: `node libs/database/src/migrations/app/<timestamp>_block_author_index/migration.ts && $LOCAL pnpm db:migrate`
Then: `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -c "SELECT indexdef FROM pg_indexes WHERE indexname = 'normalized_jobs_post_author_keys_gin'"`
Expected: one row. If the migrate says "Already up to date" and there is no row, the invariant is missing from `refs/db.json`.

- [ ] **Step 6: Run the tests again**

Run: the command of Step 3, then `$LOCAL npx nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static` and `npx nx test @xjobs/database`
Expected: all PASS.

- [ ] **Step 7: Check that the generated types did not change**

Run: `$LOCAL pnpm db:types && git diff --exit-code libs/database/src/supabase/database.types.ts`
Expected: exit 0.

- [ ] **Step 8: Commit** as `fix(database): blocking an author starts from the author's posts`

---

### Task 2: The Block dialog text

**Files:**

- Modify: `apps/web/src/components/posts/block-author-button.tsx:55` (the text) and the comment above `invalidatePosts` ("within minutes" becomes "later")
- Test: `apps/web/src/components/posts/post-section.spec.tsx:524`

- [ ] **Step 1: Change the expected text in `confirms, then blocks the sharer by key and toasts`** to exactly:

`Their posts are marked Not for me now and are never emailed. They move to Disqualified later, which can take an hour.`

- [ ] **Step 2: See it fail.** Run: `pnpm exec vitest run --config apps/web/vitest.config.mts post-section`. Expected: that test FAILS on the text.
- [ ] **Step 3: Set the same text as the dialog's `description`.**
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit** as `fix(web): the Block dialog says when posts move`
- [ ] **Step 6: Run what CI runs, then open the PR**

Run: `npx nx affected -t lint test build typecheck`. Expected: all green.
Push with `git push -u origin feat/block-author-timeout` and open the PR to `main`. The body carries the rollout check below.

---

## Rollout check (after the merge and the dev deploy)

Do it before slice 28 PR 2 is live, because the worker then deletes the `match_requests` lines.

1. Claude, read-only on dev: the index exists, and `EXPLAIN SELECT id FROM normalized_jobs WHERE kind = 'post' AND post_author_keys("postSources") @> ARRAY['profile:x']` uses it. If the read-only role may not run the function, skip the `EXPLAIN` and rely on step 4.
2. Owner: block an author who has roles under Matches, wait until Claude has read the rows, then unblock.
3. Claude, after each: the `blocked_authors` row, the `source = 'block'` decisions (there after the block, gone after the unblock), and a `profile` / `eligibility_changed` line per published profile, whose `seq` rises on the unblock.
4. Claude: no 57014 for `blocked_authors` in the Postgres log, and both requests took under 1 s in the API log.
5. Record the result on the slice 28 page, whose last owner check this closes.
