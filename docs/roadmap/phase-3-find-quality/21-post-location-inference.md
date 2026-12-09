# 21: Post location inference

Found 2026-12-04 on `10xjobs-dev`.

Status: building. Spec: `docs/superpowers/specs/2026-12-09-post-location-inference-design.md`. PR: pending.

## Problem

A post has no LinkedIn place, so its location comes only from the text, and posts often leave it implied. 43% of post role openings have no place (listings: 0%); 28% are "remote" with no place.

Cases seen in the week to 12-04:

- Bare "Remote" from an agency whose country is implied: +91 phone, "immediate joiner", "notice period", LPA, interview in Pune (India); W2, C2C, 1099, "Non-H1B only", US time zones (US).
- "Remote / Bengaluru (Hybrid)", "Bengaluru-based preferred": extracted as a placeless remote opening plus a hybrid Bengaluru one; the best opening wins, so it qualified.
- A time zone with no place ("US shift overlap").

## Open questions (as first written; decided in the brief, below)

- Record an inferred place with its evidence and a lower confidence, or a new strictness value?
- Should a placeless remote opening sharing a quote with a placed one take that country?
- How does an inferred place interact with slice 18's residence rule?

## Suggested path

Prompt and golden set first (post set), then a matcher change if a new field is needed, then `db:reprocess`.

## Decisions

The owner's decisions in the brief:

1. A new strictness value, `implied`, for posts only, with the clue quoted; the matcher decides on it and records the clue in the reason.
2. Only strong clues imply a place (in-person city, PKR, rupee terms, notice period, IR35, 401k); a time-zone line gives timezones only.
3. A stated place wins; conflicting clues give none.
4. A placeless opening borrows a clue from its own line.
5. Each role gets a `placeHint` from hashtags; nothing reads it yet.
6. US work-status lines (W2, C2C, 1099, "Non-H1B only") fill the work-authorization fact in the listing prompt.

## What is left

- The owner reviews golden post cases 150-164. Unreviewed golden cases block every post bar (`summarizePosts`), so the eval cannot pass until they are reviewed; the spec said otherwise.
- The paid post eval (`pnpm --filter @xjobs/xjobs processor:eval -- --posts`, about $3). It prints the new `EMAIL_SENDING_KEY`; sending is off on dev from deploy until the owner sets it on the hosted engine.
- Rollout on dev after merge and deploy: set the key; reprocess the posts first seen in the last 7 days whose roles have a location outcome other than `pass` (`db:reprocess -- --job <id>`, `XJOBS_ALLOW_REMOTE_DB=1`); then the spec's "Rollout on dev" checks (share placed and rejected, every reject on an implied opening with its quote, a US-status post rejected, `placeHint` filled, every automatic email on an implied opening).
