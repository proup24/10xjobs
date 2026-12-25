# RLS policies read auth.uid() once per query

Approved by the owner on 2026-12-25. Slice: `docs/wag/data-optimization/rls-initplan.md`.

## Intent

RLS policies call `auth.uid()` for every row they check. Written as `(select auth.uid())`,
Postgres runs it once per query. The `auth_rls_initplan` advisor flags the plain form on dev.
Who can read and write what must not change.

## What was found (dev, 2026-12-25)

- **The contract** (`libs/database/src/contract/contract.prisma`) has 53 lines with
  `auth.uid()`, in 44 policies. Dev has the same 44.
- **The slow list functions do not gain.** `match_list_page`, `match_list_counts`,
  `match_list_sources`, `post_list_extras`, `match_details` and `job_decision_page` are
  `SECURITY DEFINER`, owned by a role that bypasses RLS, and those that read `auth.uid()`
  themselves already wrap it. Only direct table reads and writes gain (decisions, email sends,
  match checks), so expect a small gain.
- **Policies outside the contract:** three on `storage.objects`. They call
  `resume_folder_is_own(name)` or `resume_key_is_own(name)`, which depend on the file, so they
  must run per file.
- **SQL functions with the plain call:** `create_profile_from_draft`,
  `create_profile_from_setup`, `email_preview_role` and `resume_folder_is_own`. The others wrap
  it or read it once into a variable or CTE.
- **The advisor has a blind spot.** It passes an expression once any one call in it is wrapped,
  so a policy with a plain call left inside its `EXISTS` still looks clean.

## Goals

- Every `auth.uid()` in the contract's policies is `(select auth.uid())`, inside `EXISTS` too.
- One migration brings a database to that state.
- CI fails if a plain call comes back.
- The advisor reports zero `auth_rls_initplan` findings on dev after the land.

## Non-goals

- The speed of the list functions (`docs/roadmap/data-optimization/03-web-read-path.md`).
- The storage policies and the four functions above: few rows, or rarely run.
- Changing what any policy allows, its roles or its operation.

## Approaches

| Approach                                                                            | Trade-off                                                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Picked: all 44 policies in the contract, one planned migration, a database test** | More statements, but one style, and the advisor reaches zero                    |
| Only the five tables the web reads in bulk                                          | Smaller, but the advisor never reaches zero and two styles remain               |
| Raw `ALTER POLICY` in place                                                         | No create and drop, but the names would no longer match Prisma's content hashes |

For the guard, review alone was rejected: the advisor's blind spot makes a miss likely.

## Design

1. **Contract.** Replace each `auth.uid()` in a policy with `(select auth.uid())`. Nothing else in
   the policies changes. Regenerate the emitted contract files.
2. **Migration.** Plan it with `db:migration:plan`. Prisma puts a hash of the policy in its name,
   so it creates 44 policies and drops 44. Creates come before drops. It carries no other change.
   Advance `refs/db.json` to the new contract hash and keep its invariants, or the migration
   silently never applies.
3. **Guard.** A new test in `apps/db-tests/src/`, in the style of `rls-enabled.db.spec.ts`, reads
   `pg_policies` for schema `public` and fails, naming the policies, on any `auth.*()` call in
   `qual` or `with_check` that is not directly inside its own `select`. Postgres prints the
   wrapped form as `( SELECT auth.uid() AS uid)`. The test must judge every call, not the
   expression as a whole, and must be shown to catch a half-wrapped `EXISTS` policy.
4. **Access.** The existing isolation and per-table policy tests pass unchanged.

## Risk

The migration takes short exclusive locks on every table with an owner policy while the engine
is running. If it deadlocks or times out, rerun the Dev database workflow. The plan must confirm
from Prisma's runner that the migration runs in one transaction, so a failure rolls back whole.

## Done when

- CI is green, with the guard test and the unchanged isolation tests.
- After the land, once dev is migrated: the advisor reports zero `auth_rls_initplan` findings,
  the guard's query finds nothing on dev, and dev still has 44 policies that use `auth.uid()`.

## Left to the builder

The guard test's file name and matching method, and the migration's name.
