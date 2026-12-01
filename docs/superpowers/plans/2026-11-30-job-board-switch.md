# LinkedIn Job Board Switch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every profile a LinkedIn job board switch, and make every channel switch mean the same thing: it decides what the profile searches for and which matches its views show, never what the matcher decides; revealed matches never email or fire a webhook.

**Architecture:** Two PRs. PR 1 (Tasks 1–5) adds the switch columns and on-times, two SQL helpers (`profile_sees_job`, `profile_job_may_act`) that the views, the email path and the webhook path all read, and lets the matcher decide post roles for every profile; it changes nothing anyone sees except posts staying hidden for posts-off profiles. PR 2 (Tasks 6–8) turns the board's always-on recipes into a third registry switch and shows it in preferences. PR 1 must be applied on dev before PR 2 merges.

**Tech Stack:** Prisma contract + `@prisma/orm-postgres` migrations (plpgsql/sql functions), NestJS engine (Vitest, Postgres specs), Next.js web app (Vitest), `apps/db-tests` (Vitest against the local Supabase stack).

**Spec:** `docs/superpowers/specs/2026-11-30-job-board-switch-design.md`

## Global Constraints

- New `profiles` columns, engine-written only (no user column grant): `boardSearch boolean NOT NULL DEFAULT true`, `boardSearchOnAt`, `postSearchOnAt`, `indeedSearchOnAt` (`timestamptz(3)`, nullable).
- Backfill: `boardSearchOnAt = "createdAt"` for every profile; `postSearchOnAt` / `indeedSearchOnAt` = `"createdAt"` where that switch is on.
- All four columns join both exclusion arrays of `bump_profile_match_version` (latest definition: `20261126T2000_prefilter_skip`).
- The board switch covers `LINKEDIN_JOB_BOARD`, `LINKEDIN_JOB_BOARD_CHEAP`, `LINKEDIN_JOB_BOARD_BEBITY` together.
- A job's channel's first sighting is `min(raw_items."firstSeenAt")` over that channel's raw items linked by `normalized_job_sources`; a post role's is its own `firstSeenAt` (copied from its post), channel `LINKEDIN_POSTS`.
- Every migration: advance `"hash"` in `libs/database/src/migrations/app/refs/db.json` to the new `to`, keep every invariant and add the new one; regenerate `libs/database/src/supabase/database.types.ts` with `XJOBS_SKIP_ENV_FILES=1 DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm db:types` (CI diffs it). Check a new function with `pg_get_functiondef` after `pnpm db:reset`. If `prisma db migrate` hits its heap limit, split the migration.
- Copy: switch label "Search the LinkedIn job board".
- Hand sends (`source = 'hand'`) and their `post.applied` webhook are never gated.
- Web UI follows `apps/web/DESIGN.md`: only `components/ui` and theme tokens.
- No `MATCHER_VERSION` bump: the sweep's missing-row backfill gives post roles their rows for posts-off profiles (no rule changed).

## Review Focus

- A job found by both the board and Indeed, with the board off and Indeed on: still shown, and may act if Indeed's first sighting is after `indeedSearchOnAt` — Task 1 test `sees a job when any of its channels is on`.
- A draft that turned a switch on days before publishing: its on-time is the publish moment, not the earlier flip — Task 1 test `publish stamps the on-time of each switch already on`.
- A switch turned off and quickly on again while an auto email is pending: the email is skipped `not_qualified` (the job predates the new on-time) — Task 2 test `a pending email is skipped when the switch was turned off and on again`.
- A published profile with every switch off: the search sync and `db:regenerate` attach nothing and do not throw — Task 6 test `recipesFor with every switch off is empty`.
- An applied LinkedIn job after the board is turned off: still in Applications — Task 2 test `match_details with p_seen_only false returns unseen rows` and Task 5 test.

---

## PR 1 — one meaning for every switch (branch `feat/channel-switch-gates`)

### Task 1: Columns, on-times and the two helpers

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (model `Profile`, next to `indeedSearch`)
- Create: `libs/database/src/migrations/app/<ts>_channel_switches/` (via `pnpm --filter @xjobs/database db:migration:plan`, then edit `migration.ts`)
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Test: `apps/db-tests/src/channel-switches.db.spec.ts` (create)

**Interfaces:**

