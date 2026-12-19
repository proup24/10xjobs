# One place rule: a place named for the role limits remote too

Date: 2026-12-19. Status: design, awaiting owner approval. Revises the arrangement-dependent scope rules in `prompts/system.prompt.ts` and `prompts/post-system.prompt.ts`, which `2026-12-17-remote-scope-line-design.md` left in place. Decisions marked _(owner)_ are the owner's from the 2026-12-18/19 session, most of them from a labelled set of 22 dev postings ([label sheet](https://claude.ai/artifact/BiBwhZoQiWXgE9mSWC62hd)); _(my call)_ marks calls made while writing.

## Why

Post role `01a28299-b651-716b-9b69-274e17bbd930` says "Location: Kochi, Kerala / Remote", "Work Timings: 1 PM – 10 PM", "Candidates from Kerala / Malayali candidates preferred". Claude read one opening: `["onsite", "remote"]`, office `[city Kochi, IN]`, scope `unstated`. The matcher checks remote by the scope only, so the role is tier 2, "Region not stated", and qualifies for the owner (Morocco). A tier 2 pass is auto-sendable, and an unsure pass only marks the row `unverified`, which send fit ignores.

The cause is one prompt rule, under "### scope": "An office arrangement and remote together: a place given with them is the office, and the scope stays unstated" ("Hybrid or remote, Paris"). The same place reads three ways by the arrangement: remote only → a limit, unstated → a limit, office + remote → no limit. The post prompt adds a fourth: "Remote / Bengaluru (Hybrid)" gives the remote opening a hinted country, but only when Claude split it into two openings.

Measured on dev, jobs first seen in the 14 days to 2026-12-18:

- 294 listings and 132 post roles have an office + remote opening with a place and an `unstated` scope. For 147 of the listings the place comes from the posting text; for the other 147 it comes from the LinkedIn location field.
- On the owner's two profiles, 76 jobs (99 rows) qualify or go to review only through such an opening, none with a Moroccan place: 23 listings and 31 post roles with the place from the text, 22 listings with the place from the listing field only.
- **10 application emails were sent** for post roles of this kind: Kochi ×2, Pune, Hyderabad, Faridabad, Adi Udupi, Dubai, a multi-city India role, and two "USA" roles.

A second misreading, folded in _(owner)_: "Fully remote … EU timezone overlap is preferred" (job `01a27930-4d44-7787-83b1-5feefa53fe90`) became a hinted EU scope (the preference clue) **and** a required UTC 0..+2 time zone. Three more in the window: a French "Eastern time zone preferred", "Serve as a U.S.-hours escalation point" (hinted US) and a post's "Shift: 2:00 PM – 11:00 PM IST" (hinted IN).

Anti-goals this serves: applying to the wrong jobs and spammy emails (the 10 sends). The opposite anti-goal binds too: a remote option the posting opens wider than its office ("Dubai or remote, as long as the overlap with Dubai hours works") must not be rejected.

## Decided by the owner

Do not reopen these.

1. **One rule, whatever the arrangement.** A place the posting names for the role (a location line, the title, or the words that offer the role: "Location: Kochi / Remote", "München oder Remote", "Remote/Hybrid Barcelona", "USA – Remote / Hybrid / Onsite", "Our ideal applicant is based in Seattle … open to fully remote for the right person") limits who can be hired for the remote work too: a `"stated"` scope. It is a **limit, not a clue**: no case in the labelled set was labelled a clue.
2. **Unless the posting gives remote its own terms.** Then those terms set the scope instead:
   - a wider place: "Remote applicants across India welcome" → India; "We can hire from anywhere in the US" → US.
   - an open remote option whose only condition is a time zone: "Dubai or remote, as long as the overlap with Dubai hours works", "remote in a Portuguese timezone-friendly location" → scope `"anywhere"`, with that time zone in `timezones`.
