# Accept posts written in other languages

Date: 2026-12-04
Status: design, decided by the owner in conversation (2026-12-04); no implementation yet
Changes: the matcher's `postingLanguage` rule, the profile's job preferences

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

- The `languages` rule is unchanged either way.
- With the preference on, `postingLanguage` passes whatever the post's language, with the reason "you accept posts written in other languages (written in es)" so the decision still records what the post was written in. A not-confident or close-call reading passes the same way.
- With it off, `postingLanguage` behaves exactly as today (pass, fail, or unknown when the detector is not confident).

## Data

- `profiles.acceptsOtherPostingLanguages boolean NOT NULL DEFAULT false` in the Prisma contract (the only schema source). Existing profiles get `false`: nothing changes until a user turns it on.
- The column is not on the `profiles` trigger's exclude-list, so a change bumps `matchVersion` and the sweep re-decides that profile's matches by itself; no `db:rematch`.
- `MATCHER_VERSION` 14 → 15 (the rule's code changes), so every decision is redone once under the new rule; with every profile off, outcomes do not change.
- The matcher's `MatchProfile` gains the flag; the engine reads it with the other profile fields.

## Where it is set

On the profile's job preferences (`/preferences/profiles/[profileId]/job`, and the setup flow's job step, which share `JobForm`), in the languages field set under the language rows: a checkbox **Accept posts written in other languages**, with the description "Jobs still need the languages they ask for. Posts written in a language you don't list are no longer skipped." The setup review page lists it with the languages. Same validation and save path as the other job answers.

## Email

The email still follows the post's language _(owner, 2026-12-04)_: a Spanish post gets a Spanish email, from the user's Spanish template or a translation of the English one (`otherLanguages` as today). The profile's languages do not change that.

## Not changed

- Required languages, their levels and the `languages` rule.
- The posting-language detector.
- Matches revealed by turning the preference on follow the existing rule: a post is emailed only if it was first seen after sending was switched on and is under 3 days old, and webhooks fire as for any re-decided match.

## Tests

- `postingLanguage` with the preference on: a Spanish post passes (reason names `es`); a close call passes; not confident passes. Off: today's cases unchanged.
- `decide`: a Spanish post that requires fluent English qualifies for a fluent-English profile with the preference on and is rejected with it off; a Spanish post that requires Spanish is rejected either way by `languages`.
- Database: the column defaults to false; changing it bumps `matchVersion`.
- Web: the checkbox saves and reloads; the review page shows it.

## Rollout

1. After deploy, `db:match-shares -- --days 7`: unchanged, since no profile has the preference yet.
2. The owner turns it on for the profiles that want it and checks the newly qualified post roles in Matches the next day.

## My calls, for the owner to check

- The setting is per profile, next to the profile's languages.
- With it on, a not-confident or close-call posting language also passes.
- The checkbox's wording and description.
- `MATCHER_VERSION` is bumped even though outcomes do not change while every profile is off.