- Produces (SQL, `SECURITY DEFINER`, `SET search_path TO ''`, `STABLE`, EXECUTE revoked from `PUBLIC, anon, authenticated`):
  - `public.job_switch_first_seen(p_job uuid, p_switch text) RETURNS timestamptz` — `p_switch` in `'board' | 'indeed' | 'posts'`; null when that switch's channels never saw the job.
  - `public.profile_sees_job(p_profile uuid, p_job uuid) RETURNS boolean` — never null.
  - `public.profile_job_may_act(p_profile uuid, p_job uuid) RETURNS boolean` — never null.
- Produces: trigger `profiles_switch_on_at` (BEFORE INSERT OR UPDATE on `profiles`).

- [ ] **Step 1: Write the failing db tests** in `channel-switches.db.spec.ts`, following the fixtures of `match-details.db.spec.ts` (a user, published profiles, normalized jobs with sources on raw items of given channels):
  - `defaults: boardSearch true, boardSearchOnAt set, other on-times null` — insert a draft profile, publish it; expect `boardSearch = true`, `boardSearchOnAt` = the publish time, `postSearchOnAt` and `indeedSearchOnAt` null.
  - `turning a switch on stamps its on-time; off keeps it` — on a published profile, set `indeedSearch = true`: `indeedSearchOnAt` ≈ `now()`; set it false: `indeedSearchOnAt` unchanged.
  - `publish stamps the on-time of each switch already on` — draft with `postSearch = true` set a day earlier (update `postSearchOnAt` to `now() - interval '1 day'` by SQL), then publish: `postSearchOnAt` is the publish time.
  - `a switch flip does not bump matchVersion` — flipping `boardSearch` leaves `matchVersion` and `users.searchesResumedAt` unchanged.
  - `sees a job when any of its channels is on` — job with an `INDEED` and a `LINKEDIN_JOB_BOARD` source: board off + Indeed on → true; both off → false; board on only → true; a `LINKEDIN_JOB_BOARD_BEBITY`-only job with board on → true.
  - `a post role is seen only with post search on`.
  - `may act only for a channel first seen at or after its on-time` — job whose Indeed raw item `firstSeenAt` is before `indeedSearchOnAt`: false; after: true; board raw item after `boardSearchOnAt` with board on: true even when its Indeed sighting is older.
  - `a channel that is off never acts` — on-time set, switch off: false.

- [ ] **Step 2: Run and confirm they fail**

Run: `pnpm db:reset && pnpm db:test -- src/channel-switches.db.spec.ts`
Expected: FAIL (columns and functions do not exist)

- [ ] **Step 3: Add the columns to the contract and plan the migration**

Contract comments in the style of `indeedSearch` ("only the engine writes it (no column grant)"; the on-time: "set by the profiles_switch_on_at trigger when the switch turns on, and at publish for each switch on; never cleared"). Run `pnpm --filter @xjobs/database db:migration:plan`, then add to the generated `migration.ts`, after the `addColumn` operations, one `rawSql` op (`invariantId: 'channel-switches'`) executing, in order:

1. The backfill (Global Constraints).
2. `bump_profile_match_version` copied from `20261126T2000_prefilter_skip` with `boardSearch`, `boardSearchOnAt`, `postSearchOnAt`, `indeedSearchOnAt` added to both arrays.
3. `profiles_switch_on_at()` trigger function and `CREATE TRIGGER profiles_switch_on_at BEFORE INSERT OR UPDATE ON public.profiles`: for each pair (`boardSearch`/`boardSearchOnAt`, `postSearch`/`postSearchOnAt`, `indeedSearch`/`indeedSearchOnAt`), when `NEW.<flag>` and (`TG_OP = 'INSERT'` or `NOT OLD.<flag>` or `OLD.state = 'draft' AND NEW.state = 'published'`), set `NEW.<onAt> := now()`.
4. The three helpers:

