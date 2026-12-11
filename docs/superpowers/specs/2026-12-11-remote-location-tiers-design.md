# Remote location tiers

Date: 2026-12-11. Applies to every matched channel: LinkedIn job board listings, Indeed listings and LinkedIn post roles. Ashby and Greenhouse are collected but not processed or matched, so they are untouched.

## Why

The owner's own matches are wrong on location. In the last 30 days on dev, 98 of about 210 dismissals were for location or work authorization. The cause is what the profile means, not the extraction or the channel split:

- The profile's remote places list is read by the matcher as "where the worker can be". Users fill it with "markets I'd work for". The owner lives in Morocco and lists US, CA, Europe, EMEA, LATAM and more, so "Remote (US)" and "Remote, Romania" pass as if the owner could be hired there.
- The work authorization check almost never fires: the requirements show up on apply forms, not in postings. The no-sponsorship derived requirement and the `limitsBindPerson` flag were attempts to patch this from the matcher side.

The fix is to say what the profile actually means. Where the user lives and where they can legally work decide whether a remote job is open to them. Other places are "OK too": the user accepts the risk that the form asks for work authorization. Every remote job then lands in a tier, so the user sees the jobs that are surely open to them first.

Anti-goals this serves: applying to the wrong jobs, and spamming hiring-post authors with jobs not open to the user. The opposite anti-goal also binds: missing the right jobs through over-eager rejection or weaker collection. That is why a bare "Remote" stays qualified (tier 2), and why the remote places list keeps driving the searches (see Searches).

## Decided by the owner

Do not reopen these.

From before the brainstorm (2026-12-11):

1. **Extraction, the same for listings and posts (only the prompts differ).** The five `placeStrictness` levels are replaced by a **hiring scope**: `anywhere | stated(places) | hinted(places) | unstated`. `limit` and `label` become `stated`, `implied` becomes `hinted`, `worldwide` becomes `anywhere`. `mention` becomes a separate **company location** field: display only, it never decides.
2. **Hints apply to listings too**, not only posts: 401(k) → US; pay in INR, ₹, PKR, or LPA/LPM terms → IN or PK; "Inside/Outside IR35" → GB; an in-person interview in a named city → that city.
3. **Profile.** The remote places list is dropped. In its place: "I live in" (one country), "I can also legally work in" (optional countries), and per profile "remote jobs from these countries/regions are OK too". Hybrid and onsite places and time zones are unchanged.
4. **Matcher.** One location check puts every remote job in a tier:
   1. anywhere, or the scope includes where the user lives or can legally work;
   2. unstated, labelled "region not stated";
   3. stated or hinted elsewhere, but in an "OK too" place, labelled for example "US only, the form may ask for work authorization";
   4. anything else: rejected, with the reason recorded.

   Tiers 1–3 are qualified. The tier is stored, and Matches sorts by tier, then date. Work authorization checks only the requirements the posting states, against the user's residence and authorized countries.

5. **Removed:** the `limitsBindPerson` flag and the no-sponsorship derived requirement.
6. **Out of scope:** tech stack scoring (planned separately) and the B2B/contractor preference.

Decided in the brainstorm (2026-12-11):

7. **Searches** for remote work go to where the user lives, where they can legally work, and the profile's "OK too" places. For the owner that is about today's 13 remote searches per profile, so collection cost and volume barely change.
8. **"OK too" is remote only.** A hybrid or onsite job in an "OK too" place does not qualify: hybrid and onsite read only their own place lists. "Hybrid, Paris" is rejected for the owner; "hybrid or remote, Paris" qualifies through its remote part (tier 2).
9. **Every profile is open to remote.** There is no remote on/off switch. An empty "OK too" list means "only remote jobs open to where I live or can work".
10. **Automatic emails for post roles go out on tiers 1 and 2.** This widens today's bar: a bare "Remote" post was `unknown` (`location_unconfirmed`) and is now emailed automatically. Tier 3 is never auto-emailed; the user can still send it by hand.
11. **No rereading. Old extractions are translated by code** into the new shape (mapping below). Old jobs miss only the new listing hints and age out of the 30-day match window. New jobs get the full reading.
12. **Approach A** (below): the location check computes the tier.

## Approaches considered

- **A. The location check computes the tier (chosen).** The processor stores one hiring scope per opening, and facts translate old readings into the same shape. The location check returns the tier, its label and its reason, and `job_matches` stores the tier in a sortable column. Work authorization checks only stated requirements, and the residence check, `limitsBindPerson` and the no-sponsorship derivation go away. One rule decides location, so a wrong rejection is easy to trace.
- **B. A separate "remote scope" rule beside location.** Smaller rules, but two rules can disagree about one job. Today's tangle of location, residence and work authorization came from exactly that split.
- **C. Compute the tier when Matches is shown.** No new column, but the web app would re-derive matching logic, and emails and webhooks could not use the tier.

