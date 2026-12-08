# Platform

Date: 2026-11-24
Status: slices 01, 02 and 03 built, 04 built (PRs open), 05 built (PR open), 06 built (PR open)

## Intent

Platform work that no product phase owns but every phase depends on: the database toolchain, CI and deploys. These slices keep the build, the migrations and the hosted engine working as the app grows.

## How this folder works

Same as the phases: each slice is a short brief covering the goal, what exists, what's in and out of scope, and the open questions. When a slice's turn comes, it gets its own brainstorm and spec in `docs/superpowers/specs/`, then a plan and PRs.

## Slices

| #   | Slice                                                                      | Status                                                                                                                |
| --- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 01  | [Migration squash](01-migration-squash.md)                                 | Built as a stepped migrate, not a squash ([spec](../../superpowers/specs/2026-11-24-stepped-migrate-design.md), #131) |
| 02  | [Deploy keeps a stopped worker stopped](02-deploy-keeps-stopped-worker.md) | Built (PR #143)                                                                                                       |
| 03  | [CI runs only what a change affects](03-ci-runs-only-what-changed.md)      | Built (PR #146), merged 2026-11-26                                                                                    |
| 04  | [Channel switches](04-channel-switches.md)                                 | Built (PRs #178 and the board switch, open), rollout checks pending                                                   |
| 05  | [Dollar budgets only](05-dollar-budgets-only.md)                           | Built (PR open), 2026-12-04                                                                                           |
| 06  | [Data retention](06-data-retention.md)                                     | Built (PR open), 2026-12-08 ([plan](../../superpowers/plans/2026-12-08-data-retention.md))                            |
