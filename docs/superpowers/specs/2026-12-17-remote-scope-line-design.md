# Remote scope line: a stated place is a limit, OK-too only ranks

Date: 2026-12-17. Status: design, awaiting owner approval. Revises `2026-12-11-remote-location-tiers-design.md` (PRs #241, #242, #246) and touches what `2026-12-16-same-role-other-places-design.md` added to facts. Decisions marked _(owner)_ are the owner's from the 2026-12-17 interview; _(my call)_ marks calls made while writing.

## Why

The owner checked their Matches after the remote location tiers shipped and found labels that claim more than the posting says, and jobs qualified that are not open to them:

- **Codebase Inc, "AI Builder/- Sr.Full stack Developer"** (`01a27f7b-7e82-76d2-919e-6b5a7468efce`). The text says only "Remote" and "C2C or W2". Claude read the scope as `unstated`, correctly. Facts then made the LinkedIn location field ("United States") a `stated`, sure scope, so the card says "US only, the form may ask for work authorization", and a profile without US in "OK too" rejects it.
- **"Founding Engineer"** (`01a27f7d-d4a3-75da-9366-9994c4ce9112`). The text says "Remote, preferably US-based" and "US location is preferred but not mandatory". Claude read `unstated`. Facts again turned the listing field into "US only", with the quote "…preferred but not mandatory | Listing: United States".
- **Sanity, "Senior Growth Engineer, Acquisitions"** (`01a27f65-7062-771e-ae16-59cf0f715a16`). "Based in: Norway, UK, Ireland, US, or Canada", read correctly as `stated`. It qualifies for the owner (Morocco) as tier 3, "NO, GB, IE, US, CA only, …", because those countries are in the owner's "OK too" list. The owner cannot be hired there.
- **Qualio, "Full Stack Engineer (Remote Ireland)"** (`01a1e5bc-31dc-75e2-8b6f-59bfffeb807c`). Same as Sanity: a real limit, qualified through "OK too".

The previous design read "OK too" as "I accept the risk that the form asks for work authorization". The owner's meaning is different _(owner)_: **"I am open to remote jobs from companies in these places, when they don't limit who can apply."** A posting that names where the person must be ("Remote Ireland", "based in the US") limits who can apply, and if that place does not include where the user lives or can work, the job is not open to them, whatever "OK too" says.

On dev, the owner's two profiles, jobs first seen in the 7 days to 2026-12-17, qualified or review rows: about 650 are tier 3 from a scope the text states (154 of them one aggregator's "Remote (Latin America and South Africa)"), about 440 are tier 3 from the listing field only, about 110 are tier 3 from a clue.

Anti-goals this serves: applying to the wrong jobs (Sanity, Qualio), and labels that mislead (Codebase, Founding Engineer). The opposite anti-goal binds too: the listing field and soft clues must not reject.

## Decided by the owner

Do not reopen these.

1. **A stated limit decides.** When the title or text limits who can apply to a place ("Remote [place]", "Location: Remote – USA", "based in", "residing in", "must be", "only", "eligible countries", "open to candidates in"), the job passes only when that place includes where the user lives or can legally work (tier 1). Otherwise it is **rejected**, whatever the "OK too" list says.
2. **A city next to Remote is a limit** ("Chicago (remote)", "Location: Remote, Ludwigsburg, BW").
3. **The listing field is weak for remote, strong for hybrid and onsite.** On a remote opening, the LinkedIn or Indeed location field never becomes a scope: with nothing in the title or text, the job is tier 2, "Region not stated". For hybrid and onsite, the listing location stays the office place, as today.
4. **Soft clues never reject.** A clue (401(k), LPA, ₹, PKR, IR35, an in-person interview city, pay "across Spain", C2C or W2, and "[place] preferred") qualifies the job below tier 2, labelled **"Likely X"**. Preferences get no richer handling now; that is a later change.
5. **"OK too" drives searches and ranking only.** It keeps choosing which places are searched (unchanged), and within tier 2 a job whose company location or listing place is in an "OK too" place ranks first. It never qualifies or rejects.
6. **Labels are short and self-explanatory.** The card's location line already shows the listing's place, so labels don't repeat it, and the "the form may ask for work authorization" tail goes. Labels: none on tier 1; "Region not stated"; "Region unclear"; "Office not stated"; "May fit: X"; "Likely X".
7. **Golden set:** Codebase, Founding Engineer, Sanity and Qualio become golden listing cases.
8. **Approach A** (below): code first, then a smaller prompt change.
9. **Top sort = tier, then OK-too first within tier 2, then date.** The missing-stack count no longer orders Top. Recent stays date only.