## Design

### Where the facts about the user live (my call)

"I live in" is the existing `users.residenceCountry`. "I can also legally work in" is the existing `work_authorizations` table (kinds `work-permit`, `citizenship`, `residency`; `clearance` is not a place to work). Both are already on the **user**, not the profile, and the setup eligibility form already asks for them: residence is required there. They are facts about the person, so they stay on the user and hold across all the user's profiles. Only "OK too" is per profile.

**Work places** (used below): the user's `residenceCountry` plus the place of each `work-permit`, `citizenship` or `residency` authorization, upper-cased and deduplicated. For the owner: `MA`.

### Extraction (schema version 5)

`EXTRACTION_SCHEMA_VERSION` becomes 5. Each opening keeps `arrangements`, `timezones`, `quote`, `confidence` and `decidedBy`, and changes as follows:

```ts
opening = {
  arrangements,            // unchanged
  places: Place[],         // where the work is done: the office or site, for hybrid and onsite
  scope: {                 // who can be hired remotely
    kind: 'anywhere' | 'stated' | 'hinted' | 'unstated',
    places: Place[],       // non-empty exactly for stated and hinted; never worldwide
    quote: string,         // the words that set it ('' for unstated)
  },
  timezones, quote, confidence, decidedBy,
}
document.companyLocation = { places: Place[], quote: string }  // display only
```

`placeStrictness` is gone from the new shape. The post extraction uses the same opening shape, so a role carries the same fields.

The rules both prompts teach:

- **`places`** is where the work is done: an office, hub, site or city the hybrid or onsite work happens in. A remote-only opening has no `places`.
- **`scope`** is about the person hired for remote work:
  - `anywhere`: anyone in the world can apply ("work from anywhere in the world", "open to candidates worldwide", "we hire internationally"). The "Work From Anywhere" perk is not a scope.
  - `stated`: the posting names where the remote person must be, with limiting words ("must be based in", "only", "residents of"), a location line ("Location: Remote - LATAM"), or a place in the title or next to "Remote" ("Remote (US)", "Remote, EMEA", "Remote - Bengaluru"). A list of countries each with its own terms is `stated` too.
  - `hinted`: no place is stated, and one strong clue sets it. The clues are the post prompt's existing list (decision 2), now in the listing prompt as well: an in-person interview in a named city; pay in INR, ₹, PKR, or LPA/LPM terms; "Inside/Outside IR35"; a 401(k) benefit. One clue sets the place; clues naming two countries set none. A stated scope always wins over a hint. The clue's words are `scope.quote`, and the fact is `sure`.
  - `unstated`: none of the above.
