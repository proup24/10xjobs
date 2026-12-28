---
id: pipeline-watch
title: Discord alert when the pipeline stops, and a daily report
size: normal
depends_on: []
priority: 1
---

**Problem.** When an outage stops collection or processing, nobody tells the owner. The app keeps
working and shows no new jobs, which looks like a quiet day. From 2026-12-17 16:00 UTC to 12-21,
Apify refused every run ("Too many outstanding invoices"). It refused runs again on 12-24
(invoices, then a missing actor permission), 12-25 and 12-28 ("Monthly usage hard limit
exceeded"). There is also no daily view of what was collected, processed and matched, or what it
cost.

**Why now.** Runs were refused on four of the six weekdays from 12-21 to 12-28. The job board and
Indeed search only the past 24 hours in a normal tick, so a long stop can lose jobs for good.
Nothing waits for this slice.

**Requirements.**

- A check runs a few times each workday, after a collection tick has had time to finish and before
  the next one.
- It posts to Discord when a stage has stopped: collection (per channel), ingest, processing or
  matching. The message names the stage, since when, and the recorded error if there is one.
- "Since when" is the stage's last success, not the time of the check.
- It covers a tick that never ran, a tick whose runs failed, and a tick that ran but brought
  nothing in.
- It also warns when the next tick is already known to fail, as far as that can be checked for
  free.
- A channel not scheduled to run is not reported. Processing and matching count as stopped only
  while work they would take is waiting.
- It works with the engine's server down. If the check cannot read the database, it says so on
  Discord.
- At the end of each workday, one Discord report gives, for that Morocco day: rows and new jobs per
  channel with the Apify cost; listings and posts processed and failed, with the Claude cost; new
  matches by outcome; and anything stopped at that moment.
- Both can be run by hand, with a dry run that prints the message instead of sending it.
- The webhook URL and the database URL are secrets and are never logged. The repo is public, so its
  Actions logs are too: no job, person or profile details in either the logs or the messages.
- Replayed on dev's data, it flags the 2026-12-24 14:00 job-board tick and the 12-28 11:00 posts
  tick, and stays quiet for 12-22.

**Non-goals.** Restarting or fixing anything. Alerts for users. A dashboard or a page in the web
app. Finding causes beyond the error already recorded. Checking whether decisions are correct (the
hourly match check does that). Changing schedules (`collection-cadence`) or the row cap
(`row-cap`).

**Open questions.**

- Is a channel stopped by its daily budget an alert, or only a line in the report? It is common:
  the 18:00 job-board tick did nothing on 12-21, 12-23 and 12-25. Suggested: report only. Ask the
  owner.
- How late is too late, per stage? Take normal delays from the last 30 days on dev; first numbers
  are under Context.
- Should a stop that lasts all day repeat at each check, and should recovery send a message?
  Suggested: repeat, with no recovery message, so nothing has to be remembered.
- The owner sometimes stops the worker by hand, which looks like an outage. Is an alert then fine,
  or is a mute needed? Ask the owner.
- What time is the report? Listings were still being processed at 19:58 UTC on 12-22 and 12-24, so
  18:00 is too early. Suggested: about 21:00 Morocco time.
- Weekends: only posts run then. Should checks or a report run too? The request says workday. Ask
  the owner.
- Which database credential does the workflow use? `DEV_DATABASE_URL` can write; a read-only role is
  safer but must be created and must be able to read tables under RLS.
- What if GitHub drops or disables the schedule? Decide whether silence is acceptable; the daily
  report arriving is itself a sign of life.

**Context.**

- **Decided by the owner** (2026-12-28): Discord is the channel; the check runs a few times a day;
  the message says since when; the report comes at the end of the workday and includes Claude spend;
  this is the first slice of a new observability phase.
- **Approach**, not decided: a script in the repo run by a scheduled GitHub Actions workflow. The
  owner suggested it ("perhaps"). It runs outside the engine's server, which the requirements need.
  `.github/workflows/dev-database.yml` shows the pattern: environment `dev`, `DEV_DATABASE_URL`,
  `XJOBS_SKIP_ENV_FILES`, `XJOBS_ALLOW_REMOTE_DB`.
- **Approach**, not decided: read `GET https://api.apify.com/v2/users/me/limits` before a tick and
  compare `data.current.monthlyUsageUsd` with `data.limits.maxMonthlyUsageUsd`. It would foresee the
  12-25 and 12-28 stops. It needs an Apify token in GitHub, where there is none today. Whether it
  shows unpaid invoices is unknown.
- **Ruled out:** a check inside the worker (it dies with the worker), and the API's health route
  alone (it checks the database, queue and cache, not the worker).
- **Fact** (2026-12-28, `apps/xjobs/src/infrastructure/jobs/steps/collect/config.ts`): the job board
  and Indeed run at 10:00, 14:00 and 18:00 on weekdays, posts hourly every day, all Morocco time.
  Greenhouse, Ashby and the two trial channels are off. Read schedules from this config, do not copy
  them.
- **Fact** (2026-12-28, dev): Morocco time currently equals UTC. Older time zone data says UTC+1, so
  never hardcode the offset. Reuse `moroccoDayStart` in
  `apps/xjobs/src/modules/segments/services/spend.ts`.
- **Fact** (2026-12-28, dev): a refused tick still writes its `collection_ticks` row, so a row does
  not mean success. Read `search_segment_runs` too. Refused: `doneQueryIds` empty and every run
  `failed`, with the error. Stopped by budget from the start: `doneQueryIds` empty and no runs.
  Worker down: no tick row and no runs.
- **Fact** (2026-12-28, `apps/xjobs/src/infrastructure/jobs/steps/collect/collection.service.ts`):
  the tick row is written when the tick ends. A job-board tick took up to 57 minutes (12-25 14:00),
  so a check at 15:00 could be too early. Deploys can also cut a tick short: posts finished 7 of 14
  on 12-27 17:00.
- **Fact** (2026-12-28, dev, last 14 days): ingest is slow when healthy. The slowest 1% of batches
  waited over 2 h 6 min and the longest 2 h 51 min. "No new jobs yet" an hour after a tick is normal.
- **Fact** (2026-12-28, dev): 157 posts from 11-21 to 12-04 are `pending` and will never be
  processed, because posts over 7 days old are out of scope. Use the processor's own scope
  (`processorScopeSql` in `apps/xjobs/src/modules/processor/repositories/processor.repository.ts`),
  or processing always looks stuck.
- **Fact** (2026-12-28, `apps/xjobs/src/modules/processor/services/processor-guard.service.ts`): the
  reason processing is paused (usage limit, weekly reserve, token) lives only in the worker's memory.
  From outside, only waiting jobs and the last `processedAt` show it.
- **Fact** (2026-12-28, dev): `processing_attempts.costUsd` with `eval = false` gives listing and
  post costs, about $50 on 12-22 and $66 on 12-23. The engine runs on a Claude subscription, so this
  is an equivalent, not a bill; the report should say so. Claude calls that write emails store no
  cost (`apps/xjobs/src/modules/email/writer/`), so they are missing from it.
- **Fact** (2026-12-28, contract): Apify cost is `search_segment_runs.costMicroUsd`. It can be null
  or still rise until `costFinalAt` is set.
- **Fact** (2026-12-28, contract): `match_requests` holds waiting and failed match work, and
  `match_check_runs` the hourly check. `job_matches.createdAt` is a first decision; `decidedAt` also
  moves when a job is decided again.
- **Fact** (2026-12-28, GitHub docs, read through a summary): scheduled runs can be delayed or
  dropped at busy times, so avoid the top of the hour. They run only from the default branch, can
  take a time zone, and stop in a public repo after 60 days without activity.
- **Read first:** `apps/xjobs/src/modules/collectors/README.md` (failure behavior),
  `deploy/engine/README.md` sections 8c and 13 to 14, and `apps/xjobs/src/scripts/match-check.ts` as
  a model for a read-only script.
- **Risk:** a noisy alert gets ignored. False alarms matter as much as missed stops.
- **Owner's part:** create the Discord webhook and add it as a secret of the GitHub `dev`
  environment. The build does not need it until rollout.