## Approaches considered

- **A. Code first, then the prompt (chosen).** PR 1 changes facts, the matcher, labels and lists with no Claude call; every stored job is re-decided by the version-bump sweep within hours. PR 2 changes both prompts (preferences, new clues, two-country clues) and the golden sets, runs the eval and re-keys sending. Cost: until PR 2, an already-read "preferably US-based" stays tier 2 instead of "Likely US".
- **B. Everything in one change, then reread 7–14 days.** Everything consistent at once, but thousands of Claude calls, sending off longer, and the ~650 wrongly qualified rows stay live until the prompt and eval are done.
- **C. Matcher only.** Rejected: the listing-field scope is made in facts, so Codebase and Founding Engineer would stay wrong.

## Design

### Tiers after this change

| Tier | Meaning                                                                                                                                                                                                 | Outcome        | Card label                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------- |
| 1    | Open anywhere; a stated or hinted scope sharing a country with a work place; a hybrid or onsite office in the user's places                                                                             | pass           | none                                                                |
| 2    | Remote with no stated or hinted scope (the listing field and company location don't count); a scope place the index can't place; an office arrangement with no office place or a "maybe" office overlap | pass / unknown | Region not stated / Region unclear / Office not stated / May fit: X |
| 3    | A hinted scope (a clue) outside the work places, whether or not it is in "OK too" _(my call: one tier for every clue)_                                                                                  | pass           | Likely X                                                            |
| 4    | A stated scope outside the work places; office outside the user's places; time zones outside the profile's range                                                                                        | fail           | none (rejected)                                                     |

Tier 3 changes meaning: it was "stated or hinted in an OK-too place", it becomes "only a clue says where". Send fit is unchanged in code (tiers 1–2 with `pass`), so clue-only roles are still never emailed automatically and can be sent by hand _(my call)_. `libs/database/src/matches/send-fit.ts` and `email-reason.ts` read the reason text: the `region not recognised` prefix becomes `Region unclear` (no region name after it any more), and the `also_ok` hold reason and its web copy are renamed for a clue (for example `likely_elsewhere`, "Likely US, not sent automatically") _(my call)_. The webhook payload's `locationTier` doc comment and the webhooks README say the new meanings.

Work authorization is unchanged: only stated requirements decide.

### PR 1: facts, matcher, labels, lists (no Claude calls)

**Facts** (`facts/rules/combine.ts`; `FACTS_VERSION` 14 → 15):

- `combineOpenings`: a remote-only opening with an `unstated` scope keeps it `unstated`. The listing's places are no longer put into its scope. The same for the listing opening built when the description is silent (`silent && listed && !stated`): a remote arrangement gets an `unstated` scope.
- The listing places of a remote opening stay recorded for ranking in a new opening field `listedPlaces: Place[]` (default `[]`; set only where the listing place used to become the scope), and its `scopeSource` stays `description` _(my call; the job-level `listingPlaces` from the same-role work can't serve, because it is empty for a job with one place)_.
- Hybrid and onsite openings keep taking the listing places as their office (`places`), as today (decision 3).
- The fold widening (`widenToListing`) stays for scopes the text states: a "based in Kenya" read from one copy of a folded job still widens to every listed place, because the text limits who can apply and each copy names its own place.
- **A clue without a quote is dropped:** a `hinted` scope whose `quote` is empty becomes `unstated` in facts. Dev had a hinted US scope with an empty quote copied from "Remote, United States" (`01a27929-11ee-73ea-8e92-937006cc5683`).
- Version 4 translation (`facts/rules/scope.ts`) is unchanged: v4 `label`/`limit` become `stated`, which decision 1 now treats as a limit. Those jobs are older and age out.

**Matcher** (`matcher/rules/tier.ts`, `rules/location.ts`; `MATCHER_VERSION` 20 → 21):

- `remoteTier(scope, workPlaces, idx)` stops taking "OK too":
  - `anywhere` → pass, tier 1.
  - `unstated` → pass, tier 2, "Region not stated".
  - `stated` or `hinted` with a place sharing a country with a work place → pass, tier 1 (reason as today, e.g. "hires in EMEA, which includes where you live (MA)").
  - Any place the index can't place, and no place that fits → unknown, tier 2, "Region unclear".
  - `hinted`, otherwise → pass, tier 3, "Likely X" where X is the hinted places' names.
  - `stated`, otherwise → fail, tier 4, reason "hires only in Norway, UK, Ireland, US or Canada; not where you live or can work".
- The order "unplaced before hinted/stated fail" keeps today's rule that a vocabulary gap never rejects.
- Unsure handling is unchanged: an unsure stated scope that would reject goes to review.
- Hybrid and onsite results keep their tiers; their labels become "Office not stated" (no office place) and "May fit: X" (maybe overlap). The pass and fail reasons for them may stay long, as they are only shown in the match detail.
- **Short labels and full names.** A tier 2 or 3 result's reason is its card label, so these are short. Place names are written in full ("Ireland", "United States", "Latin America") from the place vocabulary, not codes _(my call)_. The match detail shows the same short text plus the scope's quote (where it already shows the location check). Rejection reasons keep the long form.
- **Ranking within tier 2** _(owner, decision 5)_: a tier 2 remote result whose opening's `listedPlaces` or the job's `companyLocation` shares a country with an "OK too" place sorts before other tier 2 rows. Under "All profiles", a job takes the rank of the profile row that gave it its tier _(my call)_. How it is stored is the builder's (see Left to the builder); it must be sortable by the list SQL and must not change the `locationTier` numbers or the send fit. It shows only under the Top sort (decision 9).

**Lists, web, webhooks:**

- **Sorts** _(owner)_: the **Top** sort orders by `locationTier`, then the tier-2 rank above (OK-too first), then date, newest first. Top **stops ordering by the missing-stack count**; `stackMissing` is still stored and shown, only the order drops it. The **Recent** sort (the default) is unchanged: date only, no tier or rank. The list SQL (`match_list_page` and its siblings, latest in `20261216T0904_list_sort_week`) and its keyset cursor change with it (the rank replaces the missing count in the Top cursor), with the same web-deploys-first care the earlier cursor arguments got.
- The web card label logic (`apps/web/src/lib/lists/fetch.ts`) still labels tiers 2 and 3 from the reason; only the text changes. Specs that assert the old text change with it.
- Webhooks: `locationTier` keeps its field; its documented meaning for 3 changes as above.

**Rollout (dev):** the version bumps rebuild facts and re-decide every match through the sweep; no renormalize, no reprocess. The rollout checks below run after the sweep finishes.

### PR 2: prompts and golden sets (after PR 1 merges)

Both prompts (`prompts/system.prompt.ts` for listings, `prompts/post-system.prompt.ts` for posts) change the same rules; `EXTRACTION_SCHEMA_VERSION` stays 5 (no shape change):

- **"[place] preferred"** ("preferably US-based", "US location is preferred but not mandatory", "EU is a priority") is a clue: `hinted` with that place, the preference words as `scope.quote`. Not `stated`, not `unstated`.
- **New clues:** C2C or W2 → US; pay or a pay range stated "across" or "in" one country ("base pay range that applies consistently across Spain") → that country.
- **Two-country clues set nothing**, restated with the dev miss: "401(k) or RRSP" names US and Canada, so no place.
- **A city next to Remote** is `stated` with that city (already taught as "Remote - Bengaluru"; the examples add a US one like "Chicago (remote)").
- A clue always carries its words in `scope.quote`; an empty quote is never a clue (facts drops it anyway, PR 1).
- Golden listing cases added: Codebase (`unstated`, or `hinted` US from "C2C or W2" after this change), Founding Engineer (`hinted` US from the preference), Sanity (`stated` NO, GB, IE, US, CA), Qualio (`stated` IE). The builder takes their texts from dev and the owner reviews the labels before the eval.
- `processor:eval` (listings) and `processor:eval -- --posts` (about $3) must pass before merge. The prompt hash change turns automatic sending off at deploy; the owner sets the `EMAIL_SENDING_KEY` the passing post eval prints.
- No reprocess of old jobs (decision 8); new jobs get the new reading.

## Test cases

User lives in MA, no other authorization; "OK too" = [EMEA, EUROPE, EEA, EU, UK, LATAM, AFRICA, NORTH_AFRICA, MIDDLE_EAST, MENA, US, CA] (the owner's).

| Posting                                                      | Before                                | After                                                             |
| ------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------------------- |
| "Remote" + LinkedIn location "United States" (Codebase)      | tier 3 "US only, …"                   | tier 2 "Region not stated", ranked first in tier 2 (US in OK too) |
| "Remote" + LinkedIn location "India", no text                | tier 4 for a profile without IN       | tier 2 "Region not stated", ranked after OK-too ones              |
| "Remote, preferably US-based" (Founding Engineer), PR 1      | tier 3 "US only, …"                   | tier 2 "Region not stated"                                        |
| same, PR 2                                                   | —                                     | tier 3 "Likely US"                                                |
| "Based in: Norway, UK, Ireland, US, or Canada" (Sanity)      | tier 3, qualified                     | tier 4, rejected                                                  |
| "Full Stack Engineer (Remote Ireland)" (Qualio)              | tier 3, qualified                     | tier 4, rejected                                                  |
| "Remote (Latin America and South Africa)"                    | tier 3                                | tier 4                                                            |
| "Remote EMEA"                                                | tier 1                                | tier 1                                                            |
| "Remote" + "401(k) match"                                    | tier 3 "probably US only (401(k)), …" | tier 3 "Likely US"                                                |
| "Remote, 12-18 LPA"                                          | tier 4                                | tier 3 "Likely India"                                             |
| "Remote", hinted US with an empty quote                      | tier 3                                | tier 2 "Region not stated"                                        |
| "Hybrid, Paris"                                              | tier 4                                | tier 4                                                            |
| Hybrid listing in "London", no office in text                | tier 4                                | tier 4 (listing place is the office)                              |
| "Remote", company "distributed across North America, Europe" | tier 2                                | tier 2, ranked first                                              |
| "Remote (US)", "must be authorized to work in the US"        | rejected on work authorization        | tier 4 on location (and work authorization)                       |
| "Remote EMEA, CET ± 1h", profile UTC+4..+5                   | tier 4 time zones                     | unchanged                                                         |
| Region the index can't place, alone                          | tier 2 "region not recognised: …"     | tier 2 "Region unclear"                                           |

## Rollout checks (dev)

After PR 1's sweep:

1. The four cases above sit where the table says on the owner's two profiles.
2. Tier shares for the owner's profiles, against the 7-day numbers in Why: the ~650 stated tier-3 rows are now rejected, the ~440 listing-field ones are tier 2, the ~110 clue ones tier 3, plus clue rows rejected today ("Remote, 12-18 LPA") that now qualify at tier 3, so tier 3 comes out higher than 110.
3. Sample 20 newly rejected stated rows and check by eye that each text really limits who can apply (the misreads to watch: preferences and company descriptions read as `stated`; those are PR 2's to fix).
4. Labels on Matches at 360px: short, full names, no "form may ask".

After PR 2: the golden bars held, new jobs with "preferred" show "Likely X", and the owner re-keys sending.

## Calls made after the builder check

- **A stated city passes at country level** _(my call)_: "Chicago (remote)" is a limit, and it passes for a user who lives or can work anywhere in the US, because the profile knows countries, not cities, of residence. City-level residence is new profile data and out of scope. It changes nothing for the owner (MA).

## Non-goals

- Richer handling of preferences (its own label or rank); later.
- Rereading old jobs.
- Changing hybrid and onsite matching, time zones, work authorization, searches, or the "OK too" profile UI.
- Post roles' listing field (they have none); post roles change only through the matcher and PR 2's prompt.

## Left to the builder

- How the tier-2 rank is stored (a column on `job_matches` such as `locationRank`, or a tier-2 sub-order in `checks` read by the list SQL), as long as the list SQL can sort by it and `locationTier` keeps its numbers.
- How full place names are read (the place vocabulary has country and region names).
- Exact web copy for the match detail, within `apps/web/DESIGN.md`.
