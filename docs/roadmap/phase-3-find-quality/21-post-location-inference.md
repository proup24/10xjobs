# 21: Post location inference

Found 2026-12-04 on `10xjobs-dev`. Not yet brainstormed.

## Problem

A post has no LinkedIn place, so its location comes only from the text, and posts often leave it implied. 43% of post role openings have no place (listings: 0%); 28% are "remote" with no place.

Cases seen in the week to 12-04:

- Bare "Remote" from an agency whose country is implied: +91 phone, "immediate joiner", "notice period", LPA, interview in Pune (India); W2, C2C, 1099, "Non-H1B only", US time zones (US).
- "Remote / Bengaluru (Hybrid)", "Bengaluru-based preferred": extracted as a placeless remote opening plus a hybrid Bengaluru one; the best opening wins, so it qualified.
- A time zone with no place ("US shift overlap").

## Open questions

- Record an inferred place with its evidence and a lower confidence, or a new strictness value?
- Should a placeless remote opening sharing a quote with a placed one take that country?
- How does an inferred place interact with slice 18's residence rule?

## Suggested path

Prompt and golden set first (post set), then a matcher change if a new field is needed, then `db:reprocess`.
