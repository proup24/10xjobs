---
id: match-requests-worker
title: The match worker reads match_requests
size: normal
depends_on: []
priority: 2
---

**Problem.** The match sweep looks at every recent job every 60 seconds to find the few that need
a new decision. On 2026-12-24 it accounted for about 80% of the pages dev read from outside
shared buffers, and it is the main cause of Supabase's Disk IO warning. PR 1 (#279) records each
change in `match_requests`, but nothing reads that table yet, so the sweep still runs.

**Why now.** It is the largest saving here, and three other slices wait for it. PR 1's weekday
check on 2026-12-25 was clean: 499 of 500 sampled jobs compared, no differences.

**Requirements.**

- This is PR 2 of the approved
  [match requests design](../../superpowers/specs/2026-12-24-match-requests-design.md): the match worker reads
  `match_requests`, and the 60 s sweep stops.
- For the rollout, the hosted worker runs the stale check every hour and the recompute check on
  500 jobs once a day. It stores their results and requests any job they find was missed.
- One setting brings the old sweep back without a code change.
- On dev, the new queries and the checks read at least 95% fewer pages a day than the sweep and
  its `DELETE` did.

**Non-goals.** Deleting the old sweep (`remove-match-sweep`). The email sweep (`email-sweep`).

**Open questions.**

- A city first proposed by a later job leaves earlier listings at country level, because
  sightings no longer repair them. Does this slice handle that?
- Once lines are deleted, blocking an author while saving skills may deadlock. Which lock order
  prevents it?