- **A place given with an office arrangement and remote together is the office.** "Hybrid or remote, Paris" gives `places: [Paris]` and an `unstated` scope, so tier 2 (the owner's example). Only limiting words about the person make it `stated` too: "Hybrid in Toronto or remote within Canada" gives `places: [Toronto]` and scope `stated [CA]`.
- **`companyLocation`** holds the places that describe only the company: headquarters, other offices, markets served, where the team is spread ("hiring across Europe" with no limiting words, "offices in London and Berlin"). It never decides anything.
- An authorization line ("authorized to work in the US") is still a `workAuthorization` requirement, never a scope.
- The post prompt's sibling-borrow rule stays: "Remote / Bengaluru (Hybrid)" gives the remote opening scope `hinted [IN]`.

Prompts to change: `prompts/system.prompt.ts` (listings) and `prompts/post-system.prompt.ts` (posts), with their examples rewritten in the new fields. Both golden sets (listings and posts) are relabelled to the new shape, and their bars must hold before merge.

### Facts

`FACTS_VERSION` is bumped. The facts opening carries `places`, `scope`, `arrangementSource`, `placesSource` and a new `scopeSource` (`description` | `linkedin`, the latter used for any listing source including Indeed, as today). The facts document gains `companyLocation` and loses `limitsBindPerson`. `workAuthorization` loses the `derived` requirement marker, and `no-sponsorship.ts` is deleted.

**Translating a version 4 extraction** (pure code, in `facts`, no model call). For each v4 opening, in this order:

1. Any `worldwide` place (any strictness): scope `anywhere`, and the worldwide place is dropped from `places`.
2. Strictness `mention`: the places go to `companyLocation`, and the scope is `unstated`. An office opening (hybrid, onsite or unstated arrangement) whose mentioned places include a city or country keeps those as its `places`, as `officeInMentionedArea` does today.
3. Strictness `implied`: scope `hinted` with the places, and `scope.quote` is the opening quote. A non-remote opening keeps them as `places` too.
4. Strictness `limit`: scope `stated` with the places. An opening with an office arrangement keeps them as `places` too.
5. Strictness `label`: for a remote-only opening, scope `stated` with the places. For an opening that has both an office arrangement and remote, the places are the office (`places`) and the scope is `unstated` (the "hybrid or remote, Paris" rule). For an office-only or unstated arrangement, the places are `places`, and the scope is `stated` with them.
6. Strictness `unstated`: no places, scope `unstated`.

Translated v4 extractions stay matchable: the matchable test accepts schema versions 4 and 5. A v4 extraction never carries listing hints, which is accepted (decision 11).

**The listing's own place** (LinkedIn job board, Indeed) fills what the description leaves empty, as `combineOpenings` does today:

- A remote-only opening with an `unstated` scope takes the listing place as scope `stated` (`scopeSource: 'linkedin'`, sure). A LinkedIn remote listing located in "United States" is usually US hiring. This is my call; the rollout check below watches it.
- An opening with an office arrangement and no `places` takes the listing place as its `places`. If it also offers remote, its scope stays as the description says: "hybrid or remote" plus a listing place reads as the office (tier 2).
- When the description states nothing at all, the listing opening is built as today, with the listing place as `places` for an office arrangement, or as a `stated` scope for remote.

### Matcher: the location check

`MATCHER_VERSION` is bumped. `rules/location.ts` keeps its per-opening and per-arrangement shape. The profile it reads is now `{ hybrid: Place[], onsite: Place[], remoteAlsoOk: Place[] }` plus the user's **work places**. `residence.ts` and the `limitsBindPerson` argument are removed.

Per opening, per kept arrangement:

- **Hybrid or onsite:** unchanged. The opening's `places` against the profile's place list for that arrangement; no places is `unknown`. A pass is **tier 1**; a fail is tier 4.
- **Remote** (always kept; every profile is open to remote):
  1. Time zones: if the opening lists time zones and none overlaps the profile's range, `fail`, tier 4 (unchanged).
  2. Scope `anywhere`: `pass`, **tier 1**.
  3. Scope `stated` or `hinted`: if any scope place shares a country with any work place, `pass`, **tier 1** ("Remote EMEA" for a Morocco resident). Otherwise, if any scope place shares a country with any "OK too" place, `pass`, **tier 3** ("Remote (US)" or "Remote, Europe" with US and Europe in "OK too"). Otherwise `fail`, **tier 4** ("Remote (Bengaluru)").
  4. Scope `unstated`: `pass`, **tier 2** ("region not stated").
  5. A scope place the index cannot place (an unknown region, a city with no country): `unknown`, tier 2, with the label "region not recognised". It is never auto-emailed, because the send fit needs a `pass`. (My call: a vocabulary gap must not reject, and must not send either.)

"Shares a country" is the existing `countriesOf` intersection, so a region includes its countries and a city its country. The job's outcome is the best opening and arrangement, as today (`pass` beats `unknown` beats `fail`), and its **tier is the lowest tier** among the openings and arrangements that reach that outcome.

Arrangement handling is unchanged otherwise. An opening that no source gives an arrangement is still checked as office-based. An opening with `unstated` among its arrangements expands to all three, and since remote is always kept, such an opening can always reach the remote tiers.

**Confidence** is unchanged: an unsure value never rejects. A tier-4 result resting on an unsure description scope goes to `review` (rule `location`, field `openings`), and its tier is stored as 4. Hints are recorded `sure` (decision 2), so a hinted tier 4 rejects.

**Reasons and labels.** Every location check stores `detail.tier` and a reason that names the scope and the places compared:

- 1: `open anywhere` / `hires in EMEA, which includes where you live (MA)` / `hires in EU, where you can work (work-permit EU)` / `hybrid in Casablanca fits your hybrid places`
- 2: `region not stated` / `region not recognised: <text>`
- 3: `US only, the form may ask for work authorization`. A hinted scope says what hinted it: `probably US only (401(k)), the form may ask for work authorization`
- 4: `hires only in IN (Bengaluru); not where you live or can work, and not in your OK-too places` / the time zone reason as today

**Stored tier.** `job_matches.locationTier` (smallint, 1–4, null on rows written before this change) is set from the location check on every row, whatever the outcome. The matcher repository writes it; the web reads it.

### Matcher: work authorization

`rules/work-authorization.ts` checks only the requirements the posting states. The derived branch, `DERIVED_MET_BY` and the no-sponsorship reasons are deleted. Everything else stays: the `MET_BY` table, `residenceCountry` meeting `residency`, and sponsorship rescuing `work-permit` and `residency` when the job offers it and the user accepts it.

A stated requirement still rejects a tier-3 job. "Remote (US), must be authorized to work in the US" is rejected on work authorization, because the posting said so. The tier-3 label is for the cases where only the form would ask.

### Profile and migration

- `profiles.locations` becomes `{ hybrid, onsite }`, and a new column **`remoteAlsoOk`** (jsonb array of region or country places, default `[]`) holds "OK too". `assert_places` checks it. It bumps `matchVersion` (the profiles trigger excludes by list, so a new column bumps by default) and is granted to owners like `locations`.
- The check `profiles_locations_nonempty` goes: a profile with no hybrid or onsite place and an empty "OK too" list is valid (remote open to where the user lives or can work).
- **"OK too" holds regions and countries only** (my call, after the builder check): matching compares countries, so an "OK too" city would accept the whole country anyway. The picker offers no cities there, and `assert_places` refuses them for this column.
- **Migration:** each profile's `remoteAlsoOk` = its `locations.remote`, with each city turned into its country, minus any country equal to one of its user's work places, order kept, duplicates dropped. Then the `remote` key is removed from `locations`. For the owner (no remote cities), every profile keeps its list minus `MA`.
- **Users with no residence:** no guess. The web app shows a prompt to set "I live in" (on Matches and on the profile page) until it is answered. Until then, their work places are only their authorizations, so a remote job can reach tier 1 only through `anywhere` or an authorization. On dev today, 2 of 5 users have a residence, and every published profile belongs to a user who has one.
- **Web profile form** (`apps/web`, following `apps/web/DESIGN.md`): the place rows lose the Remote toggle. Each picked place becomes Hybrid and/or On-site only. A new section, "Remote jobs from these places are OK too", sits under a line showing where the user lives and can work (with a link to edit them). The search switch copy "it has no remote places" goes away.

### Searches

`QUERY_SEARCH_RECIPE_VERSION` is bumped, followed by `db:regenerate`. Every place `queries` read from `locations.remote` now reads the profile's **remote search places**: the user's work places plus `remoteAlsoOk`, deduplicated.

- LinkedIn job board (`steps/combinations.ts`): one remote search per remote search place, as today per remote place.
- Indeed (`indeed/recipes.ts`): remote searches always run, since every profile is open to remote, plus whole-site searches for remote search places with a market row.
- Posts (`posts/recipes.ts`): the English remote post search always runs.
- Searches built per profile now depend on user data (residence and authorizations), so a change to them must mark the user's profiles' searches stale. The builder decides how: for example, a `searchesVersion` reset by the existing eligibility trigger.

### Matches, webhooks and emails

- **Matches** sorts qualified rows by `locationTier`, then by date as today (nulls last). The list SQL functions (`match_list` and its siblings in the latest held-list migration) change their `ORDER BY`. Each card shows the tier label for tiers 2 and 3. Tier 1 needs no label.
- **Webhooks:** the match payload gains `locationTier`.
- **Send fit:** `email_send_fit` returns `location_unconfirmed` unless the location check is a `pass` **and** its `detail.tier` is 1 or 2. A location review the user settled as qualified still waives the test, as today. Tier 3, and tier 2 "region not recognised" (`unknown`), are never auto-emailed, but they can be sent by hand as today.

### What stays as it is

Hybrid and onsite matching, time zones, the prefilter (it reads only hybrid and onsite places), every other matcher rule, and the post-only rules (hiring verdict, blocked author, post age).

## Test cases

The owner's examples. Each is a matcher test, and each reading is a prompt or golden test. The user lives in MA, has no other authorization, and has `remoteAlsoOk` = [US, CA, EUROPE, EU, EMEA, LATAM, …] as migrated, except where noted.

| Posting                   | Scope                       | Tier                 |
| ------------------------- | --------------------------- | -------------------- |
| "Remote (US)"             | stated [US]                 | 3                    |
| "Remote (Bengaluru)"      | stated [city Bengaluru, IN] | 4, rejected          |
| "Remote"                  | unstated                    | 2                    |
| "Remote EMEA"             | stated [EMEA]               | 1 (EMEA includes MA) |
| "Remote, Europe"          | stated [EUROPE]             | 3                    |
| "Hybrid or remote, Paris" | places [Paris], unstated    | 2                    |

Added for coverage:

| Posting                                                                 | Tier                                             |
| ----------------------------------------------------------------------- | ------------------------------------------------ |
| "Remote, work from anywhere in the world"                               | 1                                                |
| "Remote" + "401(k) match" (listing)                                     | 3, labelled "probably US only (401(k))"          |
| "Remote, 12-18 LPA"                                                     | 4 (hinted IN)                                    |
| "Remote (US)", with US removed from "OK too"                            | 4                                                |
| "Remote (US)", "must be authorized to work in the US"                   | rejected on work authorization                   |
| "Hybrid, Paris"                                                         | rejected (no hybrid in FR)                       |
| "Onsite, Casablanca"                                                    | 1                                                |
| "Remote EMEA, CET ± 1 hour" with a profile range of UTC+4 to UTC+5      | 4, on time zones                                 |
| A v4 `{["remote"], [US], label}` opening, translated                    | stated [US], so 3                                |
| A v4 `{["hybrid","remote"], [Paris], label}` opening, translated        | 2                                                |
| A v4 `{["unstated"], [London; worldwide], mention}` opening, translated | anywhere, so 1, with London in `companyLocation` |

## Shipping

Three PRs to `main`, one after another, each opened only after the one before it merges (never stacked). The order is my call, after the builder check: matching moves first on translated readings, and the prompts change last. That way no PR ever needs to map the new scope back to `placeStrictness`, and the email switch (below) turns off only once.

1. **Profile and searches.** The `remoteAlsoOk` column and migration, the web form, the residence prompt, and searches from remote search places (recipe bump, then `db:regenerate`). The old matcher reads `work places + remoteAlsoOk` as its remote list, which is today's list for the owner, so matching does not move.
2. **Matching on translated readings.** Facts gain `scope`, `scopeSource` and `companyLocation` by translating every v4 extraction (the processor still writes v4; nothing reads `placeStrictness` after this PR). It also brings tiers, `locationTier`, the stated-only work authorization, the Matches sort and labels, webhooks and the send fit, plus the cleanup: `limitsBindPerson`, `residence.ts`, `no-sponsorship.ts` and the `LIMITS_BIND_PERSON_SINCE` config. `MATCHER_VERSION` and `FACTS_VERSION` are bumped, so the sweep re-decides everything. The prompts are untouched, so automatic emails keep running, with the tier 1–2 bar.
3. **Reading.** Schema v5, both prompts (listing hints included) and golden sets, and facts reading v5 natively; translation stays for v4 rows. Run `processor:eval` (listings and `--posts`, about $3) before merge. `FACTS_VERSION` is bumped again.

**The email switch.** The automatic email kill switch is keyed on the post prompt's hash and the post schema version (`processor/services/email-gate.ts`), so PR 3 turns automatic sending off when it deploys. The owner turns it back on by setting the `EMAIL_SENDING_KEY` that the passing post eval prints on the hosted engine, after the PR 3 rollout checks. PRs 1 and 2 leave the key unchanged.

The matcher README and the processor README are updated in the PRs that change them.

## Rollout checks (dev)

- After PR 1: the owner's profiles have the same remote search count as before (13 for fullstack), and Indeed and English post searches run.
- After PR 2, within a day: tier shares per kind (listings, post roles) for the owner's profiles; every one of the owner's examples that exists on dev lands in its tier; no rejection has an empty reason.
- After PR 2, at a week: the share of dismissals for location or work authorization, against today's 98 of about 210 in 30 days.
- After PR 3: the listing hints show up (tier-3 "probably …" labels on new listings), the golden bars held, and the owner re-keys automatic sending.
- Watch the LinkedIn listing place as `stated` scope (my call above): sample 20 tier-4 LinkedIn remote listings whose scope came from `linkedin` and check by eye that they really hire only there.
- Automatic emails: list the tier-2 post roles emailed in the first days and check by eye that none says "US only" somewhere the reading missed.

## Non-goals

- Tech stack scoring; the B2B or contractor preference.
- Asking which countries a job hires in beyond what the posting says (no apply-form reading).
- Rereading old jobs.
- Ashby and Greenhouse.

## Left to the builder

- Exact field names (`scope`, `remoteAlsoOk`, `locationTier`), the reason wording beyond the examples, and the web copy, within `apps/web/DESIGN.md`.
- Whether `places` and `scope.places` share the processor's `Place` type (they should) and how the model output schema expresses "never worldwide in places".
- How searches notice a change to the user's residence or authorizations (see Searches).
- How the per-opening `unsure` logic maps onto tiers, as long as an unsure value never rejects.
