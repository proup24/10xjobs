# Accept posts written in other languages

Date: 2026-12-04
Status: design, decided by the owner in conversation (2026-12-04); details locked for the plan 2026-12-04 (`docs/superpowers/plans/2026-12-04-posting-language-preference.md`)
Changes: the matcher's `postingLanguage` rule, the profile's job preferences, the Matches page's posting-language line

## Intent

A job's languages are two different facts, and the matcher already keeps them apart:

- **Required languages** (`requiredLanguages`): what the post asks the candidate to speak ("fluent English mandatory"), extracted by the processor. Rule `languages`.
- **Posting language** (`postingLanguages`): what the post is written in, detected by code. Rule `postingLanguage`.

Both must pass today, so a post written in Spanish is rejected for a profile that does not list Spanish even when it states that the work needs fluent English and the profile has it. In the 7 days to 2026-12-03 on dev, 12 post roles and 33 listings were rejected by the posting language alone while every stated requirement was met: LatAm remote roles where English is the working language ("Forward Deployed Engineer", "Software Engineer (Staff), Financial Platform & Infra"), next to local jobs that likely need the local language without saying so ("Desarrollador WordPress Junior", "Senior AI Engineer (m/w/d)").

Whether to take that trade is the user's, per profile _(owner, 2026-12-04)_.

## The preference

A new profile setting, **Accept posts written in other languages**, off by default.

| Preference        | A job qualifies on languages when                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Off** (default) | Every stated required language is met **and** the post is written in one of the profile's languages. Today's behaviour, unchanged.            |
| **On**            | Every stated required language is met. The language the post is written in never rejects, also when the post states no requirement _(owner)_. |

- The `languages` rule is unchanged either way. The prefilter does not read languages, so nothing upstream drops these jobs.
- With it off, `postingLanguage` behaves exactly as today (pass, fail, or unknown when the detector is not confident).
- With it on, `postingLanguage` first runs as today. A pass (the post is written in a language the profile lists) keeps today's reason, "posting is written in en, which you speak". Every other result (fail, a close call, not confident) becomes a pass, never unsure, with `detail: { acceptsOtherLanguages: true }` and the reason:
  - "you accept posts written in other languages (written in es)": the codes, then each close call as "one of da/nb", comma-separated, as today's fail reason lists them;
  - "you accept posts written in other languages (language not detected with confidence)" when the detector is not confident or found nothing.

## Data

- `profiles.acceptsOtherPostingLanguages boolean NOT NULL DEFAULT false` in the Prisma contract (the only schema source). Existing profiles get `false`: nothing changes until a user turns it on.
- The user writes it: `GRANT INSERT` and `GRANT UPDATE ("acceptsOtherPostingLanguages")` on `profiles` to `authenticated`, like the other job answers.
- Both functions that create a profile insert it: `create_profile_from_setup` (first profile) and `create_profile_from_draft` (a new profile from Preferences), each with `COALESCE(p."acceptsOtherPostingLanguages", false)` so a caller that omits the key keeps the default.
- The column is not on the `profiles` trigger's exclude-list, so a change bumps `matchVersion` and the sweep re-decides that profile's matches by itself; no `db:rematch`. On a published profile, like every matcher-read edit, it also resumes that profile's paused searches (`search_resumes`).
- `MATCHER_VERSION` 14 → 15 (the rule's code changes), so every decision is redone once under the new rule; with every profile off, outcomes do not change.
- The matcher's `MatchProfile` gains `acceptsOtherPostingLanguages: boolean`; the matcher repository reads it with the other profile fields.

## Where it is set

On the profile's job preferences (`/preferences/profiles/[profileId]/job`, and the setup flow's job step and the new-profile flow, which share `JobForm`), in the Languages field set under the language rows: a checkbox **Accept posts written in other languages**, with the description "Jobs still need the languages they ask for." _(owner, 2026-12-04)_. A checkbox, not a switch: it saves with the form (`apps/web/DESIGN.md`).

- It is a job answer (`JobAnswers.acceptsOtherPostingLanguages`), saved by the same paths as the other job columns (`jobColumns`, `toProfileWrite`) and read back by `fromProfile`.
- Setup and new-profile drafts saved before this change have no such key: the schema defaults it to `false`, so those drafts still load instead of starting the step over.
- The setup review page lists it after Languages: term "Posts in other languages", value "Accepted" or "Not accepted".

## Matches page

The page words each check again from its stored values (`libs/database/src/matches/checks.ts`), with language names instead of codes. A `postingLanguage` pass marked `acceptsOtherLanguages` reads "you accept posts written in other languages (written in Spanish)", close calls as "one of Danish/Norwegian Bokmål" _(owner, 2026-12-04)_. Not confident keeps the matcher's reason (it names no code).

## Email

The email still follows the post's language _(owner, 2026-12-04)_: a Spanish post gets a Spanish email, from the user's Spanish template or a translation of the English one (`otherLanguages` as today). The profile's languages do not change that.

## Not changed

- Required languages, their levels and the `languages` rule.
- The posting-language detector.
- Matches revealed by turning the preference on follow the existing rule: a post is emailed only if it was first seen after sending was switched on and is under 3 days old, and webhooks fire as for any re-decided match.

## Tests

- `postingLanguage` with the preference on: a Spanish post passes (reason names `es`, detail set); a close call passes; not confident passes; a post in a spoken language keeps today's reason and no detail. Off: today's cases unchanged.
- `decide`: a Spanish post that requires fluent English qualifies for a fluent-English profile with the preference on and is rejected with it off; a Spanish post that requires Spanish is rejected either way by `languages`.
- Database: the column defaults to false; the owner can set it on a published profile and that bumps `matchVersion`; both creation functions store it, and default it when the key is missing.
- Matches page: the accepted line names the language; a close call names each member.
- Web: the checkbox saves and reloads; an old draft without the key still loads; the review page shows it.

## Rollout

1. After deploy, `db:match-shares -- --days 7`: unchanged, since no profile has the preference yet.
2. The owner turns it on for the profiles that want it and checks the newly qualified post roles in Matches the next day.

## Owner calls (2026-12-04)

- The setting is per profile, next to the profile's languages.
- With it on, a not-confident or close-call posting language also passes.
- Wording: label "Accept posts written in other languages", description "Jobs still need the languages they ask for."; Matches line "you accept posts written in other languages (written in Spanish)".
- `MATCHER_VERSION` is bumped even though outcomes do not change while every profile is off.
- One PR carries the build, this spec's updates and the plan.
