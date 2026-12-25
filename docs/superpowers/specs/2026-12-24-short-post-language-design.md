# Posting language on short posts

Status: approved by the owner on 2026-12-24; the short-text rule was made stricter with the owner the same day, after the code review.

## Why

On 2026-12-24 the fullstack profile (speaks `en` and `fr`, "accept posts in other languages" off) qualified a Vietnamese LinkedIn post role, `01a2a785-70c8-766b-ac10-9f3517345e58`. The `postingLanguage` rule ran, but the detector returned "not confident", which the matcher reads as `unknown`, and `unknown` does not block a match.

The post has 223 characters. The detector judges each sentence piece and needs 200 characters it is sure of:

| Piece (characters)                   | Call            |
| ------------------------------------ | --------------- |
| `Biết nói gì giờ taaaa` (21)         | too short       |
| `Merry Christmas! Mãi keo…` (55)     | unsure          |
| `À tiện thể, em vẫn đang tìm…` (120) | sure Vietnamese |
| `Alten VMO Remote Hiring` (23)       | too short       |

Sure characters: 120, under 200, so the Vietnamese call was thrown away.

On dev over the last 30 days, a language the detector named and the profile does not speak was always rejected (about 16,200 decisions). 144 jobs were qualified or in review with an unknown posting language. A rough text filter over them found only this one in a language the profile does not speak; it may have missed some.

## Goals

- A short post whose sure sentences all agree on one language gets that language.
- The post above is rejected for a profile that does not speak Vietnamese.

Non-goals: posts with under 100 sure characters, and any change to the matcher rule, the preference or the extraction prompt.

Anti-goal: rejecting a post in a language the user speaks because a short text was misread.

## Approaches

1. **Trust short posts when the evidence agrees (picked by the owner).** Code only, no Claude cost. Very short posts can still slip through.
2. **Ask Claude for the language during extraction.** Covers shorter posts, but needs a prompt change, an eval run and reprocessing.
3. **Send every unknown to review.** Nothing slips through, but ordinary short English posts would need checking by hand.

## Design

All in `detectPostingLanguages` (`apps/xjobs/src/modules/facts/rules/posting-language.ts`). How pieces are split and judged does not change.

| Sure or close-call characters | Result                                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 200 or more                   | as today                                                                                                                |
| 100 to 199                    | confident only when there is exactly one sure language, no close call and a clear lead (below); otherwise not confident |
| under 100                     | not confident                                                                                                           |

- The early exit on the whole text's length drops from 200 to 100 characters too.
- Pieces the detector is unsure of are ignored, as today. They do not block the short result.
- Any close call (Danish or Norwegian, Croatian or Serbian) keeps a short post not confident.
- **Clear lead (100 to 199 only):** at least 100 characters must sit in pieces whose language scores 0.10 or more above every rival (0.06 is enough in longer texts). Two short English recruiter posts in the review read as French by 0.06 to 0.08. A sure piece with a smaller lead does not count towards the 100, but still blocks the result when it names another language.
- **Danish and Norwegian** are never sure at 100 to 199: one Danish sentence reads as surely Bokmål.
- Known limit: a short English post that is mostly a list of Indian cities can still read as French (lead over 0.12). The merge gate shows whether real posts do.
- `FACTS_VERSION` goes up by one from its value at build time (16 today). `MATCHER_VERSION` stays: its rule is unchanged.
- The posting-language paragraph in the matcher README and the detector's comments describe the new rule.

### Effect on emails

- **Post language:** a short post now confidently French gets its email in French where it defaulted to English, following the existing template and translation settings.
- **Outgoing check:** the sender runs the same detector on the finished email and holds it as `wrong_language` when a confident result differs from the expected language. Emails with 100 to 199 sure characters now get that check instead of passing unchecked.

## Checks

Tests:

- The post above gives `vi`, confident; the matcher rejects it for an `en` + `fr` profile.
- Short English and short French prose give their own language.
- A short text with two sure languages, and one with a close call, are not confident.
- Under 100 sure characters is not confident. Both boundaries (100 and 200) are covered.
- An outgoing short email in the expected language still passes.

A throwaway version of the rule gave `vi` for the post, no wrong language on 16 other real short posts (some cut to about 170 characters), and passed the 74 existing detector tests.

**Merge gate:** before merging, run `db:language-compare -- --days 30` on dev, while it still holds the old facts. Read the samples of every `not confident → <language>` group other than English. Merge only if no post is given a language it is not written in. If one is, bring it back to the owner before changing the threshold.

## Rollout

- One PR.
- The version bump makes stored facts stale, so they are rebuilt and their jobs matched again. That adds database load, and slice 28 (match sweep disk IO) is changing how this works. Merge after slice 28's PR 2 is live and checked, or together with another facts version bump if one comes first.
- After the deploy: if the job above is still within the re-match window, it should be rejected with "posting is written in vi, which you don't speak". Otherwise check the next short foreign-language post.

## Left to the builder

Constant names, the test texts, and how the short case is laid out in code.
