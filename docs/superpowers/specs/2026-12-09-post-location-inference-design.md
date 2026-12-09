# Post location inference (phase 3 slice 21)

Date: 2026-12-09. Piece 3 of the "post roles stuck in limbo" work (pieces: 1 held copies, `2026-12-09-held-copies-design.md`; 2 Posts page words, another session; 3 this). Roadmap: `docs/roadmap/phase-3-find-quality/21-post-location-inference.md`.

## Why

A LinkedIn post has no LinkedIn place, so its location comes only from the text, and posts often leave it implied. A post role with no place gets a location check of `unknown`; the send fit (`location_unconfirmed`, slice 17) then never emails it, and it hangs in Matches. On dev, 505 posts (538 roles) in 14 days were held this way. Many of them carry a clue a human reader trusts (pay in ₹ LPA, an in-person interview in Pune, "Outside IR35"), so a role clearly outside the user's places hangs instead of being rejected, and a role that states a US work status ("Work Authorization: OPT") passes the work-authorization check because nothing was recorded.

Anti-goals this serves: applying to the wrong jobs (and spamming recruiters with them), and limbo rows that hide both. The opposite anti-goal also binds: missing the right jobs through over-eager rejection. So only clues the owner trusts may decide; everything else at most hints.

## Decided by the owner (2026-12-09, from a labelled test of 60 held posts)

Do not reopen these.