3. **Matching is at country level**, as it already is for remote (12-17 spec, "A stated city passes at country level"). Claude keeps recording the place as written (a city stays a city with its country); nothing changes in the matcher.
4. **Cities stay.** City matching is not dropped: hybrid and onsite still compare cities when a profile names one (no published profile does today), and a city is how the place index knows its country.
5. **A time-zone line sets no place**, and **a time zone that is only preferred sets no time zone either** ("clues never reject"). A required time zone ("Shift: 2–11 PM IST", "must overlap 4 hours with CET") still fills `timezones`, and still sets no place.
6. **Approach B** (below): prompt change, eval, then re-read the affected recent jobs.
7. **A preferred place is a limit only below country level.** A preferred city or local area ("New York preferred", "Atlanta-based candidates are preferred", "Remote (Preference for Hybrid in McLean, VA)", "Our ideal applicant is based in Seattle", "Riyadh (On-site preferred; remote candidates considered)") limits the remote hire to its country: a `"stated"` scope with that place. A preferred country or region ("US preferred", "Remote, preferably US-based", "EU is a priority", "US or Canada preferred") stays a clue, `"hinted"`, "Likely X", as the 12-17 spec decided: the employer may consider other countries. Remote terms of the posting's own still win (decision 2): "Berlin preferred, remote anywhere in Europe" → stated [region EUROPE].
8. **Company offices**: offices all in one country, offered as where one may work, are a place for the role (Czech → a limit); offices across several countries are company information, and the remote scope stays unstated (Heritage, CreateFuture).
9. **One location rulebook for listings and posts.** Every rule about places, remote scope, clues, time zones and hashtags lives once, in the shared job-posting rules (`system.prompt.ts`), worded for "a posting" (a job ad or a post). The post head keeps no location rule; a unit test fails CI if it gains one. The hashtag rule (no place, no work-authorization requirement, no sponsorship from tags) is shared too, so work authorization and sponsorship have one rulebook as well.
10. **Role kind is a separate follow-up**, not this change: today listings read it from the duties ("never from the title") and posts from the title's kind word, and the post head has tech lead, AI/ML, manual QA and product-consultant rules listings never get. A later spec unifies it, with its own golden cases and eval check.

## Approaches considered

- **A. Prompt change only, new jobs only.** Stored Kochi-type rows stay qualified and auto-sendable until they age out (~2 weeks).
- **B. Prompt change, then re-read the affected recent jobs (chosen).** Same prompt work, plus a re-read of the recent jobs this rule changes that can still reach the user (qualified or review, not yet sent or decided; see Rollout). Fixes the live rows within hours, for about $2 of Claude calls on top of the eval.
- **C. Code-only: facts turns an office + remote opening's office into a country limit.** Free and instant, but it cannot see the exceptions: on the labelled set it would reject Dubai and Madeira and limit Heritage and CreateFuture, against 3–4 of 22 owner labels. Dropped.

## Design

No schema, facts or matcher change. `EXTRACTION_SCHEMA_VERSION` stays 5; the prompt hash changes, which turns automatic sending off at deploy until the owner sets the new `EMAIL_SENDING_KEY` (decision from the email-key work, unchanged).

### Listing prompt (`prompts/system.prompt.ts`)

Under "### scope":

- **Replace** "Which field a place for the role goes in depends on the opening's arrangements" and its four bullets with one rule: a place named for the role goes in `places` when the opening has an office arrangement (hybrid or onsite) or no stated arrangement, and in a `"stated"` scope whenever the opening offers remote or states no arrangement. So:
  - Remote only: scope only, as today. "Remote (US)" → `{ ["remote"], [], scope stated [country US] }`.
  - Hybrid or onsite only: `places` only, scope `"unstated"`, as today. "Hybrid, Paris" → `{ ["hybrid"], [city Paris, FR], scope unstated }`.
  - **Office and remote together: both.** "Hybrid or remote, Paris" → `{ ["hybrid", "remote"], [city Paris, FR], scope stated [city Paris, FR] }`. "Location: Kochi, Kerala / Remote" → `{ ["onsite", "remote"], [city Kochi, IN], scope stated [city Kochi, IN] }`.
  - `["unstated"]`: both, as today.
- **The exception** (decision 2), right after it: when the posting states its own terms for the remote hire, those set the scope and the office stays in `places`:
  - "Hybrid in Toronto or remote within Canada" → scope stated [country CA] (kept from today).
  - "Location: Ahmedabad, Gujarat, India (Remote applicants across India welcome)" → scope stated [country IN].
  - "Dubai or remote, as long as the overlap with Dubai hours works" → `{ ["onsite", "remote"], [city Dubai, AE], scope anywhere, [{ 4, 4, "overlap with Dubai hours" }] }`, scope quote the remote words.
  - "Ideally located in Madeira, remote in Portugal, or remote in a Portuguese timezone-friendly location" → scope anywhere with a 0..0 Portuguese time zone (the widest option wins: Portugal is inside "anywhere in a Portuguese-friendly time zone").
