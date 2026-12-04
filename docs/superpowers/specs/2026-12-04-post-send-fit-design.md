# Post send fit: email a post role only when location and lead technology are known to fit

Status: approved 2026-12-04; order, review and hand-send gates settled 2026-12-04. Small change. Step 1 of 3 (see "Later steps").

## Why

A post role is emailed automatically from the user's Gmail as soon as it is `qualified`. For
listings, `qualified` is a reasonable bar: LinkedIn gives every listing a place, and the user
applies by hand. For posts it is not: a post states few facts, a fact it does not state is
`unknown`, and an `unknown` never rejects. So "qualified" on a post often means "nothing failed"
rather than "it fits", and the result is an email, not a row to look at.

Evidence, owner's account, 7 days to 2026-12-04 (97 automatic emails sent):

- Location: only 28 of 97 passed. 69 were `unknown`, almost all a bare "Remote" with no place
  (55) or no location at all (13). A word search of those 69 texts found India hints in 12
  (+91 phone, "immediate joiner", interview in Pune), US hints in 23 (W2, C2C, "Non-H1B only",
  US time zones), and "anywhere" in 2. One was "Remote / Bengaluru (Hybrid)": the hybrid
  opening failed, the placeless remote one was `unknown`, and the best opening wins.
- Stack: the stack check fails only when no main technology is covered or the score is under
  0.4, so "Java Full Stack Developer" passed at 0.449 on React, JavaScript and SQL, and
  "AEM Full Stack Developer" at 0.61 on JavaScript and REST. 23 of 97 had their top technology
  uncovered.
- Qualified post roles over the same 7 days: 226 of 452 had an `unknown` location; listings: 1
  of 668.

The anti-goal this hits: emailing a recruiter about a role the user cannot take.

The daily cap (50 per rolling 24 hours) was reached by two bursts of backlog (00:01–00:12 and
16:15–16:41 UTC on 12-04). Lower volume from this change addresses that without a new limit.

## Goal

An automatic email goes out only when the role is `qualified` **and**, for the profile the email
uses:

1. **Location passes**: the matcher's `location` check outcome is `pass` (not `unknown`).
2. **The lead technology is covered**: the `stack` check outcome is `pass`, and every `main` or
   `must` unit with the highest `importance` in `checks[stack].detail.units` is in
   `detail.covered`.

Measured on the 97 sends: 25 would have gone (26%).

## What this supersedes

The posts qualify spec (2026-11-25) chose "same as listings" for unknown facts on a post: the
owner rejected both a stricter matcher for posts and a stricter send ("never auto-email an
unverified match"), so as not to miss posts. This spec keeps the first part (matching stays the
same as listings) and reverses the second for sending: a stricter send, though on the location
and stack checks rather than the `unverified` flag (which since 2026-11-26 ignores `unknown`
checks, so it could not catch a bare "Remote"). The reason is a week of sending: about 70% of
automatic emails went with an unconfirmed location, including roles in India and US-only roles,
which is the anti-goal of emailing recruiters about roles the user cannot take. Missed posts are
limited by keeping every held-back role on the Posts page, emailable by hand.

## Non-goals

- No change to matching. `qualified`, `review`, `rejected` and the Posts and Matches pages stay as
  they are; the job board is untouched.
- No seniority requirement (it would cut 25 to 9; most posts don't state it, and a stated
  mismatch already rejects).
- No new volume or burst limit; the daily cap stays the only one.
- No extraction change (step 3) and no residence-based location rule (step 2).

## Approaches

1. **Read the stored checks in `post_email_block` (chosen).** The SQL rules already decide every
   email; add one rule reading the match row's `checks` jsonb. Immediate (no rematch), one place
   for every send rule, and the invariants test it with the rest. Cost: SQL depends on the shape
   of `checks` (`rule`, `outcome`, `detail.units[].importance`, `detail.units[].mastery`); a test pins it.
2. Compute a `sendFit` field in the matcher (TypeScript, pure, unit tested) and store it on
   `job_matches`. Cleaner logic, but needs a column, a `MATCHER_VERSION` bump, and a hold for
   rows not yet re-decided, so it is not immediate.
3. Make `qualified` itself stricter for post roles. Rejected: it hides roles from the Posts page
   that the user may still want to email by hand, and mixes "worth seeing" with "worth sending".

Owner handed over the how; approach 1 is the call.

## Design

- **Two new codes** from `post_email_block`, never holds (not in `email_block_is_hold`, not in
  `EMAIL_HOLD_CODES`):
  - `location_unconfirmed`: the location check is not `pass`.
  - `lead_stack_uncovered`: the stack check is not `pass`, or a top-importance unit of
    `checks[stack].detail.units` (those are exactly the main and must units) has `mastery` null
    (uncovered). Ties: every unit sharing the highest importance must be covered. A `pass` with no
    `units` array is uncovered.
    Location is checked first when both apply.
