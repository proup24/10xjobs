---
id: email-sweep
title: Email sweep stops scanning every minute
size: normal
depends_on: [match-requests-worker]
priority: 7
---

**Problem.** `email_sweep_enqueue` runs every minute, looks at every recent match on a post role,
and almost always finds nothing to send. By 2026-12-25 it had run 32,960 times on dev, at 0.8 s
on average, and read 43.6M pages from outside shared buffers.

**Why now.** It is the next large reader once the match sweep stops, and `match-requests-worker`
gives it a pattern to reuse. It takes over the old brief
[04: Email sweep](../../roadmap/data-optimization/04-email-sweep.md).

**Requirements.**

- The email path reads a small fraction of today's pages. The spec sets the target.
- Every email that would have been sent is still sent, and no extra one, with a test for each
  event that makes a post sendable.
- The safeguards do not change: one email per address and role, the daily cap, the kill switch
  and the sending key.

**Non-goals.** Changing which posts get an email, or what it says.

**Open questions.**

- What does the sweep catch that the direct path, from a decided match to an email, misses?
- What makes a post sendable later: a Gmail reconnect, a block removed, the daily cap resetting?
- Does a sweep stay as a safety net, running less often?