- **The company's offices are not a place for the role** _(decision 8)_: offices offered as where one may work, spread over several countries, with no words placing the role ("Join us remotely or in one of our offices in Milan and London"; "flexible working, including hybrid and remote options. Our office hubs are located in Edinburgh, Leeds, Manchester, London and Bulgaria") go in `places` for the office options and `companyLocation`, and the remote scope stays `"unstated"`. **Offices all in one country** ("Hybrid and remote working options available across our Czech offices in Prague, Hradec Králové, and Zlín") **are a place for the role**: scope stated with those offices (the owner labelled it a Czech limit).
- Fix the examples that teach the old rule: "Costa Rica (Remote); Toronto, Ontario (Hybrid/Remote)" → the Toronto opening gets scope stated [city Toronto, CA]; "We offer flexible working, including hybrid and remote options" → reword per the company-offices bullet; any other example under "Writing openings" that says office + remote with a place and `scope unstated`.
- **Preferences (decision 7):** rewrite the preference bullet under "### Hints": a preferred place below country level (a city, a metro area, "local to" a named office) is `"stated"` with that place; a preferred country or region stays `"hinted"`. The rule is in the prompt, not in code: a city clue from an in-person interview ("Interview Location: Pune (In-person)") has the same stored shape and stays `"hinted"` (12-17 decision 4). "Preference for local candidates" that names no place sets nothing. Two readings stay as today _(owner, 2026-12-19)_: a preferred city on a role with no remote option is still never the office ("Hybrid, London preferred" -> `{ ["hybrid"], [], scope unstated }`: there is no remote hire to limit); and a preferred city with words welcoming people from elsewhere is `"anywhere"`, those words as `scope.quote` ("New York preferred; candidates elsewhere are welcome" -> scope anywhere), as for a preferred country: the welcome is the remote option's own terms (decision 2).
- **Hints:** the preference clue ("[place] preferred") excludes time zones: "EU timezone overlap is preferred", "preference for candidates in or near the Eastern time zone" set no place. Next to "A time zone is never a place" under "### timezones", add: a time zone that is only preferred ("preferred", "ideally", "a plus") sets no time zone either; only a required one does. "U.S.-hours escalation point" (a duty, not a condition) sets neither.

### One rulebook: the post head (`prompts/post-system.prompt.ts`) and the shared rules (decision 9)

The post prompt is `POST_PROMPT_HEAD` followed by the listing `SYSTEM_PROMPT` unchanged, so every shared rule above already applies to posts. The head's section "Where a post's role is, when it does not say" and the location part of "### Hashtags" go; what they teach moves into the shared rules, worded for any posting:

