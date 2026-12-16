# One job for one role posted in several places

Date: 2026-12-16. Status: design, awaiting owner approval. Decisions marked _(owner)_ are the owner's; _(my call)_ marks calls made while writing.

## Intent

Employers and aggregators post one role once per city or country: Turing posts the same "Remote Python/Typescript Full Stack Engineer" in 11 US metros, Jobgether posts each partner role in up to 31 countries. Each copy has its own LinkedIn id and often its own apply link, so today each is its own normalized job. The user sees the same role many times in Matches (UltaHost's Product Manager role reached one profile ten times), and Claude reads every copy.

The owner wants such copies **merged into one job**. The user still sees every place and can open each place's own apply link by hand, because those links usually differ.

## How merging works today

A raw item joins a job only by an exact job key (`ingest/normalize/job-key.ts`): the same Ashby or Greenhouse posting, the same outside apply URL carrying an id, else the item's own id (`linkedin-job:<id>`, `indeed-job:<key>`). Posts join by an exact fingerprint of author and text. Company, title and description are never compared, so per-place copies never join.

## What dev shows (last 14 days, `kind = 'job'`, 5,801 listings)

| Rule                           | Listings after | Groups folded | Qualified or review match rows (1,368 today) |
| ------------------------------ | -------------- | ------------- | -------------------------------------------- |
| Strict (identical description) | 5,278          | 234           | 1,231                                        |
| Near-identical (this design)   | 5,137          | 256           | 1,166                                        |

The near-identical rule's gain is mostly aggregators: Jobgether's 192 listings fold to about 61. Their copies differ in one phrase, for example "based in Kenya" and "based in Canada".

## Goals

- One role posted in several places is one job: one Claude extraction, one match decision per profile, one Matches card, one webhook, at most one application.
- That job lists every place, each with its own apply link (else its posting link).
- The job qualifies when **any** of its places fits the profile's location settings.
- A user's earlier actions on any copy carry over to the merged job.

## Non-goals

- LinkedIn post roles (`kind = 'post_role'`). Their place lives in Claude's extraction, not in a column, and almost all their repeats come from different posts. This is a later, separate change.
- Fuzzy matching of any kind: embeddings, similarity scores, Claude judging pairs. The owner ruled Claude out.
- Merging roles that differ in anything but place.

## Anti-goals

- Hiding a real job by merging two different roles. A missed merge (a duplicate the user still sees) is acceptable; a wrong merge is not.
- Losing a place's apply link.
- Losing or contradicting a user's decision when copies merge or split.

## The rule: when two listings are one role

Two `kind = 'job'` jobs fold into one when **all** of these are equal:

1. **Company:** the company name, with case and runs of whitespace ignored.
2. **Title:** with case, runs of whitespace and the block's place words (below) ignored.
3. **Salary:** the structured salary (`salaryMin`, `salaryMax`, `salaryCurrency`, `salaryPeriod`). Owner: different salaries never merge.
4. **Workplace type** (remote, hybrid, on-site). A different type means a different role.
5. **Employment type and seniority:** `employmentType`, `contractType`, `experienceLevel`.
6. **Description:** `descriptionText` after blanking the block's place words, ignoring case and runs of whitespace.

Equal here includes both null. Only the place may differ: city, region, country, geo ids, and each copy's apply and posting URLs.

**The block** is the set of jobs equal on rules 1, 3, 4 and 5 and on the title with case, whitespace and **each job's own** location words ignored, so "Engineer – Austin" and "Engineer – Boston" share a block _(my call: the owner's rule is that only the place may differ)_. Within the block, rule 2 then compares titles with the whole block's place words blanked. Blocks are small: the largest on dev has 31 jobs.

**Place words** are taken only from the block's own location fields, never searched for in free text:

- each comma-separated part of every member's `location` (for example `Gdynia`, `Pomorskie`, `Poland`);
- the same part with LinkedIn's wrappers removed (`Greater …`, `… Metropolitan Area`, `… Area`, `… Metroplex`);
- every member's `city` and `state`.

A part is not a place word when it has fewer than 2 characters, or is a workplace word (`Remote`, `Hybrid`, `On-site`). Each place word is blanked as a whole word, case-insensitively, in every member's title and description. Every member is blanked with **the whole block's** set. Blanking each copy with only its own places breaks matches that strict comparison finds, for example two identical texts that both say "offices in Austin and Boston". We measured that on dev.

**Why the rule can't merge two different roles:** it never interprets text. Two descriptions can only end up equal if they differ solely at words that name one of the block's own listed places, and that is the owner's "only the place differs" rule. A common word that is also a place ("Reading", "Mobile") is blanked in every member alike, so it neither creates nor hides a difference. The errors go one way: a place spelled in the text differently from its location field ("Cracow" against "Kraków", "US" against "United States") stays visible, and those copies stay apart.

