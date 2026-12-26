# 10xjobs

## What this is

10xjobs is an open-source job-search automation workspace for software engineers. It finds jobs, applies to them with care, and tracks the whole pipeline. The aim is the right jobs, applied to well, not generic applications sprayed everywhere.

Anti-goals (failure even if it technically works):

- Applying to the wrong jobs.
- Missing the right jobs: weak collection or over-eager rejection.
- Spamming recruiters or hiring-post authors with generic, low-quality applications or emails.

Precision over volume: prefer a tailored application over a fast one.

## Stack and layout

- Nx 24 monorepo. NestJS engine in `apps/xjobs`, e2e tests in `apps/xjobs-e2e`.
- TypeScript strict with nodenext. Tests use Vitest.
- The Next.js web app and Supabase Postgres arrive in Phase 1.
- LLMs are called from the engine through `claude -p` (Claude Code headless, version pinned in the repo), on the owner's Claude subscription for now. Claude does not orchestrate the engine.
- LinkedIn data comes only through Apify. Ashby and Greenhouse are read from their public APIs.

## Commands

- `npx nx serve xjobs`: run the engine.
- `npx nx worker-all xjobs`: run every worker in one process: infrastructure, ingest, processor (when `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` is set), match, webhook, email, and each enabled channel's scheduled collection (registers schedules, and reads `match_requests`, only with `XJOBS_RUN_SCHEDULES=1`, set on the hosted engine).
- `npx nx worker-processor xjobs`: run the processor worker alone (needs `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`).
- `npx nx worker-match xjobs`: run the match worker alone (reads `match_requests` and checks the stored decisions only with `XJOBS_RUN_SCHEDULES=1`, set on the hosted engine; without it, matches only what comes through Redis; `MATCH_SWEEP_FALLBACK=1` brings back the 60 s sweep in place of the table).
- `npx nx worker-webhook xjobs`: run the webhook worker alone (sends the users' match webhooks; registers its sweep only with `XJOBS_RUN_SCHEDULES=1`, set on the hosted engine).
- `npx nx worker-email xjobs`: run the email worker alone (sends the users' application emails from their Gmail, only while `EMAIL_SENDING_KEY` matches; registers its sweep only with `XJOBS_RUN_SCHEDULES=1`, set on the hosted engine).
- `npx nx worker-<channel> xjobs` (`linkedin-job-board`, `linkedin-job-board-cheap`, `linkedin-job-board-bebity`, `linkedin-posts`, `greenhouse`, `ashby`, `indeed`): run one channel's scheduled collection worker (registers schedules only with `XJOBS_RUN_SCHEDULES=1`, set on the hosted engine; `linkedin-job-board` runs at 10:00, 14:00 and 18:00 Morocco time on weekdays over the past 24 hours (LinkedIn's new search has no shorter window), under `COLLECTION_DAILY_BUDGET_USD` (default $9); `linkedin-job-board-cheap` and `linkedin-job-board-bebity` are trials that also need their channel in `COLLECTION_TRIAL_CHANNELS` and are broken on LinkedIn's new search; `linkedin-posts` runs hourly, every day, and needs a published profile with post search on; `indeed` runs at 10:00, 14:00 and 18:00 Morocco time on weekdays under its own `COLLECTION_DAILY_BUDGET_USD_INDEED`, default $1, needs a published profile with the Indeed switch on).
- `npx nx affected -t lint test build typecheck`: what CI runs for a change (CI's `changes` job decides which jobs run; `.github/ci/runs-nothing.json` lists the files that run nothing; a manual CI dispatch runs everything).
- `npx nx test xjobs`: unit tests for the engine.
- `npx nx e2e xjobs-e2e`: e2e tests.
- `pnpm db:migrate`: apply migrations (local only unless `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm db:seed`: seed the database (same guard).
- `pnpm users link <email>`: print a sign-in link without sending email.
- `pnpm --filter @xjobs/xjobs db:regenerate`: move published profiles to the current query recipe; run once after a recipe version bump.
- `pnpm --filter @xjobs/xjobs db:renormalize`: rebuild normalized jobs from raw storage; run once after a `NORMALIZER_VERSION` bump, then `db:recheck-skips`.
- `pnpm --filter @xjobs/xjobs db:reprocess -- <flags>`: send in-scope jobs back to the processor (`--null-status`, `--failed`, `--matched` (jobs with a qualified or review decision on their current extraction), `--all-in-scope`, `--job <id>`); run after a prompt, schema or model change.
- `pnpm --filter @xjobs/xjobs db:recheck-skips -- [--dry-run]`: send listings the prefilter skipped in the last 24 hours (by first seen; not closed or expired) back to `pending`, so the processor checks them again; run once after a `PREFILTER_VERSION` bump or after `db:renormalize` (a profile change does it by itself; remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:archive-actor -- --actor <name> [--dry-run]`: archive every job seen only in that Apify actor's batches and delete their matches (one transaction; run `--dry-run` first; remote needs `XJOBS_ALLOW_REMOTE_DB=1`). Nothing un-archives a job except a new ingest observation.
- `pnpm --filter @xjobs/xjobs db:recover-run -- --run <segmentRunId> [--dry-run]`: fetch a failed LinkedIn job-board run's rows from Apify again (free; Apify keeps unnamed datasets about 7 days) and store them as that run's pending batch; the run stays failed and cursors do not move (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:publish-drafts -- [--dry-run]`: publish every draft that has a resume (one-off for profiles made before publish-on-finish; remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:role-links -- [--dry-run]`: recompute every LinkedIn post role job's `linkKeys` (the job keys its apply links resolve to) and `postedAt` from its post's current extraction; one-off for roles written before they stored link keys (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:rematch -- --all | --days <n> | --job <id>`: re-decide jobs after a rule change (`--days <n>`: matchable jobs first seen in the last n days, 1–7); writes a forced `match_requests` line per job and sends the Redis message; bump `MATCHER_VERSION` first, so the hosted worker also asks for every older decision when it starts (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:match-check -- [--recompute <n>]`: read-only check for match decisions that are out of date or wrong: out-of-date jobs, merged or archived jobs with matches left and profiles with searches behind that no `match_requests` line explains, failed lines, fresh lines waiting over 15 minutes, and with `--recompute` the differences found by deciding n random jobs again; exits 1 on anything but differences from exchange rates or new cities, or when no job could be compared (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:analyze`: read-only report on match and processor quality (check patterns, dropped facts, vocabulary gaps, processing errors, listings skipped before processing, Claude requests per call and their rejection texts).
- `pnpm --filter @xjobs/xjobs db:vocab -- <list> list|approve|reject|alias`: review terms the processor proposed (`cities` by id; `techTags approve <code> [--language | --implies <code>[,<code>]]` marks the approved tag as a programming language, or links it to the approved tags it implies; rule 2 counts only those that are languages).
- `pnpm --filter @xjobs/xjobs db:places -- --days <n>`: list recent LinkedIn and Indeed places that fell back to a country or to nothing (default 7 days), to find cities and aliases to add with `db:vocab`.
- `pnpm --filter @xjobs/xjobs db:spellings -- --days <n> [--check-totals [--dry-run]]`: read-only report from recent processed LinkedIn and Indeed jobs (default 7 days) of search spellings worth adding per technology, spellings that never earn their place, and engineering titles missing the role words searched. `--check-totals` makes paid 3-row Apify runs for each suggestion (capped at $0.10 per invocation, off by default; only the maintainer runs it, use `--dry-run` to see the spend).
- `pnpm --filter @xjobs/xjobs db:match-shares -- --days <n>`: share of decisions (job × profile) per outcome, per job kind (listings and post roles) (default 7 days by last write, current matcher version), and for `review` the share per rule and field (review must stay the exception), plus the share of new listings skipped before processing.
- `pnpm --filter @xjobs/xjobs db:retention -- [--sizes | --dry-run]`: data retention (jobs unseen 30 days go as a unit, history older than 30 days goes, batch files older than 30 days go). `--sizes`: read-only row counts and table sizes, biggest first, plus the batch files' count and size from `storage.objects`. `--dry-run`: read-only, what each step would delete now (low for `orphanRawItems`, `batches` and `segmentRuns`, which also take what `units` frees). Pending (never ingested) batches and their folders are never deleted. A bare run sweeps everything once, with no time limit and no bound on how far back it catches up batch files, whatever `RETENTION.enabled` says; it needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for storage. A remote database needs `XJOBS_ALLOW_REMOTE_DB=1`.
- `pnpm --filter @xjobs/xjobs db:actor-compare -- [--since <iso> | --days <n>]`: read-only report comparing every pair of the LinkedIn job-board actors (harvestapi, cheap_scraper, bebity; credited by batch actor) per Morocco day and in total, counting overlap only on the (search group, Morocco-hour tick) cells both actors ran: overlap and lead time, cells not run and why (skipped, not started, failed, capped), jobs seen by one, two or three actors, outcomes and decisions per pair group, cost per qualified job, field coverage, AI-search contradictions and rewrites, joined jobs reusing extractions (`--since` defaults to the later of the first trial batch and 30 days ago, since older sightings are deleted).
- `pnpm --filter @xjobs/xjobs db:place-coverage -- [--days <n>] [--actor <name>]`: read-only report (default 7 days, harvestapi) of each LinkedIn search place's runs, cost and jobs, and the jobs only that place finds with their best match outcome, by arrangement type and by seniority level. `--days` beyond 30 only sees what retention kept.
- `pnpm --filter @xjobs/xjobs db:role-folds -- [--days <n>]`: read-only report (default 14 days) of how many active listing jobs first seen in the window the role fold rule would merge (one role posted in several places): jobs now and after, the largest groups, and same-title roles it still keeps apart with the words that differ (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:split-check -- [--group <key>] [--dry-run]`: PAID, maintainer-only one-off check that halving a LinkedIn search group keeps at least 95% of the merged search's jobs (three harvestapi runs of at most 150 rows over 24 hours, at most $0.48 reserved). Run `--dry-run` first: it prints the group, the three keywords and the reserved spend without any Apify call.
- `pnpm --filter @xjobs/xjobs db:indeed-sample -- --profile <id> [--dry-run | --from <folder>]`: PAID, maintainer-only one-off Phase 5 slice 01 sample of four Indeed actors (27 runs, at most $1.50 reserved; the cap is per invocation; a rerun pays again), with harvestapi's dev baseline; raw items saved under `tmp/indeed-sample/`. Run `--dry-run` first; `--from` rebuilds the report from a saved folder without Apify; remote needs `XJOBS_ALLOW_REMOTE_DB=1`.
- `pnpm --filter @xjobs/xjobs db:post-sample -- --size <n> [--days <n>] --out <path>`: read-only export of a random sample of LinkedIn post items (`--days` keeps those last seen within n days) as `{ rawItemId, payload, label: null }[]` JSON, for labelling the post drop rules; refuses a remote database without `XJOBS_ALLOW_REMOTE_DB=1`.
- `pnpm --filter @xjobs/xjobs db:hourly-export -- [--from 2026-11-16] [--to 2026-12-05] [--out tmp/hourly-export]`: read-only export of the job board's hourly runs (the only data from one-hour windows; retention deletes it after 30 days) as four JSON files (runs, batches, sightings, jobs); `--to` is exclusive and `--out` is relative to the cwd (via pnpm it lands in `apps/xjobs/tmp/hourly-export`, git-ignored); run once before retention's first run (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs db:language-compare -- [--days <n>] [--out <dir>]`: read-only one-off: stored posting languages against the current detector on the same text, for facts older than `FACTS_VERSION` built in the last n days (default 14), grouped by change with 20 sample texts per group under `--out` (default `tmp/language-compare`); run before merging a detector change, while dev still has the old facts (remote needs `XJOBS_ALLOW_REMOTE_DB=1`).
- `pnpm --filter @xjobs/xjobs processor:eval -- [--posts [--case <n> ...]] [--generator <model>]`: run the processor against the golden set (`--posts`: the LinkedIn post set and its sending bars, about $5; a checked role kind that misses is re-read twice in the same run and passes only if both retries are right, a few cents more; `--case` runs only those posts, with no bars, no retries and no key).
- `pnpm wag check`: check the slices in `docs/wag/` (the `WAGStack` workflow runs it on every PR).
- `npm run test:hooks`: tests for the `.claude/hooks` scripts.
- `pnpm test:deploy`: tests for the deploy scripts in `deploy/engine` (run in CI).

## Conventions

- The app is hosted and multi-tenant, and the tenant is the Supabase Auth user (no workspaces). Every record a user owns carries `userId` and is isolated by RLS; engine-only tables have RLS on with no policies.
- The Prisma contract (`libs/database/src/contract/contract.prisma`) is the only schema source, RLS policies included. The local stack is the Supabase CLI; production is Supabase Cloud.
- Qualify decisions record a reason, so wrong rejections can be found and fixed.
- UI work in `apps/web` follows `apps/web/DESIGN.md`: build only from `components/ui` and theme tokens.
- `ADMIN_USERS` (comma-separated Supabase user ids, read by the engine API) gates the admin pages (`/admin/*` in the web app, `/api/admin/*` in the engine); empty means nobody.

## Workflow

New work is a slice in `docs/wag/`, run with [WAGStack](https://github.com/proup24/ledger): `pnpm wag next` names what is ready, and `pnpm wag claim <id>` opens its branch, its worktree in `.ledger/worktrees/` and its PR. Brainstorm, then spec, then plan, then build, then review; the spec and the plan live in `.ledger/work/<id>/` on the slice's branch. CI must be green.

Work outside a slice keeps the old way: spec (`docs/superpowers/specs/`), plan (`docs/superpowers/plans/`), then a branch and a PR to `main`.

This project does not use Linear or any ticket tracker. Do not offer or sync tickets here, regardless of personal instructions.

## Guardrails

- `.env*` files (except `.env.example`) and the repo-root `private/` folder are off-limits. `.claude/hooks/guard.mjs` enforces this for file tools and Bash.
- Claude may push a feature branch only as `git push -u origin <branch>` and may open its PR to `main` with `gh pr create`. Claude never pushes `main`, force-pushes or deletes remote branches; `guard.mjs` blocks every other push form.
- The human decides every merge. For a slice, Claude runs `pnpm wag land` only when the human says so for that slice; the human can run it too. The human merges every other PR. Claude never runs `gh pr merge`.
- `guard.mjs` reads the command Claude types: it blocks a typed push to `main`, but does not see the pushes `wag` makes itself.
- Personal data (resumes, the fact bank) goes only in `private/`, and credentials only in untracked `.env*` files. None of these ever goes in git.
- Personal overrides go in `.claude/settings.local.json`.
- Prettier runs automatically on files Claude edits or writes.

## Roadmap

- `docs/wag/`: slices, the work that starts now. Query it with `pnpm wag status`, `next` and `show <id>`.
- [docs/roadmap/README.md](docs/roadmap/README.md): the old roadmap. A piece of it becomes a slice when someone picks it up.