- "Remote / Bengaluru (Hybrid)" → remote gets a hinted country, only when split: **removed**. The shared rule covers it, one opening or two: the remote opening gets scope stated [city Bengaluru, IN].
- "Openings from separate statements … borrow nothing": **removed** _(my call)_. A place given for the role limits its remote option wherever in the posting it stands (the owner labelled Seattle, office and remote offer in two sentences, a US limit). A place given for a different role of a multi-role post still belongs to that role only (the head's "facts the post states for all roles go on every role" stays).
- A time-zone line ("UAE timings (GST)", "EST hours") sets a time zone and no place: **shared** (already "A time zone is never a place"; the preferred-time-zone sentence goes there).
- A country's hours with no zone named ("US hours", "US Team Shift Overlap") → that country's span, US -8..-5, no place, posting-wide: **moved to shared** "### timezones". This fixes listings, where "Serve as a U.S.-hours escalation point" became a hinted US.
- Never a place: email or website domains (`.in`, `.pk`), phone numbers (+91), the author's or agency's country or headline, a "Company: X (Country)" line: **moved to shared**, next to `companyLocation` (the company line goes in `companyLocation`).
- Hashtags (tag words, '#' removed) set no place, no work-authorization requirement and no sponsorship: **moved to shared**, merged with the existing "Hashtags (#usc, #greencard, #h1b) are not statements and add no requirement". The head keeps only that hashtags still count for the verdict, and the input note that they reach Claude with their '#' removed (a fact about the post input, not a location rule; listings keep their '#'), so the shared rule names hashtags with or without the '#'.
- The head's first paragraph exception ("Nothing is guessed … except where the post's role is") points to the shared "### Hints".

**Drift test** (`prompt.spec.ts`): `POST_PROMPT_HEAD` contains none of `scope`, `timezones`, `companyLocation`, `"hinted"`, `"stated"`, nor a heading about location (the '#'-removed input note may stay); the shared prompt contains each moved rule once. Today's assertions on the head ("Remote / Bengaluru (Hybrid)", "US Team Shift Overlap", "US -> -8...-5") move to `SYSTEM_PROMPT`.

**Parity golden cases:** five wordings run as both a listing case and a post case with the same expected opening: "Location: Kochi, Kerala / Remote", "New York preferred", "Dubai or remote, as long as the overlap with Dubai hours works", "EU timezone overlap is preferred", "US hours". The builder takes real texts from dev where they exist and otherwise writes the pair from one real text; the owner reviews them with the other new cases.

### Unchanged

- The overall `arrangement` order (onsite before hybrid before remote). The owner's labels named the office + remote cases "hybrid"; the matcher never reads the overall arrangement for remote, and an office outside the user's places fails either way _(my call)_.
- Decision 3 of the 12-17 spec: the LinkedIn or Indeed location field never becomes a remote scope. The 147 listings whose office place comes only from that field keep tier 2. The owner parked the question (labelled case 22 "decide later").
- Unsure handling: an unsure stated scope that would reject goes to review. The new rule should make "Location: X / Remote" a sure reading; the golden cases check it.

### Golden sets

From the owner's labels (the sheet above). The builder takes each posting's text from dev; expected openings follow decisions 1–5. The owner has labelled them, so they count as reviewed.

Listings (golden `cases/`):

| Case                                                                       | Job                                    | Expected remote scope                                                                           |
| -------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Dubai or remote, Dubai-hours overlap                                       | `01a284bc-e04a-74be-9c7c-79f1cba6e892` | anywhere, time zone 4..4                                                                        |
| München oder Remote                                                        | `01a1f343-23aa-732e-aab2-eeedf01717ae` | stated [city München, DE]                                                                       |
| Heritage: remotely or our offices in Milan and London                      | `01a27a0d-fc4e-7518-9b8c-c1cf13d6d35d` | unstated                                                                                        |
| Seattle ideal, open to fully remote                                        | `01a27a45-0d9e-70be-8fcb-96c9fd5470b3` | stated [city Seattle, US]                                                                       |
| Remote (Preference for Hybrid in McLean, VA)                               | `01a1f34b-be46-7171-a559-2b15e1aa8210` | stated [city McLean, US]                                                                        |
| Evolve: anywhere in the US, Colorado line                                  | `01a284c1-31a4-709b-92fd-2aeeebeabcf9` | stated [country US]                                                                             |
| Madeira / Portugal / Portuguese time zone                                  | `01a212cd-7990-710f-a84b-42ad61b8e192` | anywhere, time zone 0..0                                                                        |
| Czech offices                                                              | `01a24125-aad0-72ce-b2dd-4faa6b0a7ae0` | stated [city Prague, CZ; city Hradec Králové, CZ; city Zlín, CZ] _(my call: places as written)_ |
| CreateFuture: hubs in UK cities and Bulgaria                               | `01a208ef-ee09-70a9-bf89-f732e36e6279` | unstated                                                                                        |
| Paris 9e (hybrid/remote possible)                                          | `01a27a11-00c7-76d9-8817-9226409dbded` | stated [city Paris, FR]                                                                         |
| Remote, Koblenz oder Wecker (Luxemburg)                                    | `01a27405-c6ba-76fa-83b3-f6ac4e5ec729` | stated [city Koblenz, DE; city Wecker, LU]                                                      |
| Leidos: commuting distance to Scott AFB or Ft. Meade                       | `01a284f4-d5d8-76cf-b84e-d0759018e6d6` | stated [those places, US]                                                                       |
| Location: New York, NY; remote-eligible; preference to NYC (existing case) | `cases/10807.json`                     | stated [city New York, US] (was hinted)                                                         |
| Atlanta-based candidates are preferred (likewise)                          | —                                      | stated [city Atlanta, US]                                                                       |
| Remote, preferably US-based (Founding Engineer, 12-17 golden case)         | `01a27f7d-d4a3-75da-9366-9994c4ce9112` | hinted [country US], unchanged                                                                  |
| EU timezone overlap is preferred                                           | `01a27930-4d44-7787-83b1-5feefa53fe90` | unstated, no time zone                                                                          |

Posts (golden `posts/`; the builder adds the parent posts of these roles):

| Case                                                          | Role                                                          | Expected remote scope                       |
| ------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------- |
| Kochi, Kerala / Remote                                        | `01a28299-b651-716b-9b69-274e17bbd930`                        | stated [city Kochi, IN], sure               |
| Pune (Hybrid) / Remote                                        | `01a25afa-4456-752f-819b-358ddee5eccf`                        | stated [city Pune, IN]                      |
| USA – Remote / Hybrid / Onsite                                | `01a25efb-08d8-7537-b52b-296d13963054`                        | stated [country US]                         |
| Ahmedabad (Remote applicants across India welcome)            | `01a273c9-25cc-711c-b86f-b1c28a1c05ab`                        | stated [country IN]                         |
| New York City (Remote initially; Hybrid/In-office transition) | `01a280a8-739d-76d9-bf98-e57b7d1b42cc`                        | stated [city New York, US]                  |
| Riyadh (On-site preferred; remote candidates considered)      | `01a27e85-95bd-75a9-8c8d-9670e3d501f3`                        | stated [city Riyadh, SA]                    |
| PwC: across the United States                                 | `01a25d4a-7148-727b-9ed2-80c120ef2854`                        | stated [country US]                         |
| [Remote or Canberra; NV1]                                     | `01a21007-f0ab-70b0-860f-3e2e186057ae`                        | stated [city Canberra, AU]                  |
| Remote / Hyderabad (Preferred)                                | a post role with that scope quote (builder finds it on dev)   | stated [city Hyderabad, IN]                 |
| Interview Location: Pune (In-person)                          | a post role with that scope quote (builder finds it on dev)   | hinted [city Pune, IN], unchanged           |
| Shift: 2:00 PM – 11:00 PM IST                                 | the post role with that scope quote (builder finds it on dev) | no place from the shift; time zone 5.5..5.5 |

`processor:eval` (listings) and `processor:eval -- --posts` (pinned `claude` 2.1.314) run before merge. **The owner approves the spend before each run.** First calls after a prompt hash change write the prompt cache, so a run costs more than the cached figures (listings about $3, posts about $4–5).

**Gate (owner, 2026-12-19).** Only the post eval is a hard gate: it must pass, and its passing run prints the `EMAIL_SENDING_KEY`. The listing eval informs the merge but does not block it; its bars in code stay as they are for every later prompt change. For this branch the listing run is judged by its location check passing and by its bars against #266's final run on the same 100 old cases (the branch starts from #266's merge, `fea2c335`).

**Listing result (run 2, `78499415`): accepted.** Location check PASS (21 cases). On the 100 old cases against #266: openingPlaces 0.99 (0.96), arrangement 0.96 (0.95), openingScope 0.95 (0.94), sure facts contradicted 2.0% (2.2%). mainStack 0.889 (177/199) against #266's 0.925 (184/199): accepted by the owner. Its misses move both ways across 10 cases and this branch changes no main-technology wording, but there is one run on each side, so the run-to-run spread is not measured; a listing run on `main` would measure it. The owner's 0.885 for the facts wrapper (12-17) was two runs pooled on the prompt before #265, not a reference for this run. The 19 new cases read 19/19 on openingPlaces and openingScope; 5 miss only the top-level `arrangement` (the prompt's least-flexible order on "X or remote" lines). They stay as known misses: a fix is a prompt change, which changes the post prompt hash and the key.

The existing bars do not check scope or time zones (`openingScope` and `openingTimezones` are scored but gate nothing), and "office Kochi, scope unstated" and "office Kochi, scope stated Kochi" give the same `openingPlaces` keys. So _(my call)_ the eval also requires **every new case above to read its expected scope kind, scope places (by country) and time zones**, and Kochi to be `sure`. The builder adds this as a check on the new cases (for example a bar over a named case list), not as a new global bar. It needs new scoring code: today's `openingScope` key compares places exactly, city names included, so the check compares scope places by country (a city by its `countryCode`); and the post eval scores only `openingPlaces` on roles today, so the check covers post roles' scope and time zones as well.

The new cases' `arrangement` labels follow the prompt's order, not the label sheet's word: Kochi (onsite + remote) is `onsite`, a hybrid + remote case `hybrid`. Every label of a new case is marked reviewed, since a bar fails on an unreviewed label. A miss means a prompt fix and a rerun, each rerun with the owner's OK.

Existing reviewed cases whose expected reading this rule changes, updated with the new cases _(my call, following decision 1; the last three confirmed by the owner 2026-12-19)_: `cases/1197.json` ("Work remotely, from our modern office in Cologne, or a mix of both") becomes scope stated [city Cologne, DE]; `cases/01a1e963-…` (the CreateFuture-style hubs across the UK and Bulgaria) stays unstated; `cases/1537.json` ("Costa Rica (Remote); Toronto, Ontario (Hybrid/Remote)"): the Toronto opening becomes scope stated [city Toronto, CA]; `cases/10807.json` (in the table above) becomes stated [city New York, US]; post `01a23934-ecdd-…` ("Location: Remote / Bengaluru (Hybrid)", "Bengaluru-based candidates preferred"): the remote opening becomes scope stated [city Bengaluru, IN] instead of hinted [country IN], the "US Team Shift Overlap" -8..-5 stays on both openings, and its note (the 12-09 "borrows IN" ruling) is rewritten to the new rule. The builder lists every other case whose expected office + remote reading changes and shows them to the owner before the eval. The passing post eval prints the new `EMAIL_SENDING_KEY`.

## Rollout (dev)

Sending stays off until the re-read has drained _(my call, from the builder check)_: setting the key first would make the stored Kochi-type rows auto-sendable again, the path of the 10 wrong emails.

1. Merge; the deploy turns automatic sending off (prompt hash changed).
2. **Re-read only what can still reach the user** _(owner, approach B, narrowed 2026-12-19; the owner approves the spend after a dry count)_. The new rule only moves jobs from qualified to rejected, so a job already rejected everywhere gains nothing from a re-read. Re-read the jobs first seen in the last 14 days, not archived, that:
   - match the pattern: an opening that offers remote and an office, with a place **from the posting text** and an `unstated` scope; or a `"hinted"` scope that names a city (decision 7);
   - and have, for some profile, a `qualified` or `review` match with no email sent and no decision (applied, dismissed) yet;
   - plus **every** job whose hinted scope or time zone comes from a time-zone line, whatever its outcome: the time-zone fix (decision 5) is the one change that can turn a rejection into a pass (4 jobs in the window).
   - For post roles, re-read their parent posts. **Only posts first seen in the last 7 days can be re-read** _(owner, 2026-12-19)_: the processor's scope takes no older post, and `--job` skips it silently. No code change for this; the dry count lists the parent posts it leaves out.

   On 2026-12-19 that was **42 listings and 26 parent posts** (30 post roles): about 42 × $0.032 + 26 × $0.021 ≈ **$2**. Listings whose office place comes only from the LinkedIn field are left out: the prompt never sees that field. Accepted cost: an older rejected job keeps its old reading if a profile change re-decides it; it ages out within about 2 weeks. Also accepted _(owner)_: the roles of matching posts first seen 8 to 14 days ago keep their old reading, qualified, until they age out.

3. Once the processor has drained and the matcher sweep has re-decided those jobs, the owner sets the `EMAIL_SENDING_KEY` the passing post eval printed.
4. Checks after the processor has drained:
   1. The 22 labelled cases and the EU-timezone job read and match as the golden tables say, on the owner's two profiles: Kochi, Pune, USA, Ahmedabad, Canberra and the other limits outside Morocco are rejected (tier 4), Dubai and Madeira qualify on the time-zone check, Heritage and CreateFuture stay tier 2.
   2. The re-read jobs on the owner's profiles: rejected, except those with remote terms of their own.
   3. No application email to a role of this kind after the key is set (`email_sends` joined to the facts pattern).
   4. `db:match-shares -- --days 1`: review share not up (the rule should read these as sure).
   5. The 147 listing-field-only rows are unchanged.
   6. Every re-read city-level clue is now a limit, every country or region clue still shows "Likely X", and interview-city clues are unchanged.

## Non-goals

- The LinkedIn or Indeed location field as a remote scope (12-17 decision 3; the owner parked it).
- Dropping city matching (decision 4).
- Changing the overall arrangement order, the matcher, facts, send fit or labels.
- Role kind (decision 10; its own follow-up spec).
- Re-reading jobs older than 14 days.

## Left to the builder

- How the re-read selects its jobs: a new `db:reprocess` flag (for example `--office-remote-place --days 14`) or `--job` ids from a query. `db:reprocess` has no dry run today: either the new flag gets one, or the count is a read-only query shown to the owner before the `--job` run. Check that `--job` on a post id re-reads the post and rebuilds its roles.
- The exact prompt wording, within the rule and examples above; keep both prompts consistent.
- Golden case files' shape, from the existing cases.
