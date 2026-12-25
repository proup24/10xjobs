# RLS policies read auth.uid() once per query: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every RLS policy in the Prisma contract calls `(select auth.uid())`, and CI fails if a plain call comes back.

**Architecture:** One mechanical edit to the contract, one planned migration (44 creates, then 44 drops) and one database test that reads `pg_policies`. No application code changes.

**Tech Stack:** Prisma ORM 8 rc (contract and migrations), Supabase Postgres, Vitest.

**Spec:** `.ledger/work/rls-initplan/spec.md`

## Global Constraints

- Who can read and write what does not change: same policies, roles, operations and conditions.
- The existing tests in `apps/db-tests/src/` pass unchanged. Do not edit them.
- Out of scope: the three `storage.objects` policies, and the functions `create_profile_from_draft`, `create_profile_from_setup`, `email_preview_role` and `resume_folder_is_own`.
- Never edit a policy with raw `ALTER POLICY`: its name must keep matching Prisma's content hash.
- Local database only. Put `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres` before every `db:*` and test command: the default `DATABASE_URL` is the shared dev database.
- Work in `.ledger/worktrees/rls-initplan`, on `slice/rls-initplan`.

## Checked while planning (2026-12-25)

The migration was planned once, its SQL run on the local database and rolled back, and the generated files removed.

- The plan holds 88 operations: 44 `createRlsPolicy`, then 44 `dropRlsPolicy`. Nothing else.
- With them applied, `public` has 55 policies, 44 of them using `auth.uid()`, and the guard's match flags 0. Before, it flags 44. The SQL took about 0.1 s.
- **One transaction, confirmed.** `PostgresMigrationRunner.execute` in `@prisma/orm-target-postgres/dist/target__control.mjs` sends one `BEGIN`, runs every operation, checks the schema and writes the marker, then sends `COMMIT`. Any failure sends `ROLLBACK`. So no user sees a table without its policies, and a failed run can simply be repeated.
- No code outside the contract and the migrations names a policy by its hash.

## Review Focus

1. **A policy with one call wrapped and one plain inside `EXISTS`.** The advisor passes it; the guard must fail it. Pinned by the second test in Task 1.
2. **`refs/db.json` not advanced.** The migration then never applies and `db:migrate` still reports success. Pinned by the first guard test, which stays red.
3. **An invariant lost from `refs/db.json`.** A fresh database would then miss functions. Pinned by Task 1 step 6 (the diff is one line) and by CI, which migrates from empty.
4. **A signed-out caller, whose `auth.uid()` is null.** They still get no rows. Pinned by the existing isolation tests, run in Task 1 step 7.
5. **`main` gains another migration before the land.** Both would start from the same hash, so the history forks. No test covers it; Task 2 step 1 checks for it.

---

### Task 1: Guard test, contract and migration

One task, because the guard fails in CI without the migration.

**Files:**

- Create: `apps/db-tests/src/rls-auth-calls.db.spec.ts`
- Modify: `libs/database/src/contract/contract.prisma` (53 lines), `libs/database/src/migrations/app/refs/db.json` (`hash` only)
- Generated: `libs/database/src/contract/contract.json`, `contract.d.ts`, `libs/database/src/migrations/app/<timestamp>_rls_initplan/`, `libs/database/src/migrations/snapshots/<new hash>/`

**Interfaces:**

- Consumes: `withCatalog(fn: (client: pg.Client) => Promise<T>): Promise<T>` from `./support/pg.js`.
- Produces: nothing that Task 2 imports.

- [ ] **Step 1: Write the guard test**

`plainAuthCalls(client: pg.Client): Promise<string[]>`, local to the file, returns `table.policy` for each offending policy in schema `public`, sorted. It removes every directly wrapped call, then looks for any call left, so it judges each call and not the expression as a whole:

```sql
SELECT tablename || '.' || policyname AS name
  FROM pg_policies
 WHERE schemaname = 'public'
   AND regexp_replace(concat_ws(' ', qual, with_check),
         '\( SELECT auth\.\w+\(\) AS \w+\)', '', 'g') ~ 'auth\.\w+\('
 ORDER BY 1
```

Write the SQL with `String.raw`, so the backslashes survive. A comment above it says why the advisor is not enough: it passes an expression once any one call in it is wrapped.

Two tests:

```ts
it('calls auth functions once per query in every policy in public', async () => {
  const names = await withCatalog(plainAuthCalls);
  expect(names, `Write (select auth.uid()), not auth.uid(), in: ${names.join(', ')}`).toEqual([]);
});

it('catches a plain call left inside EXISTS, and passes a fully wrapped policy', async () => {
  const names = await withCatalog(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(`
        CREATE TABLE public.rls_guard_probe ("userId" uuid);
        CREATE POLICY half_wrapped ON public.rls_guard_probe FOR SELECT TO authenticated
          USING ("userId" = (select auth.uid()) AND EXISTS (
            SELECT 1 FROM public.rls_guard_probe p WHERE p."userId" = auth.uid()));
        CREATE POLICY half_wrapped_insert ON public.rls_guard_probe FOR INSERT TO authenticated
          WITH CHECK ("userId" = auth.uid());
        CREATE POLICY wrapped ON public.rls_guard_probe FOR DELETE TO authenticated
          USING ("userId" = (select auth.uid()) AND EXISTS (
            SELECT 1 FROM public.rls_guard_probe p WHERE p."userId" = (select auth.uid())));`);
      return await plainAuthCalls(client);
    } finally {
      await client.query('ROLLBACK');
    }
  });
  expect(names.filter((n) => n.startsWith('rls_guard_probe.'))).toEqual(['rls_guard_probe.half_wrapped', 'rls_guard_probe.half_wrapped_insert']);
});
```

