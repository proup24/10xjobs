# Simpler tech stack matching

Date: 2026-12-12. Owner decisions 2026-12-11/12. Applies to every channel (LinkedIn job board, Indeed, Greenhouse, Ashby, LinkedIn post roles).

Companion: [remote location tiers](2026-12-11-remote-location-tiers-design.md) (branch `docs/remote-location-tiers`). Location ships first; the two share one extraction schema bump and one reprocess (see "Shipping").

## Why

In the last 30 days on dev, 39 of the owner's dismissals were for stack, and the matcher had qualified every one, with stack scores from 0.41 to 1.00. Two causes:

1. A technology with no `tech_tags` code is dropped from the score. A Twilio Flex job and a NetSuite job scored 1.00 on their JavaScript and React lines alone.
2. A Java, .NET or PHP backend clears the 0.4 bar on React or JavaScript weight alone.

The score (importance × mastery over a 0.4 bar) can't be predicted by the user and explains nothing when it is wrong.

What dev shows (2026-12-12):

- With today's readings, the Twilio Flex job's main stack is JavaScript, TypeScript and React (Twilio Flex is only `must`), and the NetSuite Developer job's main stack is JavaScript, Node.js and SuiteScript. A "main stack overlap" rule alone passes both. They are rejected only once the prompt reads "main" as the platform the job is built on, so this change needs a prompt change and a reprocess.
- Of 21,122 extractions in 30 days, 5,319 (25%) have requirements but no `main` one, and 2,066 (10%) have no requirement at all.
- Every profile skill has mastery 10 or 8 and importance 5, and each profile uses one domain for all its skills. Dropping those fields loses nothing.
- `tech_tags.implies` is sparse: `fastapi` implies nothing, so a profile listing FastAPI but not Python "lacks" Python.

## Goals

- A stack decision the user can predict from three plain rules, with a reason that names the technology.
- The owner's cases decide as expected (tests below).
- A qualified match shows which required technologies the user is missing, and Matches ranks by it.

## Non-goals

- Years of experience per technology (overall `yearsRequired` and seniority are untouched).
- Skill levels of any kind.
- Location (the companion spec).

## Anti-goals

- Rejecting good jobs because a vocabulary gap hides a technology the user has (an uncoded _required_ technology is shown as missing, never rejects by itself, except as a main-stack technology under rule 1).
- More review: review stays the exception.

## Decisions

### Job side (extraction)

1. Each technology the posting names is one requirement with `kind`:
   - `main`: the 1 to 3 technologies the job is built on. That is the platform or product when the job is built on one (Twilio Flex, NetSuite/SuiteScript, Salesforce/Apex, Shopify/Liquid, SAP/ABAP), else the main language or framework. JavaScript or React used to customise a platform is `must`, not `main`.
   - `must`: every other required technology.
   - `nice`: a plus, bonus or nice to have.
2. "X or Y" groups stay as today (`groups` with `min`): a group is satisfied when `min` of its members are.
3. `importance`, `domain` and `years` are dropped from requirements. `IMPORTANCE_BANDS` and `SKILL_DOMAINS` (in the processor schema) go away.
4. A technology not in `tech_tags` is kept by its text (`code: null`), counts as missing for every user, and is proposed for vocabulary review as today (`resolve.ts` already queues it; `db:vocab techTags list` shows it).

### Vocabulary

