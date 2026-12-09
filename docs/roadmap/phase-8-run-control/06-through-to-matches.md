# 06: Through to matches

Status: Brief.

## Goal

A manual run doesn't end at collection: the run page follows its jobs through ingest, processing and matching, and links to the new matches _(user: "immediately load recent matches")_.

## What exists

- After a batch is saved: ingest normalizes and dedupes, the processor extracts facts with `claude -p`, the matcher decides qualified, review or rejected for each published profile. Each step is its own worker and queue.
- The embed worker scores jobs in shadow mode (AI slice 01); nothing reads the score.
- The matches view in the web app, with "new since you last looked".

## In scope

- **Progress per run** _(my proposal)_: jobs collected, new vs already known, skipped by the prefilter, processed, failed, and matched (qualified, review, rejected) for the admin's own profiles.
- **Done:** the run is done when every new job of the run has a decision or a recorded failure; the page then links to the matches view, filtered to the run's jobs.

## Out of scope

- Speeding up the processor for manual runs (priority queues). A first version can show where the time goes; making it faster is a later call.

## Open questions

- Do a manual run's jobs jump the processor queue ahead of scheduled ones? Faster matches for the presser, but scheduled jobs wait.
- Jobs the run found that were already known: show their existing matches as part of the run, or only the new ones?
- Is the matches-view link a filter on the run, or "new since the run started"?
