# 03: Web read path

Found 2026-12-24 on `10xjobs-dev`. These are the calls users wait on.

## What was seen

**Slow list functions** (PostgREST RPCs from `apps/web/src/lib/lists/fetch.ts`; `pg_stat_statements` since 2026-11-05):

| Function             | Calls | Mean  | Max   | Pages read from outside shared buffers |
| -------------------- | ----- | ----- | ----- | -------------------------------------- |
| `match_list_counts`  | 1,407 | 2.5 s | 8.0 s | 7.4M (about 5,300 a call, ~40 MB)      |
| `match_list_page`    | 979   | 1.7 s | 7.8 s | 2.8M                                   |
| `match_list_sources` | 797   | 1.5 s | 7.8 s | 1.6M                                   |
| `post_list_extras`   | 450   | 0.9 s | 3.8 s | small                                  |
| `match_details`      | 863   | 0.4 s | 4.6 s | 0.5M                                   |

Part of this is the drained Disk IO budget slowing everything. But the counts are recomputed on every page load and read thousands of pages each time.

**RLS policies re-evaluate `auth.uid()` on every row.** Supabase's `auth_rls_initplan` advisor flags 44 policies. The contract has 53 uses of `auth.uid()`. This matters most on the tables the web reads in bulk: `job_matches`, `job_decisions`, `job_views`, `email_sends` and `match_reviews`. The fix is mechanical: write `(select auth.uid())` instead of `auth.uid()` in the Prisma contract's policies (`libs/database/src/contract/contract.prisma`).

**`job_decisions` has 3.9M sequential scans** (149M rows read). The table is tiny (1,330 rows), so each scan is cheap, but the count points to a per-row lookup with no usable index, likely inside one of the list or email functions.

## Investigate

- Plans for each list function under a real session. The read-only MCP can't `set role authenticated`, so use a local database with copied data or the engine's connection. Which joins and filters cost the pages? Is it `job_matches`' large rows again (slice 28 found them heavy)?
- Which statement does the `job_decisions` scans? Check `pg_stat_statements` and the function bodies.
- Are the list functions `SECURITY INVOKER`, so that RLS and the `auth.uid()` cost apply inside them, or `SECURITY DEFINER`?
- How often the web calls each function per page view, and whether counts and page could share one query or a cache.

## Open questions

- Should the counts come from a small summary that the matcher keeps up to date, instead of a count on each load? Slice 28's `match_requests` worker is a natural place to update it.
- Do the list functions need an index shaped to their sort and filter (profile, outcome, window, source), beyond `job_matches_profileId_outcome_decidedAt_idx`?
- Should the RLS rewrite ship as its own small migration first? It is mechanical and helps every table.

## Done when

- `match_list_counts`, `match_list_page` and `match_list_sources` each average under an agreed target (for example 300 ms) on dev across a weekday, measured as in the folder README.
- The `auth_rls_initplan` advisor reports zero findings.
- The `job_decisions` sequential scans are explained, and fixed if they come from a per-row lookup.
- RLS tests still prove that one user can't read another's rows.