- **A review the user settled counts for its rule only** (owner, 2026-12-04): when the match is
  `review` and the user's live review choice is `qualified` (the choice `email_profile_for`
  already reads), the reviewed rule (`reviewRule`) counts as passing: `location` waives the
  location test, `stack` waives the whole stack test (lead technology included; this is also how
  an `unknown` stack, which the matcher sends to review, can reach sending). The other rule is
  still tested.
- **Where in the order** (owner, 2026-12-04): right after `email_settled`, before `webhook_sent`.
  Every "never" code that already explains itself (not sure, not qualified, no email, rescued,
  decided, blocked author or address, post emailed or held, own email settled) wins, so a decided,
  blocked or held role never shows the fit wording or a hand send that would be refused. The codes
  after them (`webhook_sent`, `not_switched_on`, `too_old`, `old_extraction`, `same_role`, the
  holds) still apply to a role that fits. A role first seen before the user switched sending on
  now shows the fit wording (and the hand send) instead of "Seen before sending was switched on".
- **Which profile:** `email_profile_for` prefers, among the qualified profiles that may act, those
  that pass both tests, then keeps today's order (`profileOrder`, `createdAt`, `id`). So a role
  that fits the AI profile but not the fullstack one is emailed with the AI profile. When none
  passes, the code comes from the first-ranked qualified profile. One SQL function computes the
  profile and its fit, so every caller of `email_profile_for` (draft, claim, settle webhook) and
  `post_email_block` see the same profile.
- **Rows already pending at deploy:** the settle sweep and the claim re-run `post_email_block`; a
  new code is not a hold, so the row is `skipped` with that reason (and settles its `not_emailed`
  webhook, like any other skip). From then on that role's code is `email_settled`; the page words
  a skipped row by its stored reason, so it still shows the fit wording below.
- **Hand send:** a fit-blocked role can be emailed by hand from the Posts page, the same way as a
  rescued role (same address, title and profile choice, same preview, same 30-second undo, same
  limits through `email_hand_block`), without a rescue. Today a live rescue gates the hand send in
  three places, and each accepts a fit-blocked role too:
  - `email_hand_options` and `email_hand_send`: rescued, rescuable (options only, as today), or
    **fit-blocked**: `email_profile_for` finds a qualified profile and that profile fails the fit.
    This is decided on its own, not from `post_email_block`'s code, so a role skipped at deploy
    (code `email_settled`) can still be sent by hand. The other refusals stay where they are
    (`email_hand_send`: post emailed or held; `email_hand_block`: blocked author or address, a
    decision, the limits).
  - `email_claim`, a hand row: still rescued, or still qualified (`email_profile_for` not null).
    Otherwise it is skipped: `not_rescued` (as today) when the user has an undone rescue of the
    role, else a new hand skip code `not_qualified`, worded "Not sent: it is no longer a match".
  - The Posts page offers "Email by hand" on an open role in Matches when its code is a fit code,
    or `email_settled` with its own skipped row's reason a fit code, and it has no pending or sent
    hand email. It opens the rescue dialog's email part alone (no note, no rescue).
- **Words on the Posts page** (`emailReasonText`):
  - `location_unconfirmed`: "Not emailed automatically: the location isn't confirmed for you"
  - `lead_stack_uncovered`: "Not emailed automatically: its main technology isn't in your skills"
  - `email_settled` with a skipped row whose reason is one of these: the same words.
- **`db:analyze` / `db:match-shares`:** no change required; the codes show in `email_sends.reason`
  for skipped rows only.

## Checks after deploy (dev)

1. The pending row for "AI/ML Engineer" (DGN, Remote / Bengaluru) type of role is skipped
   `location_unconfirmed`; a Java Full Stack role shows `lead_stack_uncovered` on the Posts page.
2. Over the next 7 days, automatic sends are roughly a quarter of the previous week's 97, and no
   sent email has a non-`pass` location or an uncovered top technology (query on
   `email_sends` joined to `job_matches.checks`).
3. A blocked role can be emailed by hand from the Posts page, including one skipped at deploy.

## Left to the builder

- The exact SQL, within the rules above.
- Invariant names and the migration, following the `no_mail_server` migration's pattern (same
  contract hash, one `rawSql`, an invariant in `refs/db.json`, `database.types.ts` regenerated).

## Later steps (separate specs)

2. **Where the user can work from** (both channels): a remote job's place must contain the user's
   residence (Morocco: MA, North Africa, MENA, EMEA, Africa, worldwide), not merely overlap a
   wanted place; a "remote international" tier; use `engagement` (contractor, B2B, C2C, EOR),
   which is extracted and on the profile but read by no rule. On the owner's 668 qualified
   listings, 68 (10%) have a remote place containing Morocco; all 668 passed work authorization
   only because none stated a requirement.
3. **Post location inference:** extraction records an implied place with its evidence (phone code,
   W2/C2C, "X-based preferred", "Remote / City (Hybrid)") instead of a bare "remote".
