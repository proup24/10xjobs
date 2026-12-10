# Why not emailed: one reason, named, and an arrangement badge that shows every option

Status: built 2026-12-09 (branch feat/post-why-not-emailed). Small change. Piece 2 of the owner's "post roles stuck in limbo" work
(piece 1: `2026-12-09-held-copies-design.md`; piece 3: roadmap phase 3 slice 21). Build only from
`main` after piece 1 merges: both edit `email-reason.ts` and the post rows. Not a stacked PR.

## Why

The owner was matched to post roles and could not tell from the page why they were not emailed,
or what the post offered:

- **Role `01a255bf-d64a…`** ("Remote Software Engineer", BHG Financial, "Remote, Florida"). The
  qualified profile's location passed (remote, US, marked unsure); the email was held because the
  lead technologies C# and .NET (importance 9) are not in the profile. The row said "its main
  technology isn't in your skills", but the detail's "Why it matched" showed **Stack ✓** and
  **Location (unsure)**, and nothing named C# or .NET. The owner read it as a location doubt.
- **Role `01a2558c-ecf5…`**: the post says "Work Arrangement: Onsite / Remote". The openings were
  extracted correctly as `[onsite, remote]` and the matcher decided on both (no place given, so
  "may fit"; held by the send fit as `location_unconfirmed`). But the extractor's single
  `arrangement` fact is the least flexible option by design (`onsite`), and the badge
  (`arrangementLine`) shows that fact first, so the row said **Onsite**.

The rules were right in both cases (owner, 2026-12-09: "no rule change"; the profile is open to
onsite and hybrid in Morocco only, as intended). The page was not: it must say the same thing
everywhere, and name the thing.

## Goals

1. **Arrangement shows every option the post offers**: "Onsite or remote", on every row and detail
   (posts and listings: `arrangementLine` is shared).
2. **One reason, named**, for a post role held by the send fit: "Not emailed automatically: C# and
   .NET aren't in your skills".
3. **The detail agrees with the reason**: "Why it matched" marks the check that held the email as
   not passing for sending, never a plain ✓.

## Non-goals

- No rule change: matching, the send fit (`email_send_fit`) and its order stay as they are.
- No US states: places stay worldwide, region, country or city (owner: "keep US, no states for
  now"). Where a state would change a decision belongs to roadmap slice 18.
- No database or engine change; no migration; nothing to re-run.
- Nothing piece 1 covers (`covered`, the Held badge, Send anyway warnings), and nothing in
  `match_list_page` / `match_list_counts` (another agent's work).

## Approaches

- **A. The page derives the named reason from the stored checks (chosen by the owner).** A pure
  web function mirrors `email_send_fit` over a match's `checks` and returns the blocking check and
  what to name. Every place that words it uses it. No migration, no overlap with piece 1's SQL.
  Cost: the rule lives in SQL and TypeScript; a shared-cases test keeps them in step.
- **B. The engine returns the reason with its details** from `post_email_block`. One copy of the
  rule, but a migration in the functions piece 1 rewrites. Rejected for that.
- **C. Name the technology in the detail only.** Smallest, but the row and the detail would still
  word it differently. Rejected: that mismatch is the problem.

## Design

### Arrangement

`arrangementLine(facts)` (`apps/web/src/lib/matches/facts.ts`) returns the distinct arrangements
of the openings, `unstated` left out, in the order remote, hybrid, onsite, joined with " or "
("Remote or onsite"; first word capitalised, the rest lower case). Only when no opening states one
does it fall back to the top-level `arrangement` fact. The top-level fact is then shown nowhere.
The detail's Arrangement line uses the same words. (Order and joiner: Claude's call.)

### The named reason

A new pure function in `apps/web/src/lib/posts/email-reason.ts`, `sendFitDetail(checks,
reviewedRule)`, mirrors `email_send_fit` and returns `null` when the match fits, else:

- `{ code: 'lead_stack_uncovered', missing: [units] }`: the top-importance units with no mastery
  (all of them when tied), whether the stack check passed or not; empty when there are no units
  (one rule; Claude's call in the plan).
- `{ code: 'location_unconfirmed', why: 'no_place' | 'other' }`: `no_place` when no opening of the
  location check's detail has a place.

Words (technology names through the detail's existing tech labels, joined "C# and .NET",
"A, B and C"):

- stack: "Not emailed automatically: C# and .NET aren't in your skills" (one: "isn't"); empty
  `missing`: today's "its main technology isn't in your skills".
- location, `no_place`: "Not emailed automatically: the post doesn't say where the job is";
  `other`: today's "the location isn't confirmed for you".

Where they show:

- **Detail** (How to apply, `post-section.tsx`): the named words, for the email's profile (the
  role's first qualified row, or one moved from review to Matches). "Why it matched" marks each
  shown profile's own blocker: when the code is a fit code no qualified profile fits, so every one
  has one.
- **Row** (`post-row.tsx`): keeps today's code words. The list page does not load checks (only
  the Disqualified list reads full details, which include the description), so naming them on
  rows would need a SQL change; the row's words already name the same check as the detail.
  (Claude's call; the owner can ask for named rows, which needs a lean checks read.)
- A settled skipped row with a fit reason (`email_settled`) words the same way from the match's
  checks.

### "Why it matched" agrees

In the detail's check list (`match-detail.tsx`, `checkLines`), when the shown row is a post role
whose email is held by the send fit, the blocking check gets the not-passing mark (the existing
"Unknown" icon style, label "Held the email") and its line reads the named reason instead of ✓.
Location's "(unsure)" on a passing check stays as it is.

### Keeping SQL and TypeScript in step

One fixture file of `checks` cases with the expected code (tie at top importance, `pass` with no
units, stack not `pass`, location `unknown`, reviewed rule waiving each). The web spec runs
`sendFitDetail` over it; a Postgres spec (the database test setup) runs `email_send_fit` over the
same file. Where the Postgres spec lives: builder's call.

## Checks after deploy (dev)

1. Role `01a255bf-d64a…`: detail says "C# and .NET aren't in your skills" and Stack is marked as
   having held the email.
2. Role `01a2558c-ecf5…`: row and detail say "Remote or onsite"; detail says the post doesn't say
   where the job is.
3. A job-board listing with one arrangement reads as before.

## Left to the builder

- The exact label and icon for "held the email" within `components/ui` and `apps/web/DESIGN.md`.
- Where the shared fixture and the Postgres spec live.
