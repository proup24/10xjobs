# 17: Post send fit

Found 2026-12-04 on `10xjobs-dev`. Spec: [2026-12-04-post-send-fit-design.md](../../superpowers/specs/2026-12-04-post-send-fit-design.md). Plan: [2026-12-04-post-send-fit.md](../../superpowers/plans/2026-12-04-post-send-fit.md). Status: built (2026-12-04); dev checks after deploy.

## Problem

A post role is emailed automatically as soon as it is `qualified`, and on a post `qualified` often means "nothing failed" rather than "it fits": a post states few facts, and an `unknown` never rejects.

- 97 automatic emails in the 7 days to 12-04: only 28 had a location that passed; 69 were `unknown` (mostly a bare "Remote"), with India or US hints in the text for 35 of them.
- 23 of 97 had their top technology uncovered ("Java Full Stack Developer" passed at 0.449 on React, JavaScript and SQL).
- 226 of 452 qualified post roles had an `unknown` location; listings: 1 of 668.

## Suggested path

Email automatically only when the location check passes and the top-importance stack unit is covered; everything else stays on the Posts page, emailable by hand. Measured: 97 sends down to 25.
