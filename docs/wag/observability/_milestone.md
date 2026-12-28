---
id: observability
title: Observability
order: 2
---

**Goal.** The owner learns that the pipeline stopped, and what it did each day, without looking.

**Exit criteria.**

- A stop in collection, ingest, processing or matching reaches Discord by the next scheduled
  check, with the time it began.
- Each workday ends with one Discord report of what was collected, processed and matched, and
  what it cost.
- Both still work when the engine's server is down.