The probe is its own table, created and rolled back, so it locks no table that the other test files use in parallel.

- [ ] **Step 2: Run it and see it fail for the right reason**

```bash
cd apps/db-tests && XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm exec vitest run src/rls-auth-calls.db.spec.ts
```

Expected: the first test FAILS and names 44 policies; the second PASSES.

- [ ] **Step 3: Rewrite the contract's policies**

```bash
sed -i '/sql`/s/auth\.uid()/(select auth.uid())/g' libs/database/src/contract/contract.prisma
grep -c '(select auth.uid())' libs/database/src/contract/contract.prisma
git diff --stat -- libs/database/src/contract/contract.prisma
```

Expected: `53`, and 53 insertions with 53 deletions. Run the `sed` once only: a second run would wrap the calls twice.

- [ ] **Step 4: Plan the migration**

With the prefix from Global Constraints: `pnpm --filter @xjobs/database db:migration:plan --name rls_initplan`

Expected: 44 `CREATE POLICY` lines, then 44 `DROP POLICY` lines, and nothing else. It also regenerates `contract.json` and `contract.d.ts`.

- [ ] **Step 5: Check the new migration**

```bash
M=$(ls -d libs/database/src/migrations/app/*_rls_initplan)
grep -c 'this.createRlsPolicy(' $M/migration.ts; grep -c 'this.dropRlsPolicy(' $M/migration.ts
cat $M/migration.json
```

Expected: `44`, `44`, a `from` equal to the current `hash` in `refs/db.json`, and an empty `providedInvariants`. Above the class in `migration.ts`, add a short comment: each policy is replaced by the same policy with `(select auth.uid())`, creates come before drops, and the whole migration runs in one transaction.

- [ ] **Step 6: Advance the ref**

In `libs/database/src/migrations/app/refs/db.json`, set `hash` to the `to` of the new `migration.json`. Leave `invariants` as it is.

Run: `git diff --stat -- libs/database/src/migrations/app/refs/db.json`
Expected: 1 insertion, 1 deletion.

- [ ] **Step 7: Migrate the local database and run every database test**

```bash
export XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
pnpm --filter @xjobs/database db:migrate
pnpm exec nx run @xjobs/db-tests:db-test --skip-nx-cache --output-style=static
```

Expected: the migrate step applies the migration (not "Already up to date"), and every test passes: both guard tests, and the existing isolation and policy tests unchanged.

The local stack is shared with the other worktrees: from here its marker is ahead of `main` until this slice lands. If the migrate step finds no route, another session has moved the marker. Do not reset the database; ask the owner.

- [ ] **Step 8: Check that the generated types did not change**

With the same two variables: `pnpm db:types && git diff --exit-code libs/database/src/supabase/database.types.ts`
Expected: exit 0. Policies are not in the types, and CI runs this same check.

- [ ] **Step 9: Commit**

```bash
git add apps/db-tests/src/rls-auth-calls.db.spec.ts libs/database/src/contract libs/database/src/migrations
git status --short
git commit -m "perf(database): RLS policies read auth.uid() once per query"
```

Expected from `git status`: only the files listed under **Files**, and no `refs/step-*.json`.

---

### Task 2: Point the old brief here, and enter review

**Files:**

- Modify: `docs/roadmap/data-optimization/03-web-read-path.md` (the RLS paragraph, line 19, and the open question on line 34)

**Interfaces:** none.

- [ ] **Step 1: Check that `main` has no new migration**

```bash
git fetch origin main
git diff --stat HEAD...origin/main -- libs/database/src/migrations libs/database/src/contract
```

Expected: no output. If there is any, merge `origin/main`, take its contract and its `refs/db.json`, delete this slice's migration folder and snapshot, and repeat Task 1 from step 3.

- [ ] **Step 2: Update the old brief**

At the end of the RLS paragraph, add: `Taken over by the slice [rls-initplan](../../wag/data-optimization/rls-initplan.md).` Delete the open question "Should the RLS rewrite ship as its own small migration first?": it did.

- [ ] **Step 3: Commit, then advance**

```bash
git add docs/roadmap/data-optimization/03-web-read-path.md
git commit -m "docs(roadmap): the RLS rewrite moved to its own slice"
pnpm wag check && pnpm wag advance rls-initplan
```

Expected: the project's `verify` command (lint, test, build and typecheck of what changed) passes and the slice enters `review`. Stop there: approval and landing are the owner's.

---

## After the land

Not part of the build. Landing starts the **Dev database** workflow, which migrates dev. If it fails on a deadlock or a timeout, everything was rolled back: rerun it. Then check dev through the read-only `supabase-dev` MCP server:

1. `get_advisors` with type `performance`: zero `auth_rls_initplan` findings.
2. The guard's query from Task 1 step 1: no rows.
3. This query returns 44:

```sql
SELECT count(*) FROM pg_policies
 WHERE schemaname = 'public' AND concat_ws(' ', qual, with_check) LIKE '%auth.uid()%';
```