```sql
-- job_switch_first_seen
SELECT CASE
  WHEN p_switch = 'posts' THEN (SELECT j."firstSeenAt" FROM public.normalized_jobs j
                                 WHERE j.id = p_job AND j.kind = 'post_role')
  ELSE (SELECT min(r."firstSeenAt")
          FROM public.normalized_job_sources s JOIN public.raw_items r ON r.id = s."rawItemId"
         WHERE s."jobId" = p_job
           AND r.channel::text = ANY (CASE p_switch
             WHEN 'board' THEN ARRAY['LINKEDIN_JOB_BOARD','LINKEDIN_JOB_BOARD_CHEAP','LINKEDIN_JOB_BOARD_BEBITY']
             WHEN 'indeed' THEN ARRAY['INDEED'] END))
END;

-- profile_sees_job
SELECT COALESCE(
  (p."boardSearch"  AND public.job_switch_first_seen(p_job, 'board')  IS NOT NULL)
  OR (p."indeedSearch" AND public.job_switch_first_seen(p_job, 'indeed') IS NOT NULL)
  OR (p."postSearch"   AND public.job_switch_first_seen(p_job, 'posts')  IS NOT NULL), false)
FROM public.profiles p WHERE p.id = p_profile;

-- profile_job_may_act: the same three terms, each
--   p."<flag>" AND p."<flag>OnAt" <= public.job_switch_first_seen(p_job, '<switch>')
-- combined with OR inside COALESCE(..., false).
```

Wrap each `SELECT … FROM profiles` so a missing profile returns false (e.g. `SELECT COALESCE((…), false)`).

- [ ] **Step 4: Advance the ref, migrate, regenerate types**

Set `refs/db.json` `"hash"` to the new `to`, add `channel-switches` to `invariants`. Run `pnpm db:reset`, then `pnpm db:types`.

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `pnpm db:test -- src/channel-switches.db.spec.ts`
Expected: PASS. Also `npx nx run-many -t typecheck` passes (web fixtures typed as a full profile row gain the four fields).

- [ ] **Step 6: Commit**

```bash
git add libs/database apps/db-tests/src/channel-switches.db.spec.ts apps/web apps/xjobs
git commit -m "feat(db): board switch column, switch on-times, sees and may-act helpers"
```

### Task 2: Email, webhook and view gates

**Files:**

- Create: `libs/database/src/migrations/app/<ts>_channel_switch_gates/` (rawSql only, `invariantId: 'channel-switch-gates'`)
- Modify: `refs/db.json`, `database.types.ts`
- Test: `apps/db-tests/src/email-queue.db.spec.ts`, `post-email-block.db.spec.ts`, `match-details.db.spec.ts`, and `webhooks.db.spec.ts` (covers `webhook_enqueue_match`)

**Interfaces:**

- Consumes: Task 1's `profile_sees_job`, `profile_job_may_act`.
- Produces: `public.match_details(p_profile_id uuid, p_outcome text, p_since timestamptz, p_job_id uuid, p_details boolean, p_kind text, p_seen_only boolean DEFAULT true)` — same return table as today.

