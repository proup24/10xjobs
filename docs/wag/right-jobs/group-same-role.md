---
id: group-same-role
title: One card for a role posted in several places
size: normal
depends_on: []
priority: 7
---

**Problem.** A company often posts one role once per country, each with its own apply link. Ingest
folds such copies into one job only when their salary and whole description are equal apart from
place names, so a local difference keeps them apart. Matches then shows the same role several
times, and the user can apply to one team more than once. Two groups seen on dev on 2026-12-29,
each qualified three times for one profile:

- Elastic, Software Engineer II - AI Observability: Greece, Portugal and Spain, with a different
  salary for each country (`01a2c2fc-c7d6-75ef-ac81-2cf278de5063`,
  `01a2c2fe-31ae-74ac-a0fc-25dcd5fdff87`, `01a2c2ff-67b7-70d9-bb51-483662bafc0d`).
- TMF Group, Forward-Deployed AI Engineer: Warsaw, Athens and Bucharest, with no salary and the
  same duties and requirements, but other benefits and company lines
  (`01a2bc1b-c9db-7596-a328-ebce96df15a5`, `01a2bc1b-e18e-73db-b285-54d0265a867a`,
  `01a2bc1b-eb75-768e-a1e0-acd40c6f573d`).

**Why now.** Applying twice to one team is the spam the project exists to avoid. It is not urgent: a
rough count on 2026-12-29 found 13 extra match rows in 14 days among copies whose text differs only
by place and numbers. That count misses groups like TMF Group's.

**Requirements.**

- Before any design, the spec reports from dev data how many cards would be grouped over 14 days,
  and how many groups in a checked sample hold different roles that share a title. The owner
  decides from it whether to go on.
- In Matches, jobs of one profile with the same company, title and workplace type but different
  places show as one card that names every place. Both groups above do.
- The open card gives each place its own salary, description and apply link.
- After the user applies to one place, the others leave Matches, marked as already applied to
  elsewhere, and can still be opened.
- Dismissing asks whether it is for this place or for all of them.
- Two postings for the same place are not grouped.
- No job is hidden because of a group: every member can be reached from the card.
- It works at 360px and follows `apps/web/DESIGN.md`.

**Non-goals.** Merging the jobs in the database: the fold rule stays as it is, and different
salaries still never merge. Comparing descriptions. Saving the Claude call each copy costs. Roles
from LinkedIn posts. Duplicates across channels (backlog B-002).

**Open questions.**

- Is the group worked out when the list is read, or stored? Matches is read in pages, and a group
  must not be split between two of them.
- Does title equality ignore place words and case, as the fold rule does?
- What happens to a copy that arrives after the user applied to or dismissed the whole role?
- Which member sets the card's place in the Recent and Top orders, and how do the counts treat it?
- Should the match webhook send one message for a group? Today it sends one for each copy.
