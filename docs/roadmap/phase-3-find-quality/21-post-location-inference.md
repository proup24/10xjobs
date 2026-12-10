# 21: Post location inference

Found 2026-12-04 on `10xjobs-dev`.

Status: building. Spec: `docs/superpowers/specs/2026-12-09-post-location-inference-design.md`. PR: [#232](https://github.com/proup24/10xjobs/pull/232); revision PR: [#238](https://github.com/proup24/10xjobs/pull/238).

## Problem

A post has no LinkedIn place, so its location comes only from the text, and posts often leave it implied. 43% of post role openings have no place (listings: 0%); 28% are "remote" with no place.

Cases seen in the week to 12-04:

- Bare "Remote" from an agency whose country is implied: +91 phone, "immediate joiner", "notice period", LPA, interview in Pune (India); W2, C2C, 1099, "Non-H1B only", US time zones (US).
- "Remote / Bengaluru (Hybrid)", "Bengaluru-based preferred": extracted as a placeless remote opening plus a hybrid Bengaluru one; the best opening wins, so it qualified.
- A time zone with no place ("US shift overlap").

## Open questions (as first written; decided in the spec, see Decisions below)

- Record an inferred place with its evidence and a lower confidence, or a new strictness value?
- Should a placeless remote opening sharing a quote with a placed one take that country?
- How does an inferred place interact with slice 18's residence rule?

## Suggested path

Prompt and golden set first (post set), then a matcher change if a new field is needed, then `db:reprocess`.

## Decisions

The owner's decisions, as the spec states them under ["Decided by the owner"](../../superpowers/specs/2026-12-09-post-location-inference-design.md#decided-by-the-owner-2026-12-09-from-a-labelled-test-of-60-held-posts), in its list "Decided in this brainstorm":

1. An inferred place is marked: a new `placeStrictness` value `implied` (posts only). The matcher treats it like a stated location line (`label`) and its reason says the place was implied and quotes the clue. Only strong clues set it (in-person interview city, PKR, ₹/INR/LPA/LPM, IR35, 401k). Notice-period wording and "CTC" are not clues: the owner struck them on 12-09 after the merge. A time-zone line gives time zones only. A line asking for a country's hours takes its span (US: -8..-5). A stated place always wins, and conflicting clues give no place.
2. Reversed (owner, 2026-12-09, [revision spec](../../superpowers/specs/2026-12-09-post-location-inference-revision.md) D3): hashtags set nothing for location and `placeHint` is removed. They still count for the verdict. (First read: hashtag hints stored in a role-level `placeHint` that nothing reads.)
3. A placeless remote opening takes its placed sibling's country, as `implied`, only when both openings come from one line or one quote ("Remote / Bengaluru (Hybrid)"). Separate statements borrow nothing.
4. Work status maps onto the existing schema. A stated list of accepted US statuses ("Work Authorization: OPT", "Visa: USC/GC/H1B", "GC/EAD", "H1B transfer") gives `work-permit US`. "Non-H1B only" or "No H1B" gives the same requirement plus `sponsorship: "no"`. A stated status is `sure`. Hashtags are not statements. (W2, C2C and 1099 were in the prompt already.)
5. An implied place counts both ways. Inside the user's places, the location check passes, so the role can be emailed automatically like any other.
6. Reprocessing goes forward only. `db:reprocess` reaches only posts first seen in the last 7 days. Older held roles stay as they are.

## What is left

- The case review is done: the owner ruled golden post cases 150-165 and the revision applied the rulings.
- The paid post eval (`pnpm --filter @xjobs/xjobs processor:eval -- --posts`, about $3). It prints the new `EMAIL_SENDING_KEY`; sending is off on dev from deploy until the owner sets it on the hosted engine.
- Rollout on dev after merge and deploy (remote commands need `XJOBS_ALLOW_REMOTE_DB=1`):
  1. The owner sets the printed `EMAIL_SENDING_KEY` on the hosted engine. Sending stays off on dev until then.
  2. `pnpm --filter @xjobs/xjobs db:renormalize` (`NORMALIZER_VERSION` 12), then `db:recheck-skips -- --dry-run` and `db:recheck-skips`.
  3. Reprocess the posts first seen in the last 7 days whose roles hold a location outcome other than `pass` (`db:reprocess -- --job <id>` per post id, from the same SQL as the #232 rollout), so hashtag-implied places and the old hints go.
  4. Check by SQL on `10xjobs-dev`: no new role's implied `quote` is hashtag words; every new post document lacks `placeHint`; posts with a "US ... hours/overlap" line carry -8..-5.
- Conflicting clues (two clues naming different countries) give no place. They stay unmeasured: no dev post has them, so the golden set has no case for them.
