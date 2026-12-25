---
id: facts-matches-write-guard
title: Facts and matches write only when different
size: normal
depends_on: [match-requests-worker]
priority: 6
---

**Problem.** Rebuilding a job's facts or deciding a match again writes the whole row, even when
nothing changed. `job_matches` rows are large, because each one stores its checks.

**Why now.** This is PR B of the approved
[ingest writes only changes design](../../superpowers/specs/2026-12-24-ingest-writes-only-changes-design.md).
PR A (#280) did the same for job and company rows and is live. PR B waits for
`match-requests-worker`, which reworks the code that saves matches.

**Requirements.**

- `job_facts` and its conflicts are written only when a stored value differs. A new input version
  counts as a difference.
- `job_matches` is written only when a decided value differs. `decidedAt` still moves only when
  the outcome changes.
- Emails and webhooks are handed off exactly as today, also when no row is written: a blocked
  email is still released once its block clears, and nothing is sent twice.
- `db:match-shares` counts by when a job was last seen, and its line in CLAUDE.md says so.
- On dev, writes a day to both tables fall, and `db:match-check` stays clean.

**Non-goals.** The job and company rows that PR A covers, except for the question below.

**Open questions.**

- After PR A, most of what ingest writes comes from content changes. Some may be jobs flipping
  between two versions of the same fields: folded copies, and `postingUrl` on posts. This is not
  confirmed. Is it fixed here, or does it become a backlog line once the cause is known?