5. `tech_tags` gains `isLanguage` (boolean, default false): general-purpose programming languages only. True for Java, C#, PHP, Go, Python, TypeScript, JavaScript, Ruby, Kotlin, Scala, Swift, Rust, C, C++, Elixir, Dart, Objective-C and the like; false for SQL, HTML, CSS, Bash, shell, YAML. The migration sets it for approved tags; `db:vocab techTags approve` takes an optional `--language` flag.
6. The migration fills missing `implies` from each framework to its language (FastAPI, Django, Flask → Python; Spring → Java; Laravel → PHP; Rails → Ruby; ASP.NET/.NET → C#; NestJS, Next.js, Express → Node.js/TypeScript/JavaScript as fits). The builder lists the exact rows in the plan; the `family` column is a guide, not used by the matcher.

### Profile side

7. A skill is a flat "I have it": `profile_skills` loses `mastery`, `importance` and `domain`, and gains `isMain` (boolean, default false). The unique key becomes `(profileId, technology)`; the migration merges duplicates across domains (`isMain` true if any copy is).
8. The migration seeds `isMain` = true for every skill whose tag has a language `family` (a language or a framework of one). A profile the seed would leave with no main skill gets every skill marked main instead (my call: a profile with no main stack would reject every job silently). The owner then corrects it on the profile page. For the owner's profiles that gives fullstack: TypeScript, Node.js, React, Next.js, NestJS, React Native, Python, FastAPI; ML: TypeScript, Python, FastAPI. The teammate's profiles get the same seed; the teammate is told.
9. The profile form and setup show each skill with a "main stack" switch and no mastery picker. A published profile needs at least one main skill (my call: otherwise rule 1 rejects every job that has a main stack). The publish rule in `queries/steps/skills.ts` changes from "a searchable skill with importance above 0" to "a searchable skill, and at least one main skill".
10. **Search domain.** Search builders (`query_search_builders.domain`, the set builders, segments) take their domain from the first skill today. Without `profile_skills.domain` they take it from the profile's position, as the web's `domainFor` already does (my call: every profile has one domain today, so hashes, segments and run counts stay the same; the engine gets the same mapping as the web).
11. Places that ranked skills by importance and mastery rank them by main first, then the profile's order as today's ties (technology name): search sets (`queries/sets/technology.ts`; `importance = 0` "don't search" goes away, unused on dev), the embedding profile text, the email fit line (`pick-tech.ts`: main, then must, then name), and the Indeed sample script. The search change bumps `QUERY_SEARCH_RECIPE_VERSION` and needs `db:regenerate` (my call; the order changes little since all importance is 5 today).

### Matcher

Your technologies are your skills plus every code they imply (`implies`, one level as today). Your main technologies are your main skills plus what they imply. Matching is by exact code; language families are not used (a React skill does not cover a Vue job).

12. **Rule 1, built on:** if the job has main requirements and none of them is among your main technologies, fail: "built on Java, Spring; your main stack is TypeScript, Python". A main group counts as one unit, covered when `min` of its members are your main technologies. An uncoded main technology never matches. A job with no main requirement skips rule 1 (owner, 2026-12-12).
13. **Rule 2, languages:** if a `main` or `must` requirement (or unit) whose members are all languages (`isLanguage`) is not covered by your technologies, fail: "requires Java, which is not in your skills". A group "Java or TypeScript" passes when you have either.
14. **Otherwise pass.** The check lists every other uncovered `main` or `must` unit as missing, uncoded ones included: "Missing: Twilio TaskRouter, Kafka". Nice-to-haves are listed (covered and not) for display only.
15. **Nothing to compare:** a job with no requirement at all is `unknown`, which `decide` turns into review as today, and into a sure reject when the position is also unknown (owner, 2026-12-12: keep review). A job whose requirements are all `nice` is the same.
16. **Unsure:** a fail is unsure when the fact is unsure, or when a requirement that decided it is unsure; a pass is unsure when the fact is unsure. As today an unsure fail sends the match to review.
17. `MIN_STACK_SCORE`, the score and `job_matches.stackScore` go away. `job_matches` gains `stackMissing` (smallint, the number of missing `main`/`must` units; null when not a pass or before this change). `MATCHER_VERSION` is bumped.
18. Old (v4) readings are matched by the same rules, ignoring `importance`, `domain` and `years`. No translation is needed.

### Display and ranking

19. Matches sorts qualified rows by `locationTier`, then `stackMissing` (fewest first, nulls last), then date, in the list SQL functions the location spec changes.
20. A card shows "Missing: X, Y" (at most three names, then "+n") when anything is missing; the detail view shows built-on, missing and nice-to-have lists in place of "Coverage 0.71". The posts page drops "Stack 0.71" the same way.
21. Webhook payloads replace `stackScore` with `stackMissing` and a `missing` list of labels (my call; the only consumers are the users' own webhooks).
22. **Automatic emails** (owner, 2026-12-12): `email_send_fit` (and the hand-send fit that shares it) returns `lead_stack_uncovered` unless the stack check passes **and** every main unit of the job is covered by your technologies; missing `must` units are allowed. A job with no main requirement needs only the pass. The check's `detail` carries the main units and whether each is covered (replacing `units`, `importance` and `mastery`), and the SQL reads that.

## The owner's cases (tests)

Each is a matcher test on the new reading, and the reading itself is a golden case. Profile: owner's fullstack (main TypeScript, Node.js, React, Next.js, NestJS, React Native, Python, FastAPI).

| Job                                                                    | Reading                                                    | Outcome                                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| Twilio Flex Solutions Engineer                                         | main Twilio Flex (uncoded); must JS, TS, React, TaskRouter | reject, rule 1                                                              |
| NetSuite Developer                                                     | main SuiteScript, NetSuite (uncoded); must JS, Node.js     | reject, rule 1                                                              |
| Java + React full stack                                                | main Java, React                                           | reject, rule 2 (Java)                                                       |
| "Mostly TypeScript, Java a plus"                                       | main TypeScript; nice Java                                 | qualified, nothing missing                                                  |
| Python/C#/TS/Java "Software Developer" with all four as separate mains | main ×4                                                    | reject, rule 2 (C#, Java)                                                   |
| TypeScript backend, Kafka required                                     | main TypeScript; must Kafka                                | qualified, Missing: Kafka                                                   |
| No technology listed                                                   | none                                                       | review                                                                      |
| Requirements but no main: must Python, Docker | — | teammate's ML profile (FastAPI, LangGraph, no Python): qualified, Missing: Docker, once `fastapi` implies `python`; rule 2 rejects before that |

## Approaches considered

- **A. Matching on today's readings now; the reading change rides location's PR 3 (chosen).** Stack PR 1 (vocabulary and profiles) and stack PR 2 (matcher and display) work on v4 readings; the prompt and schema change goes into the location spec's reading PR, which already bumps the schema to v5, turns the email switch off once, and is followed by one reprocess. Java-on-React rejects as soon as PR 2 deploys; Twilio and NetSuite only after the reprocess.
- **B. A separate stack reading PR after location's PR 3.** Cleaner PR boundaries, but a second schema bump, a second email re-key and a second reprocess.
- **C. Fold everything into location's PR 3.** One huge PR, and location waits for all the stack work.

## Shipping

Never stacked: each PR opens after the one before it merges.

1. **Location PR 1** (profile and searches), **location PR 2** (matching on translated readings, adds `locationTier`): as in the location spec.
2. **Stack PR 1, vocabulary and profiles.** `tech_tags.isLanguage` and the `implies` rows; `profile_skills` migration (drop three columns, add `isMain`, merge, seed); RPCs and grants that name the dropped columns; profile form and setup; search ranking, recipe bump. The old matcher keeps running: it reads mastery as 10 for every skill until PR 2 (my call, so no interim break). After merge: `db:regenerate`, then the owner corrects each profile's main stack.
3. **Stack PR 2, matcher and display.** Needs `locationTier` (after location PR 2). Rules 1–2, `stackMissing`, the sort, cards, detail, posts page, webhooks, README "Tech stack". `MATCHER_VERSION` bump re-decides everything on v4 readings.
4. **Location PR 3, reading (shared).** Schema v5 also drops `importance`, `domain` and `years`, and both prompts (`system.prompt.ts`, `post-system.prompt.ts`) teach the new `main` (decision 1). `stackIssues` loses the band and years checks; duplicates key on technology only. "1 to 3 main" is taught by the prompt, not enforced by a retry (my call: a retry check costs calls and moves the golden bars). The stack golden cases (table above) join both golden sets, and the bars must hold (`processor:eval`, listings and `--posts`).
5. **One reprocess after location PR 3.** The location spec says "no reprocessing" (its decision 11); this spec adds one, which also gives location its listing hints on recent jobs. Owner, 2026-12-12: `db:reprocess` of the open, in-scope jobs processed in the last 5 days (about 2,000 on dev on 12-12, at 0.012–0.02 USD each, so about 25–40 USD of subscription capacity). This needs a `--since` (or `--days`) flag on `db:reprocess`, which the location PR 3 builder adds. Then the owner re-keys `EMAIL_SENDING_KEY` once.

The location spec and plan must be updated to carry step 4's stack part and step 5; whoever builds location PR 3 is told.

## Rollout checks

- After stack PR 1: each owner profile shows the seeded main stack; the owner corrects it; searches regenerate with the same count as before.
- After stack PR 2: the 39 stack dismissals from the last 30 days re-decided: how many now reject and by which rule (Java/.NET/PHP ones should); `db:match-shares` review share for stack not above today's.
- After the reprocess: the Twilio Flex and NetSuite jobs reject by rule 1; spot-check 20 recent readings for a sensible `main` (1–3 entries, platforms as main); `db:vocab techTags list` for new uncoded technologies worth approving.

## Left to the builder

- Exact column names (`isMain`, `isLanguage`, `stackMissing`), reason wording beyond the examples, and web copy within `apps/web/DESIGN.md`.
- The exact `isLanguage` and `implies` rows.
- How the profile RPCs change to drop the three columns.
