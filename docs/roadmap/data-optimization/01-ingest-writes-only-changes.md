# 01: Ingest writes only what changed

Found 2026-12-24 on `10xjobs-dev`. Waits for slice 28 PR 1 to be live, so the slice can be sized from its before-and-after ingest stats.

## What was seen

Every time ingest sees a job again, it rewrites the whole job row.

- `remerge` (`apps/xjobs/src/modules/ingest/repositories/jobs.writer.ts`) sets all ~44 merged columns on every sighting, even when only `lastSeenAt` moved.
  - The columns include `descriptionHtml`, `descriptionText`, `places`, `postSources` and `fieldSources`.
  - The three statement shapes of that `UPDATE normalized_jobs` were called about 356k times for 57k jobs, about 6 per job.
- Postgres does not notice that a large stored value is unchanged when it is sent again, so it stores the descriptions again on each update.
  - `normalized_jobs` is 98 MB of rows plus 338 MB of stored large values.
  - That is about 6 KB of descriptions a job.
- The `companies` row is saved on each sighting as well: 316k updates for 9.6k rows.
- `job_facts` and `job_matches` upserts were unconditional (`ON CONFLICT DO UPDATE` with no `WHERE`):
  - `job_facts`: about 656k writes for 38k rows.
  - `job_matches`: over 1.5M writes for 178k rows, each storing the `checks` jsonb again. `job_matches` is 179 MB of rows plus 281 MB of stored large values.

## What slice 28 already fixes

The match-requests PR (`feat/match-requests`) fixes the downstream half.

- Today every sighting moves `updatedAt`, which makes the job's facts look out of date. The sweep then rebuilds them.
- With slice 28's job input counter, facts are rebuilt only when a field they read changed. The spec found 505 such jobs in a week, out of about 10,800 seen.
- An ordinary sighting writes no `match_requests` line.

What it leaves:

- The row rewrite itself.
- The `companies` save.
- Its triggers add a small cost to each of these updates, because they compare old and new values. Slice 28's rollout checks that the ingest update stays within 20% of its current average time.

## Size, roughly

At about 3,700 sightings a day and about 6 KB of descriptions each, the rewrite is about 25–30 MB of writes a day, plus write-ahead log and vacuum work. The sweep read about 400 MB a minute. So this is not a Disk IO budget problem on its own. Its cost is bloat, vacuum churn, write-ahead log volume and per-update trigger work, and it grows with sightings, which grow with users and channels.

## Investigate

- Compare slice 28's saved ingest `UPDATE` stats before and after its PR 1: time per update, `shared_blks_written`, and write-ahead log bytes if available.
- How many sightings change nothing but `lastSeenAt` (and other time fields)? How many change a large column?
- After slice 28, do `job_facts` and `job_matches` still get writes whose values are unchanged (same `factsHash`, outcome and versions)?
- `companies`: what changes on each save, if anything?

## Open questions

- **Changed columns only, or a separate path?**
  - Option A: `remerge` sends only the columns that changed.
  - Option B: a `lastSeenAt`-only update when nothing else moved.
- **Where should `lastSeenAt` live?** As long as it is on the job row, every sighting writes a new row version. Is a narrow side table, or updating it once per batch, worth it?
- **How do slice 28's triggers interact with this?** Changed-columns-only updates give them less to compare. Their trigger conditions might use `UPDATE OF <columns>`.
- **Upsert guards:** add `WHERE … IS DISTINCT FROM …` to the `job_facts` and `job_matches` upserts, if they still rewrite unchanged rows. `decidedAt`, `updatedAt` and the webhook and email hand-off must keep their meaning.

## Done when

- A sighting that changes nothing but time fields stores none of the large values again.
- A `companies` save with no change writes nothing.
- Ingest's write volume per sighting falls clearly against slice 28's baseline, and its time per update is no worse.
- No change in what is decided, shown or sent (tests for the fields slice 28's job input counter reads).
