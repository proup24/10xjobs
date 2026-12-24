# Data optimization

Date: 2026-12-24
Status: five slices briefed; none started

## Intent

Keep the database small, cheap to read and cheap to write as users and channels grow. It runs alongside the phases, like [platform](../platform/README.md).

On 2026-12-24 Supabase warned that `10xjobs-dev` is depleting its Disk IO budget. The main cause, the 60 s match sweep, is handled by Phase 3 [slice 28](../phase-3-find-quality/28-match-sweep-disk-io.md): a `match_requests` to-do table replaces the sweep (branch `feat/match-requests`, design in `docs/superpowers/specs/2026-12-24-match-requests-design.md`). While tracing it, eight smaller problems turned up in the same data. They are grouped here into five slices.

## Context on 2026-12-24

- **Compute:** Micro (1 GB RAM, 256 MB shared buffers, 60 connections). Disk baseline 11 MB/s and 500 IOPS, bursts up to 261 MB/s for a limited time each day. See Supabase's [compute sizes](https://supabase.com/docs/guides/platform/compute-add-ons) and [Disk IO guide](https://supabase.com/docs/guides/troubleshooting/exhaust-disk-io).
- **Size:** the database is 3.1 GB, so most of it can't stay in memory.
- **Reads:** since stats reset on 2026-11-05, `pg_stat_statements` counts 512M pages read from outside shared buffers. The sweep's `listStaleJobs` is about 80% of them.

## How this folder works

Same as the phases. Each slice is a short brief: what was seen, what to investigate, the open questions and what done looks like. Its first step is a fresh look at the data, because the numbers below are a snapshot and slice 28 will change them. Then it gets its own brainstorm and spec in `docs/superpowers/specs/`, a plan and PRs. Each slice ships on its own; none needs another one first, except where its brief says so.

## Measuring

Every slice uses the same method, so their results can be compared.

- **Before:** save `pg_stat_statements` counters for the statements in scope (calls, total and mean time, `shared_blks_read`, `shared_blks_written`, rows), with the time.
- **After:** compare over a full weekday on `10xjobs-dev` once the change is deployed. Collection runs on weekdays, so a weekend says little.
- **Plans:** `EXPLAIN (ANALYZE, BUFFERS)` for the queries in scope.
- **Read-only tool limit:** the `supabase-dev` MCP is read-only and can't act as a signed-in user (`set role authenticated` is refused). Functions that depend on `auth.uid()` need a local database with copied data, or the engine's own connection.
- **Dashboard check:** the Disk IO Balance chart (Observability → Database) is only on the dashboard, so the owner reads it.

## Slices

| #   | Slice                                                               | Covers                                                                                                        | Status                                           |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 01  | [Ingest writes only what changed](01-ingest-writes-only-changes.md) | The full job-row rewrite on every sighting, the `companies` save, unconditional upserts left after slice 28   | Waits for slice 28 PR 1's before-and-after stats |
| 02  | [Retention on](02-retention-on.md)                                  | Retention is built but off; 700 MB of orphaned normalized versions                                            | Ready                                            |
| 03  | [Web read path](03-web-read-path.md)                                | Slow list functions, RLS policies that re-evaluate `auth.uid()` per row, the `job_decisions` sequential scans | Ready                                            |
| 04  | [Email sweep](04-email-sweep.md)                                    | `email_sweep_enqueue` scanning every minute to find nothing                                                   | After slice 28 PR 2, to reuse its pattern        |
| 05  | [Indexes and connections](05-indexes-and-connections.md)            | 20 never-used indexes; Auth's fixed 10 connections                                                            | Ready                                            |

## Order

Suggested, not binding:

1. **02 Retention on.** The work is built, and the payoff (size, backups, cost) is clear.
2. **05 Indexes and connections.** Small and independent.
3. **03 Web read path.** Users wait on these calls.
4. **04 Email sweep**, once slice 28's pattern is proven.
5. **01 Ingest writes**, sized from slice 28's saved ingest stats. It may turn out not to be worth it.

## Out of scope

- **Compute upgrade:** Micro to Small (about $15 a month instead of $10). Revisit only if the budget still drains after slice 28 and these slices.
- **Production:** deferred, see the roadmap README.
