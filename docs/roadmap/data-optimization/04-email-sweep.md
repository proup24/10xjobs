# 04: Email sweep

Found 2026-12-24 on `10xjobs-dev`. Slice 28's design leaves it as a separate follow-up. Best started after slice 28 PR 2 is live, so it can reuse a proven pattern.

## What was seen

- `SELECT email_sweep_enqueue($1)` runs every minute: 30.7k calls since 2026-11-05.
  - Mean 735 ms, max 7.5 s.
  - It read 37M pages from outside shared buffers, about 7% of all such reads.
- Each run takes every `qualified` or `review` match on a post role for users with sending on (posted in the last 3 days, first seen since `sendingSince`).
  - For each match it checks `email_sends` and calls `post_email_pending()` row by row, then takes the oldest few.
  - Almost every run finds nothing new.
- `email_sweep_settle()` runs with it: 27 ms mean, 0.5M pages, minor.

Slice 28's sweep `DELETE FROM job_matches … (j.status <> 'active' OR …)` read another 37M pages. That one is handled by slice 28: merged and archived jobs lose their matches in the same save.

## Investigate

- A plan for the enqueue query. Which part costs the reads: the `job_matches` join, `post_email_pending()`, or the `NOT EXISTS` on `email_sends`?
- What does the sweep catch that the direct path (match decided, then email enqueued) misses? Slice 28's question applies here too: is a sweep the right safety net, or should each trigger be named?
- What does `post_email_pending()` read per call?

## Open questions

- Should a match that becomes sendable write an email to-do line (like `match_requests`) in the same save, instead of being found by a scan? What else makes a post sendable later: a Gmail reconnect, `sendingSince` moving, a block removed, the daily cap resetting?
- If a sweep stays, should it run less often or narrow its scan, for example by an index on the post roles of the last 3 days?
- The send safeguards (one email per address, daily cap, kill switch, sending key) must hold unchanged. How is that proven?

## Done when

- The email path reads a small fraction of its current pages a day (target set in the brainstorm), measured as in the folder README.
- Every email that would have been sent is still sent, and no extra one, with tests for each trigger.