**Minimum text (my call):** a job whose description has fewer than 200 characters after cleaning never folds. There is too little text to tell two roles apart.

## Approaches considered

- **A. Fold the copies into one job (chosen by the owner).** The copies become sources of one normalized job, which gains a list of its places. Everything downstream keys on the job id, so one extraction, one match, one webhook and one card follow. Today's re-key and merge code already moves a source between jobs, marks an emptied job `merged` and moves decisions and views with it. The cost: place reading and matching go from one listing place to a list of places, and a copy whose text later changes must split back out.
- **B. A role group above unchanged listings.** It keeps listing data untouched and makes splitting trivial, but Matches, decisions, webhooks, email and the processor would all have to learn about groups, and Claude would still read every copy unless reuse was added.
- **C. Collapse only in the Matches list.** Rejected: it still makes N Claude calls, N match rows and N webhooks, and only hides the problem.

## Design

### Ingest: folding

- Folding happens where items link to jobs (`ingest/repositories/jobs.writer.ts`, `linkJob`), under the existing locks, deterministically, with no network and no vocabulary lookup. It is an exact comparison of stored fields, so ingest's "exact facts only" rule holds. The ingest README sentence that places fuzzy matching in Process and Match stays true, and the README gains a "Same role, other places" section.
- After an item links to its own-key job, the writer finds that job's block, recomputes every member's blanked fingerprint with the block's place words, and folds members with equal fingerprints into one **survivor**. The survivor is the member with a current extraction, then the one first seen earliest, then the lowest id, so an existing extraction, matches and decisions stay where they are and a prefilter-skipped copy never displaces a processed one.
- Folding a member moves its sources into the survivor with the existing move path (`leaveJob`): the emptied member becomes `merged` into the survivor with a recorded merge reason `fold` (a new column, _my call_), and its decisions and views move with it.
- **Decisions on a fold** _(owner)_. Decisions are per user (`job_decisions`, unique on user and job):
  - `applied` on any member carries over and wins.
  - A `dismissed` with any reason other than `location` carries over: the role, salary and stack are the same in every place.
  - A `dismissed` with reason `location` carries over, and is dropped later if a place the user never saw fits. A decision records the job's sources when it is written (`placeSources`, filled by a trigger). When the matcher qualifies a profile of that user through a place whose source is not among them, the dismissal is deleted and the job comes back to Matches. A decision from before this change has no list and compares by link time instead: a source linked after the decision counts as unseen. This is evaluated by the matcher, not at fold time, because only the matcher knows which place fits.
  - Views carry over as today.
- **A folded copy seen again** _(my call)_: `linkJob` finds the item's own-key job `merged` with reason `fold`. When the item still fingerprints into the survivor's group, it links to the survivor (following `mergedIntoId`) without reviving the merged job, copying decisions back or touching processing state. Only a copy that no longer matches revives its own job. Sightings never churn.
- **Splitting back:** when a copy changes so it no longer matches, for example its text or salary changed, it leaves the survivor for its own key's job. A `merged` job revives with a copy of its decisions and views, as it does today (`copyDecisionsBack`, `copyViewsBack`), and is processed like a new job (a Claude call). The group's job id never leaves the group _(my call)_: when the survivor's own original source is the one that changed, that source leaves for its own key's job as above, and the survivor's id, extraction, matches, decisions and webhook record stay with the copies that still match. When no copy is left, the survivor keeps its last source as today. A brand-new place word arriving in the block can also change fingerprints, so the block is always recomputed as a whole and the result depends only on its current members, never on arrival order.
- The item's own job key (`jobKey`) does not change. Exact-key joining (same ATS posting, same apply URL) still happens first, so copies of one apply link stay one job as today. Folding then joins jobs whose keys differ.
- A post role's `linkKeys` resolve to job keys. When the job a link key names is `merged`, readers follow `mergedIntoId` to the survivor.
- `remerge` keeps its per-field precedence for the job's columns, and a new `places` column holds the list (below).
- `NORMALIZER_VERSION` goes to 13 (main is at 12). After deploy, `db:renormalize` folds existing copies. It is safe to run while ingest runs, as today.

### The places list

`normalized_jobs.places` (JSONB, null on posts and post roles): one entry per source, in a stable order (first seen first), each with the source's raw item id, channel, `location`, `city`, `state`, `countryCode`, `regionCode`, `geoId`, `applyUrl`, `postingUrl` and `closed`. A job with one source has a one-entry list. The scalar location columns keep the precedence winner's value, so existing readers keep working until they move to the list.

### Process and facts

