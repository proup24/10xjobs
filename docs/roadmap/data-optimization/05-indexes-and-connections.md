# 05: Indexes and connections

Found 2026-12-24 on `10xjobs-dev`, from Supabase's performance advisors.

## What was seen

**20 indexes have never been used** since stats reset on 2026-11-05:

- `job_extractions`:
  - GIN indexes on `techTags`, `mainStackTags`, `niceTags`, `cityIds`, `countryCodes` and `regionCodes`.
  - btree indexes on `arrangement`, `engagement` and `contractType`.
- `job_facts`: `extractionId`.
- `fact_reports`: `extractionId`, `jobId`, `userId`.
- `webhook_deliveries`: `jobId`. `webhook_callbacks`: `userId`.
- `post_rescues`: `createdAt`, `userId`.
- `email_questions`: `postJobId`, `userId`.
- `email_templates`: `profileId, userId`.

Every insert and update pays for each index, and GIN indexes cost the most on writes. `job_extractions` gets one insert per Claude call.

**Auth is capped at 10 database connections**, a fixed number (advisor `auth_db_connections_absolute`). A percentage would follow a compute change by itself.

## Investigate

- For each unused index, check whether anything needs it before it goes:
  - a report script (`db:analyze`, `db:spellings`, `db:place-coverage`, `db:match-shares`) that runs rarely and wasn't run since the reset;
  - a foreign key whose delete would otherwise scan, such as the `userId` indexes, used when a user is deleted;
  - an RLS policy.
- Some indexes back foreign keys on small tables. Keeping them costs little, so drop only where the write saving is real.
- Is the stats window (since 2026-11-05) long enough? Do the rare scripts run within it?

## Open questions

- Should the `job_extractions` GIN indexes be dropped outright, or kept until the AI roadmap decides how it searches extractions (semantic search)?
- Should Auth's connections be set as a percentage now, or only when compute changes?

## Done when

- Each never-used index is dropped or kept with a written reason, through the Prisma contract.
- The `unused_index` advisor reports only the kept ones.
- The Auth connection setting is decided, and changed in the dashboard if so: it is a project setting, not a migration.