- [ ] **Step 1: Write the failing db tests**
  - webhook spec: `no delivery for a match on a channel that is off` (board off, LinkedIn-only job qualified → `webhook_enqueue_match` returns null); `no delivery for a job first seen before the switch was turned on`; `a delivery for a job first seen after` (existing behavior kept).
  - `email-queue.db.spec.ts`: `no email for a post role while post search is off`; `the email uses the first profile in profileOrder with post search on` (two qualified profiles, first in order has posts off → the row's `profileId` is the second); `a pending email is skipped when the switch was turned off and on again` (enqueue, flip posts off then on, run the claim → `skipped`, reason `not_qualified`).
  - `email-queue.db.spec.ts`: `not_emailed settle creates no delivery for a profile with post search off`.
  - `post-email-block.db.spec.ts`: `rule 2: not_qualified when the only qualified profile has post search off`.
  - `match-details.db.spec.ts`: `hides a match whose channels are all off`; `shows it again once a switch is on`; `match_details with p_seen_only false returns unseen rows`.

- [ ] **Step 2: Run and confirm they fail**

Run: `pnpm db:test -- src/email-queue.db.spec.ts src/post-email-block.db.spec.ts src/match-details.db.spec.ts src/webhooks.db.spec.ts`
Expected: the new tests FAIL; the existing ones pass.

- [ ] **Step 3: Write the migration**
  - `webhook_enqueue_match`: copy from `20261127T1818_post_rescue_fixes`, add `AND public.profile_job_may_act(m."profileId", m."jobId")` to the `WHERE`; update the comment above the post-role branch (rows are no longer deleted when post search is turned off; the gate holds them back).
  - `email_profile_for`: copy from `20261130T0210_post_email_block`, add `AND public.profile_job_may_act(pr.id, p_job)`. This covers enqueue, `post_email_block` rule 2 and the claim's re-check (`20261130T0316_email_hand_send`), which skips as `not_qualified`.
  - `email_settle_webhook`: copy from `20261130T0246_email_queue`; in the `not_emailed` branch add `AND public.profile_job_may_act(m."profileId", m."jobId")`. The `emailed` branch is unchanged.
  - `match_details`: `DROP FUNCTION public.match_details(uuid, text, timestamptz, uuid, boolean, text)`, re-create from `20261126T1900_job_link_group` with `p_seen_only boolean DEFAULT true` last and `AND (NOT p_seen_only OR public.profile_sees_job(m."profileId", m."jobId"))` in its row filter; re-issue the `REVOKE … FROM PUBLIC, anon` / `GRANT … TO authenticated` with the new signature.
  - Advance the ref, `pnpm db:reset`, `pnpm db:types`.

- [ ] **Step 4: Run the tests and confirm they pass** (same command; all PASS)

- [ ] **Step 5: Update the module docs**

`apps/xjobs/src/modules/webhooks/README.md` step 1 (the gate, and that rows of a posts-off profile now exist but don't deliver), `apps/xjobs/src/modules/email/README.md` (which profile emails; switched off while queued).

- [ ] **Step 6: Commit**

```bash
git commit -am "feat(db): switch gates on emails, webhooks and match_details"
```

### Task 3: Webhook claim skips a job the profile no longer sees

**Files:**

- Modify: `apps/xjobs/src/modules/webhooks/repositories/webhooks.repository.ts` (`claim`, ~line 435), `apps/xjobs/src/modules/webhooks/repositories/testing/memory-webhooks.repository.ts`
- Test: `apps/xjobs/src/modules/webhooks/repositories/webhooks.postgres.spec.ts`

**Interfaces:**

- Consumes: `public.profile_job_may_act`.
- Produces: `claim` returns `{ skipped: true, webhookId }` for a pending `match` delivery whose profile no longer sees its job (same shape as the disabled-webhook skip).

- [ ] **Step 1: Failing test** `claim skips a match delivery whose channel was turned off` — enqueue a delivery, set `boardSearch = false`, `claim` → `{ skipped: true }` and the row is `skipped`. And `claim still sends a test delivery with every switch off`.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/webhooks/repositories/webhooks.postgres.spec.ts` (needs the disposable test DB, see the processor_test recipe) — Expected: FAIL.
- [ ] **Step 3: Implement**: after the `webhook.enabled` check, for `row.kind === 'match'` read `public.profile_job_may_act("profileId", "jobId")` of the delivery (the spec re-checks pending deliveries the same way as emails; `trigger = 'emailed'` deliveries are exempt) and skip like the disabled path when false. Memory repository: same rule, reading a `mayAct(profileId, jobId)` predicate the fake is given.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `fix(webhooks): skip a match delivery once its channel is off`

### Task 4: The matcher decides post roles for every profile

**Files:**

- Modify: `apps/xjobs/src/modules/matcher/repositories/matcher.repository.ts` (`TAKES_PART` ~line 179 and its two uses, `deleteInactive` ~line 500), `apps/xjobs/src/modules/matcher/services/matcher.service.ts` (~line 77), `apps/xjobs/src/modules/matcher/testing/memory-matcher.repository.ts` (lines 56, 123–129), `apps/xjobs/src/modules/matcher/rules/types.ts` (drop `postSearch` if nothing else reads it), `apps/xjobs/src/modules/matcher/README.md` (scope paragraph and sweep step)
- Test: `matcher.service.spec.ts`, `matcher.postgres.spec.ts`

**Interfaces:**

- Consumes: nothing new. Must merge with Task 2 (same PR) — the gates are what keep these new qualified rows from emailing.

- [ ] **Step 1: Change the existing tests** that assert a posts-off profile gets no role row into: `decides a post role for a profile with post search off`; `the sweep keeps a role row when post search is turned off`; `the sweep backfills role rows for a posts-off profile`.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/matcher` — Expected: those FAIL.
- [ ] **Step 3: Implement**: remove `TAKES_PART` (every published profile takes part), the `post_role AND NOT p."postSearch"` clause of `deleteInactive`, the service's `postSearch` filter and the fake's. Rewrite the README lines that say role jobs are decided only for profiles with `postSearch`.
- [ ] **Step 4: Run** — Expected: PASS, including `matcher.postgres.spec.ts`.
- [ ] **Step 5: Commit** `feat(matcher): decide post roles for every published profile`

### Task 5: Applications reads matches whatever the switches

**Files:**

- Modify: `apps/web/src/lib/matches/load.ts` (`loadMatch`), `apps/web/src/app/(app)/applications/page.tsx:44`
- Test: `apps/web/src/lib/matches/load.spec.ts`, `apps/web/src/app/(app)/applications/page.spec.tsx` (create)

**Interfaces:**

- Produces: `loadMatch(supabase, jobId, outcome = 'qualified', kind = 'job', seenOnly = true)`; passes `p_seen_only: seenOnly`.

- [ ] **Step 1: Failing tests**: `loadMatch passes p_seen_only false when asked` (rpc args include `p_seen_only: false`); Applications page test: `reads the decided job with seenOnly false`.
- [ ] **Step 2: Run** `npx nx test web -- src/lib/matches src/app/\(app\)/applications` — Expected: FAIL.
- [ ] **Step 3: Implement**: add the parameter; Applications calls `loadMatch(supabase, view.job, null, null, false)`.
- [ ] **Step 4: Run** — Expected: PASS. Then `npx nx affected -t lint test build typecheck`.
- [ ] **Step 5: Commit** `feat(web): Applications shows decided jobs whatever the switches`

**PR 1 body — rollout on dev after deploy:** every profile `boardSearch = true` with `boardSearchOnAt`; within ~1 h the sweep gives post roles rows for posts-off profiles, and no `email_sends` or `webhook_deliveries` row was created for them; the owner's matches and posts pages unchanged; dev's two Indeed-off profiles show no change (no Indeed-only qualified match on 2026-11-30).

---

## PR 2 — the board switch (branch `feat/job-board-switch`, from `main` after PR 1 is applied on dev)

### Task 6: The board joins the switch registry

**Files:**

- Create: `apps/xjobs/src/modules/queries/board.ts`
- Modify: `apps/xjobs/src/modules/queries/switches.ts`, `queries/services/queries.service.ts`, `queries/repositories/queries.repository.ts` (swap check ~line 294, final `UPDATE` ~line 317, `detachChannel` ~line 363), `queries/index.ts`, `queries/testing/fakes.ts`, `users/repositories/profiles.repository.ts` (publish `CASE` ~line 141), `users/services/profiles.service.ts` (`setSearchSwitch`), `users/services/profile-search-sync.ts`, `users/testing/fakes.ts`, `libs/engine-client/src/client.ts` (`SearchSwitchKey`)
- Test: `queries/switches.spec.ts`, `queries/services/queries.service.spec.ts`, `queries/repositories/*.postgres.spec.ts`, `users/services/profiles.service.spec.ts`, `users/services/profile-search-sync.spec.ts`

**Interfaces:**

- Produces:
  - `boardRecipes(input: QuerySearchProfileInput): QuerySearchRecipe[]` in `queries/board.ts` — today's `expand` body; `QuerySearchService.expand` delegates to it.
  - `SearchSwitchKey = 'board' | 'posts' | 'indeed'`; `SwitchColumn = 'boardSearch' | 'postSearch' | 'indeedSearch'`.
  - `SearchSwitch.channels: readonly Channel[]` (replaces `channel`). Board: `[LINKEDIN_JOB_BOARD, LINKEDIN_JOB_BOARD_CHEAP, LINKEDIN_JOB_BOARD_BEBITY]`, `available: true`, first in `SEARCH_SWITCHES`.
  - `QuerySearchService.recipesFor(input, flags: SwitchFlags)` and `generate(profileId, input, flags: SwitchFlags)` — `flags` required.
  - `QuerySearchService.detachChannels(profileId: string, channels: readonly Channel[]): Promise<number>` (repository `detachChannels`, one statement with `channel = ANY(...)`), replacing `detachChannel`.

- [ ] **Step 1: Failing tests**
  - `switches.spec.ts`: `the board switch is first, available, and covers the three LinkedIn board channels`; `switchFlags reads boardSearch`.
  - `queries.service.spec.ts`: `recipesFor with the board off has no board recipes`; `recipesFor with every switch off is empty`; existing board-recipe tests pass `boardSearch: true`.
  - `profiles.service.spec.ts`: `turning the board off detaches all three board channels`; `turning it on attaches board recipes`; `searchSwitches lists board first with its search count`; `publish with the board off attaches no board builders`.
  - swap postgres spec: `a board flip during a swap skips it as switch_changed`.
  - `profile-search-sync.spec.ts`: `a profile with every switch off syncs to no builders without failing`.
- [ ] **Step 2: Run** `npx nx test xjobs -- src/modules/queries src/modules/users` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the Interfaces above; add `"boardSearch" = …` to the swap's early check, its final `UPDATE … WHERE`, and the publish `CASE`; update the registry comment's checklist (it now also names the on-time columns and `profiles_switch_on_at`). `switchView` needs no board special case (`searches` = `boardRecipes(input).length`, `pausedUntil` null).
- [ ] **Step 4: Run** — Expected: PASS; `npx nx affected -t lint test build typecheck` green.
- [ ] **Step 5: Commit** `feat(queries): the LinkedIn job board is a per-profile switch`

### Task 7: The switch in preferences

**Files:**

- Modify: `apps/web/src/components/preferences/search-switch.tsx` (`COPY`), `apps/web/src/components/preferences/search-switches-section.tsx`, `apps/web/src/lib/preferences/profiles.ts`, `apps/web/src/app/(app)/page.tsx`, `apps/web/src/components/matches/matches-view.tsx`
- Test: `search-switch.spec.tsx`, `search-switches-section.spec.tsx`, `apps/web/src/app/(app)/page.spec.tsx`

**Interfaces:**

- Consumes: the engine's `searchSwitches` now returns `board` first.
- Produces: `ProfileListItem` gains `boardSearch: boolean` and `indeedSearch: boolean`; `MatchesView` gains `listingSearchesOff: boolean`.

- [ ] **Step 1: Failing tests**
  - `search-switch.spec.tsx`: `renders the board switch as "Search the LinkedIn job board"`.
  - `search-switches-section.spec.tsx`: `says the profile has no searches when every switch is off` (text: "This profile has no searches. Turn on a source above to find jobs for it."); not shown when any switch is on.
  - `page.spec.tsx`: `tells the user no listing source is on when every published profile has the board and Indeed off`.
- [ ] **Step 2: Run** `npx nx test web -- src/components/preferences src/app/\(app\)/page.spec.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement**: `COPY.board = { label: 'Search the LinkedIn job board', description: "Searches LinkedIn's job board for this profile's technologies, places and seniority." }`; the section renders the notice under the switches when no `view.enabled`; `profiles.ts` selects `boardSearch, indeedSearch`; the home page computes `listingSearchesOff` over published profiles and `MatchesView` shows, in its empty listing state, "No job board search is on. Turn on LinkedIn or Indeed for a profile in Preferences." (built from `components/ui` per `DESIGN.md`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): LinkedIn job board switch in preferences`

### Task 8: Roadmap and close-out docs

**Files:**

- Create: `docs/roadmap/platform/04-channel-switches.md` (intent, link to the spec, rollout checks below, status)
- Modify: `docs/roadmap/platform/README.md` (index line), `docs/roadmap/README.md` if it lists platform slices

- [ ] **Step 1: Write the entry** in the shape of `03-ci-runs-only-what-changed.md`, with the spec's accepted gap (a qualified job gaining a source later does not fire).
- [ ] **Step 2: Run** `npx prettier --check docs/roadmap` — Expected: clean.
- [ ] **Step 3: Commit** `docs(roadmap): platform slice 04, channel switches`

**PR 2 body — rollout on dev after deploy:** the owner's builders and per-tick run counts unchanged (baseline before deploy, rerun after: count of the owner's `profile_query_search_builders` links per channel, and the last full day's `search_segment_runs` per channel and tick); on a test profile, board off → its builders on the three board channels released, matches show only Indeed (and jobs also on Indeed), no LinkedIn webhook after the next tick; a board builder shared with another profile stays active, its `associatedProfiles` down by one; board on → LinkedIn matches back at once, no webhook for them, a LinkedIn job first seen afterwards fires one; posts on → old post matches shown, no email for them. No `db:regenerate` needed (no recipe version bump). Deploy the web app before or with the engine: an old web build rejects the `board` switch item and hides the switches section until it deploys.