- A fold doesn't call Claude. The survivor keeps its extraction: the copies' descriptions are equal except for place words.
- Listing facts read every place in `places` (`facts/rules/listing.ts` and `resolveListingPlace` per entry) instead of the one listing place. `FACTS_VERSION` goes to 10.
- **Places the description names** _(my call, following the owner's "qualifies if any place fits")_: the extraction reads the survivor's text, so a remote scope or office place it took from a block place word ("based in Kenya") names only the survivor's own place. In a job with more than one entry in `places`, every extracted place (remote scope or office place) that resolves from one of the block's place words is replaced by all of `places`; places the text names that are not block place words stay. Today `combineOpenings` (`facts/rules/combine.ts`) lets the description's places override the listing's. This rule is what makes a Canada copy count when the survivor's text says Kenya. Matcher tests cover it.
- **Prefilter** _(my call)_: the country check (`prefilter/rules/check.ts`) passes when any entry in `places` passes. A fold that adds a passing place to a survivor the prefilter skipped sends it back to `pending`, so the processor reads it once. `PREFILTER_VERSION` goes up, and `db:recheck-skips` runs after `db:renormalize`.
- When a fold or split changes a job's places, its facts are rebuilt and it is rematched without a new extraction. How that rebuild is triggered is left to the builder (there is a facts-rebuild path behind `FACTS_VERSION`).
- A merged copy that was still `pending` for the processor is not processed: it is `merged`.

### Matching

The matcher already checks an opening's `places` list and passes when any place fits (`matcher/rules/location.ts`). With the list filled from every copy, "qualifies if any place fits" follows. `MATCHER_VERSION` goes up only if a rule's code changes; the builder decides.

### Web

The match detail already lists every posting behind a job (`job_postings`, `components/matches/job-postings.tsx`, with "place differs" marks and a "Merged · N postings" badge). That section is extended, not duplicated _(my call)_: each posting gains its apply link (else its posting link) and a closed mark, and the places that fit the profile are listed first. The applications view shows the same list. The card in the Matches list shows the first place that fits and "+N places". Built from `components/ui` per `apps/web/DESIGN.md`.

### Time and recency _(owner)_

Today's numbers stay as they are. Matches shows "New" for 12 hours after an exact posted time, the tabs are "Last 24 hours" and "7 days" by effective posted time (posted time, else the published date, else first seen), a webhook has no age limit but goes only for a job first seen after the profile was published, the webhook was turned on and the source's switch was turned on, and at most once per role per profile (`webhook_enqueue_match` already follows the merge chain). Application emails go only to post roles, which this change leaves out.

What changes is which time those gates read for a folded job. **For each profile, a folded job's time is that of the earliest place that fits that profile**: its posted time for "New" and the tabs, its source's first-seen time for the webhook's publish, webhook-on and switch gates (`profile_job_may_act`). The matcher stores that place's times on the match row (new columns, for example `placePostedAt` and `placeFirstSeenAt`), and the list functions, the "New" badge and the webhook gates read them, falling back to the job's own times when they are null (a job with one place, or a match decided before this change).

So a Canada copy posted this morning that folds into a US role posted three weeks ago is New, in the 24-hour tab and webhook-eligible for a Canada-only profile, and unchanged for a US profile. A job whose places all fit a profile behaves exactly as today.

### Webhook payload _(my call)_

The payload gains `places` (each with location, apply URL, posting URL, closed). Its top-level `applyUrl` and `postingUrl` become those of the earliest place that fits the profile, so a user's automation applies through a place that fits them. The webhooks README documents the change.

### Embeddings

Vectors exist per job. A `merged` job's vector stops mattering: readers skip `merged` jobs, as they already skip non-active ones. No backfill is needed.

## Verification

- Unit tests for the fingerprint: blanking with the block's set, the wrappers, whole words only, short parts, workplace words, minimum text, and each rule 1–6 refusing a merge when its field differs.
- Postgres tests for folding, survivor choice, decision carry-over (applied wins; a non-location dismissal carries; a location dismissal is dropped when a fitting place joins), a folded copy seen again linking to the survivor with no revive, splitting back with revived decisions (including the survivor's own source leaving), the per-profile place times on match rows and the gates reading them, arrival-order independence (the same members linked in different orders give the same jobs), and `db:renormalize` producing the same result as live ingest.
- A read-only report `db:role-folds -- [--days 14]`: listings, jobs after folding, the largest blocks, and blocks still split (company and title equal, fingerprints differ) with a word-level diff sample. Run before and after deploy. On dev's last 14 days it should land near the table above.
- Dev rollout check: after `db:renormalize`, qualified and review match rows for the window drop roughly as measured, and no folded group mixes workplace type or salary (by construction).

## Left to the builder

- How the facts rebuild and rematch are triggered after a fold or split.
- Whether ignoring punctuation (keeping digits) as well catches the remaining identical-word groups on dev (SecurityScorecard, Crossing Hurdles) without any wrong merge. Measure with `db:role-folds` before adopting it.
- Adding the places vocabulary's aliases as extra place words: a later improvement, not in this change.
- Index choices for the block lookup.