- **Strong clues set the job's place**, so a job outside the user's places is rejected. The clues: an in-person interview city ("Interview Location: Pune, all rounds in person"); pay in a local currency (PKR, ₹, LPA, LPM); LPA wording (India); "Outside IR35" / "Inside IR35" (UK); a 401k benefit (US). A line naming a time zone ("UAE timings (GST)") sets a **time zone**, not a place. The owner confirmed every sampled reject was right.
- **A clearly stated US work status sets a requirement**: "Work Authorization: OPT", "Visa: USC/GC/H1B", "US citizens only", "Non-H1B only".
- **Hashtags are a hint only, never deciding**: country tags (#IndiaHiring, #PuneJobs, #egyptjobs) and US staffing blocks (#c2c #usc #greencard #w2). There is no "US staffing" category: a post is judged by what it states, because 10xjobs is open source and other users may want US remote roles.
- **Ignored**: mailbox domains (`.in`, `.pk`), phone numbers (+91), the agency's own country, a "Company: X (India)" line (0 of 60).
- Measured on the 60: 11 had US staffing tags (1 stated a status), 8 strong clues, 5 country hashtags, 19 weak clues, 17 nothing. Most "Remote"-only posts are expected to stay unknown.

Correction (owner, 2026-12-09, after merge): notice-period wording ("immediate joiners", "notice period of 30 days") is **not** a region clue and sets no place. The owner never approved it; it was struck from the clues above and from the prompt. "CTC" on its own was struck the same day: Gulf and UK posts use it too.

Correction (owner, 2026-12-09, revision D3): decision 2 is reversed; hashtags set nothing and `placeHint` is removed. See the [revision spec](2026-12-09-post-location-inference-revision.md).

Decided in this brainstorm:

1. **An inferred place is marked as inferred** (owner chose B over "store it like a stated place"): a new `placeStrictness` value `implied`. The matcher treats it as a stated location line (a `label`): a sure reject outside the user's places, a pass inside them (decision 5), with a reason that says it was implied and quotes the clue. Rejections must carry a reason so wrong ones can be found (CLAUDE.md), and an inference is the likeliest wrong one.
2. **Hashtag hints are stored** (owner chose A over "not stored"): a separate role-level `placeHint` field that no matcher, list, email or derivation reads, so a later page change (piece 2 or after) can show "Probably India: #IndiaHiring" and a report can count how often a hint and the outcome agree. Hints never go into an opening's `places`: about 25 places in the code read those (lists, typed columns, the match detail page, `deriveFromNoSponsorship`).
3. **A placeless remote opening borrows its sibling's country** (owner chose A), as `implied`, only when both openings come from one line or one quote: "Remote / Bengaluru (Hybrid)" gives `{ ["remote"], [country IN], implied }` and `{ ["hybrid"], [city Bengaluru, IN], label }`. Two separate statements ("Bengaluru office ... We also hire remote") stay as they are.
4. **Work status maps onto the existing schema**, no new kind: a list of accepted US statuses ("OPT", "USC/GC/H1B", "GC/EAD", "H1B transfer ok") gives `{ kind: "work-permit", place: "US" }`; "US citizens only" keeps `{ citizenship, US }` (already in the prompt); "Non-H1B only" / "No H1B" gives `{ work-permit, US }` and `sponsorship: "no"`. A hashtag block is not a statement. A clearly stated status is recorded `sure` (_my call_: an unsure fact makes a failure `review`, the limbo this slice clears; role `01a23224-…` today has `requirements: []` and `confidence: "unsure"`).
5. **An implied place counts both ways** (owner chose A over "implied can only reject"): when it overlaps the user's places the location check passes, so the role can be emailed automatically like any other. Reason: the owner trusts these clues enough to reject on them; a wrong send and a wrong reject cost about the same, and the rollout checks list the sends.
6. **Reprocess goes forward only** (owner chose A over a one-off flag past the 7-day scope): `db:reprocess` reaches only posts first seen in the last 7 days (`postScopeSql`, every selector including `--job`); older held roles stay as they are until they leave the 30-day match window or the user dismisses them. No new reprocess code.

## Approaches considered

1. **Prompt only (chosen).** The post prompt lists the strong clues and when to write `implied`, `placeHint`, a borrowed country and the work statuses; the schema gains the value and the field; the matcher gains the reason wording. The model alone judges what is a strong clue, and the golden post set measures it. Least code. Risk: an over-read (a +91 phone, a `.in` mailbox) becomes a sure reject, caught only by the golden set and later reports.
2. **Prompt plus a code guard.** As 1, plus a post-extraction check that keeps an `implied` place only when its quote matches a known clue pattern (currency, LPA/CTC, notice period, IR35, 401k, interview + city, a shared stated line), else demotes it to `placeHint`. Safer against over-rejection, at the cost of a pattern list to maintain. Not chosen: the owner preferred prompt only.
3. **Code rules without the model.** Regexes set the place. Dropped: cannot tell an interview city from a company-history city, and the owner wanted the prompt-and-golden-set path.

## Design

### Prompt (`apps/xjobs/src/modules/processor/prompts/post-system.prompt.ts`)

The post head today says "Nothing is guessed, inferred from a name or a domain, or composed." Keep that rule and add one named exception, a new section "Where a post's role is, when it does not say" (wording is the builder's; the content is fixed):

- When an opening states no place, these clues in the post set it, as `placeStrictness: "implied"`, the clue's own words as the opening's `quote`, `confidence: "sure"`:
  - an in-person interview or work city ("Interview Location: Pune, all rounds in person") → that city;
  - pay in a local currency or local pay terms (PKR, ₹, INR, LPA, LPM) → that country;
  - "Outside IR35" / "Inside IR35" → GB;
  - a 401k benefit → US.
- A line naming a time zone and no place ("UAE timings (GST)", "US shift overlap", "EST hours") fills the opening's `timezones` (existing rules) and gives no place.
- A placeless opening whose quote is shared with a placed opening from the same line takes that opening's country, `implied`.
- A stated place always wins: `implied` is only for an opening that would otherwise have no place. One clue sets the opening's places; two clues naming different countries set none (stay `unstated`, both go in `placeHint`). _(My call: conflicting clues are not a clue a reader trusts. Likewise "Inside IR35" next to the owner's "Outside IR35".)_
- Never a place, not even a hint: email or website domains, phone numbers, the author's or agency's country or headline, a "Company: X (Country)" line.
- Hashtags naming a country or city (#IndiaHiring, #PuneJobs, #egyptjobs) go in the role's `placeHint` only. US staffing tags (#c2c #w2 #usc #greencard #h1b) go in `placeHint` as US. They never set an opening's place, a requirement, or `sponsorship`.

The listing prompt (`system.prompt.ts`, shared by both) gains, in its "Work authorization" section, the US status rules of decision 4, since they read the same in a listing. `implied` is taught only in the post head; the listing prompt's `placeStrictness` list is unchanged.

### Schema (`apps/xjobs/src/modules/processor/schema/`)

- `PLACE_STRICTNESS` gains `implied` (shared enum). The invariant "`unstated` exactly when places is empty" holds: `implied` always has places.
- Listing extractions must never carry `implied`: the listing extraction validation rejects it (a listing has a LinkedIn or ATS place; this slice changes no listing behaviour). _(Builder's call, marked: where that check lives.)_
- Each post role gains `placeHint: { places: Place[], quote: string } | null` (same place shape as openings; `null` when no hashtag hint). It sits next to `employer` / `authorRelation` / `howToApply` in `post-extraction.ts`, not in the listing facts.
- Old extractions stay valid: `implied` is a new enum member, and `placeHint` must parse as `null` when absent on stored documents. Post roles' `facts` are validated with the same `extractionDocumentSchema` as listings and both model outputs come from `buildModelOutput`, so the listing-side refusal of `implied` must key on the document being a listing, not on the schema.
- `placeHint` is on the post document, which has its own `POST_SCHEMA_VERSION = 1` (it feeds the post reuse key and the email gate). _(My call: do not bump it either; read a missing `placeHint` as `null`.)_ _(My call, for the builder to confirm: keep the change additive and do **not** bump `EXTRACTION_SCHEMA_VERSION`, because `matchable()` in `matcher.repository.ts` matches only current-schema extractions, so a bump would stop every listing and role from matching until reprocessed. If the builder finds a bump unavoidable, the rollout must reprocess everything first; raise it before building.)_

### Facts and matcher

- `facts/schema/facts.ts` and `facts/rules/combine.ts` carry `implied` through like `label`; bump `FACTS_VERSION`. `placeHint` is not a job fact; it stays on the post role's extraction (wherever the Posts page reads role data from, for later).
- `matcher/rules/location.ts`: `implied` behaves as `label` in every check (overlap, mention handling, residence: `implied` is not a `limit`, so slice 18's residence question is untouched). The reason names the inference: for a failing or passing implied opening, the job text reads e.g. `job location (India, implied by "₹12-18 LPA")`. Exact wording is the builder's; it must contain "implied" and the quote.
- `deriveFromNoSponsorship` treats `implied` like `label` (a no-sponsorship post with an implied India derives `work-permit IN`). Accepted: the owner trusts these clues.
- Bump `MATCHER_VERSION`.

### Golden post set (`apps/xjobs/src/modules/processor/golden/posts/`)

- `GoldenFacts` gains what is scored here: `placeStrictness` `implied` in openings (already scored as a string), `timezones` if not yet scored, `workAuthorization` requirements, and a role-level `placeHint`. _(Builder's call: the smallest scoring change that makes each new rule a scored miss.)_
- Add cases from the 60 labelled posts and the limbo notes (raw item ids from dev, as other cases are imported), at least one per rule: each strong clue, the time-zone line, the shared-quote borrow, each US status form (including role `01a23224-fc0e-7665-945b-bf2e64f19211`, "Work Authorization: OPT"), a country hashtag (hint only), a US staffing tag block with no statement (hint only, no requirement), and the ignored clues (+91 phone, `.in` mailbox, "Company: X (India)") that must stay `unstated` with no hint. Labels are drafted, then reviewed by the owner (cases count only once reviewed, as today).
- The existing bars (`wrongSends 0`, `contactEmailExact 1`, `hiringKept 0.95`) must still pass. New fact scores are reported, not new bars.
- Running `processor:eval -- --posts` costs about $3: **ask the owner before each run**. `--case` runs on the new cases are cheaper and also need a yes.

### The email gate

`EMAIL_SENDING_KEY` is built from `postKeyPromptHash()`, which covers the post head and the listing prompt; this slice changes both. So automatic sending turns off on dev at deploy and stays off until a full passing `processor:eval -- --posts` (about $3) prints the new key and the owner sets it on the hosted engine. _(My call:)_ the full eval is a required step before merge, run only after the owner says yes; its bars (`wrongSends`, `contactEmailExact`, `hiringKept`) count reviewed cases only, as today, so new unreviewed cases cannot block it. The PR body names the key update as a rollout step.

### Rollout on dev

After merge and deploy, with the new `EMAIL_SENDING_KEY` set: `db:reprocess` of the post roles held `location_unconfirmed` whose post was first seen in the last 7 days (decision 6). `--matched` does not reach them (`markPending` tests `job_matches` on the `post` job, and matches belong to `post_role` jobs); the builder picks the existing selector that does (`--job` per post id from a SQL list, or `--null-status`/`--all-in-scope` limited to posts), without re-running listings. The version bumps' sweep re-decides the rest. Checks, by SQL on `10xjobs-dev`:

1. Of the post roles held `location_unconfirmed` before reprocess, how many now have a place (implied) or time zone, and how many were rejected on location; compare with the 60-sample rates (8 of 60 strong, so roughly 10–15%).
2. Every new location reject on an `implied` opening: list the quotes; the owner reads them for wrong rejections.
3. A post first seen after deploy that states a US status ("Work Authorization: …", "Visa: USC/GC…") has `work-permit US`, `sure`, and is rejected (not review) for a profile without US authorization. (Role `01a23224-…` is past the 7-day scope; it is a golden case instead.)
4. Every new automatic email whose location passed on an `implied` opening: list them; the owner reads them for wrong sends.
5. `placeHint` is filled on hashtag posts and read by nothing.

## Non-goals

- Slice 18 (remote in the US versus remote for US companies from anywhere; residence versus legal work places).
- The Posts page words (piece 2), including showing `placeHint`.
- Listings: no change to listing extraction, places or matching, apart from the US status prompt lines.
- A code guard on clues (approach 2), and any "US staffing" category.

## Left to the builder

- Prompt wording and examples, within the rules above.
- Where the listing-side refusal of `implied` lives.
- The golden scoring change and case import mechanics.
- The reprocess selector, within decision 6.
- Confirming the no-bump schema plan, or raising it.
