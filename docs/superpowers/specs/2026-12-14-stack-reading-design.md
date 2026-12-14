# Stack reading: frameworks as languages, platforms as main

Date: 2026-12-14. Owner decisions in the slice 25 brainstorm, 2026-12-14. Roadmap entry: [25: Stack reading](../../roadmap/phase-3-find-quality/25-stack-reading.md).

Builds on the [stack matching spec](2026-12-12-stack-matching-design.md) (rules 1 to 3, live since PRs 243 and 245). Takes the place of its plan's Part C (Task 7), which location PR 3 (#246) shipped without.

## Why

Of the owner's 92 stack dismissals in the last 30 days on dev, 11 still qualify under the stack rules. On the owner's fullstack profile (main TypeScript, Node.js, React, Next.js, NestJS, React Native, Python, FastAPI), the stack check of each reads:

- **Framework standing in for its language (5):** four .NET jobs read with `dotnet` as `main` next to React or JavaScript, and a Rails job read with `rails` next to React and JavaScript. Rule 1 passes them because React or JavaScript is a covered main. Rule 2 ignores them because `dotnet` and `rails` are not languages (`isLanguage` false). They qualify with "Missing: dotnet, …".
- **Platform jobs (3):** Twilio Flex (main JavaScript or TypeScript, React; Twilio Flex only `must`), NetSuite (main JavaScript, Node.js, uncoded SuiteScript 2.x), SharePoint (main uncoded SPFx, JavaScript, TypeScript, React). Rule 1 passes them on the JavaScript and React mains.
- **Not a stack reading problem (3):** the "Azure DevOps" job is read as main Python, FastAPI or Flask (missing only Git, Azure DevOps, Docker), so no stack rule catches it; one fully covered TS/JS game job; one Node.js/Angular job missing only Angular.

`tech_tags` on dev already holds the links a framework rule needs: `dotnet → csharp`, `rails → ruby`, `spring → java`, `laravel → php`, `django`, `flask`, `fastapi → python`, `nodejs → javascript`, `nestjs → typescript` (with `rest`, `nodejs`). `aspnet` implies nothing. The JS front-end tags (`react`, `angular`, `vue`, `svelte`, `nextjs`, `express`, `react_native`) imply no language. Vendor platforms (`salesforce`, `sap`, `servicenow`, `power_platform`, `mendix`, …) imply nothing.

## Goals

- A .NET, Rails, Spring or Laravel job rejects a profile without C#, Ruby, Java or PHP, even when its front end is covered.
- A job built on a platform (Twilio Flex, NetSuite, SharePoint, Salesforce, …), read after this change, rejects by rule 1 a profile whose main stack does not include the platform.
- Both reasons name the technology, as the stack rules already do.

## Non-goals

- Schema v6: `importance`, `domain` and `years` stay in v5, unused by the matcher.
- Rereading old jobs. Jobs read before the prompt change keep their old `main`.
- Limiting how many `main` requirements a reading lists (owner, after the builder check): 18 of the 94 listing golden cases are labelled with 4 to 6 mains, and a "1 to 3 main" sentence would fight the 0.90 main-stack bar. No case here needs it: extra mains only make rule 1 more lenient.
- Kotlin or Scala profiles against Spring jobs (owner accepts the gap for now): `spring → java` makes a Kotlin-only profile reject Spring jobs. No profile on dev has Kotlin or Scala. If one appears, a framework unit is also covered by any language of its `family`.
- A list of platform families in the prompt, or a definition of "built on".
- The "Azure DevOps" job and the two "other" dismissals.

## Anti-goals

- Rejecting good jobs. A missing `implies` link must only miss a reject, never cause one; an uncoded technology never triggers rule 2.
- More review: the stack's review share stays where it is.
- A second paid eval run for the email key.

## Approaches considered

For the framework rule:

- **A. Use every `implies` link from a framework to a language (chosen, owner).** One rule with no list in code. It also covers Node.js, NestJS, Django, Flask and FastAPI: a Python-only profile rejects a job requiring Node.js ("requires nodejs (javascript)"). Its limit is the vocabulary: a framework with no link is not caught (the safe direction), a wrong link wrongly rejects (links only come from a migration or `db:vocab` review).
- **B. A fixed list (.NET, Rails, Spring, Laravel).** Narrower and safer for backend profiles facing Node.js jobs, but a list in code that goes stale.

For the platform reading:

- **One sentence, the model judges "built on" (chosen, owner).** Short prompt; a borderline job (a Shopify app in Node and React) may sometimes read Shopify as `main` and reject a TypeScript profile. Caught by a rollout check; a boundary sentence can follow as its own change if it recurs.
- **A boundary rule** (the platform is `main` only when the daily work is configuring or extending the product inside it; a job that calls its API keeps its language as `main`). More precise, more prompt text; owner found it too tricky.

For shipping: **two independent PRs from `main`** (chosen): the matcher change needs no eval and ships first; the prompt change waits for the paid eval. One PR would hold the matcher fix behind the eval.

## Decisions

### Matcher (PR 1)

1. **Rule 2 covers frameworks.** A `main` or `must` unit fails rule 2 when every member is either a language (`isLanguage`) or a technology whose `implies` includes a language, and the unit is not covered by your technologies, counting a framework member as covered when you have its framework code or any language it implies. Everything else about rule 2 stays: groups pass when `min` members are covered, an uncoded member keeps the unit out of rule 2, an unsure unit makes the fail unsure.
   - You have the language but not the framework (C# without .NET): the unit is not a rule 2 fail; it passes with "Missing: dotnet" as today.
   - A group "Spring or Node.js": passes when you have Java or JavaScript (or Spring or Node.js).
   - Only `implies` entries that are languages count. `nestjs → rest, nodejs, typescript` counts through `typescript`.
2. **Reason.** A framework names its language: "requires dotnet (csharp), which is not in your skills"; a language stays as today ("requires java, …"). A framework required next to its language lists both: "requires csharp, dotnet (csharp), which are not in your skills" (builder may tidy the wording; my call: no deduplication logic). The labels in `detail.missingLanguages` follow the same form, so cards and webhooks show it as they show languages today.
3. **Vocabulary.** A migration adds `aspnet → csharp`. Nothing else: the JS front-end frameworks stay unlinked (my call, the owner did not object: front-end frameworks are usually the second half of a fullstack job, and linking them would make backend profiles reject them). Seeds match the migration.
4. **`db:vocab techTags approve` asks for the implied language** when approving a tag that is not a language (my call): an optional `--implies <code>` flag, so the link is decided when a person looks at the tag. Approving without it keeps today's behaviour.
5. **`MATCHER_VERSION` 18 → 19**; the sweep re-decides every match. No schema or reading change.
6. The matcher README "Tech stack" section and the reason examples are updated.

### Reading (PR 2)

7. The `techStack` section of `system.prompt.ts` (which `post-system.prompt.ts` includes unchanged, so both channels get it) adds, under `kind: "main"`:
   - "When the job is built on a platform or product (Twilio Flex, NetSuite, Salesforce, Shopify, SAP), that platform is `main`; JavaScript or React used to customise it is `must`."
     The importance bands and the rest of the section stay (v5). The existing main and group examples stay. No sentence on how many mains (see Non-goals).
8. **Golden cases** for the Twilio Flex and NetSuite postings (description text copied from the dev raw items of jobs `01a1f043-1042-762a-be20-963823a051bb` and `01a1e43b-8a5e-768f-a22b-a993747b5abe`), labelled with the platform as `main` (Twilio Flex; NetSuite with SuiteScript) and JavaScript, TypeScript, React, Node.js as `must`. The owner reviews both labels before the eval (only reviewed labels count). The listing golden bars must hold.
9. **The golden scorer compares uncoded mains by text** (my call, after the builder check): today `scoreMainStack` and the kind check skip uncoded labels, so the two new cases could never fail on the platform. Uncoded `main` labels match a reading's uncoded `main` by case-insensitive text (the builder picks the normalisation). If this moves the existing bars, the builder reports by how much before merge.
10. **One paid run for the email key (owner).** Automatic sending stays off until both PR #250 (quote markdown) and this PR have merged; then one `processor:eval -- --posts` run (about $3) covers both and prints the new `EMAIL_SENDING_KEY`. The prompt PR's own listing eval runs before merge as usual.

## The cases (tests)

Profile: owner's fullstack (main TypeScript, Node.js, React, Next.js, NestJS, React Native, Python, FastAPI) unless stated.

| Job reading                                         | Profile                | Outcome                                      |
| --------------------------------------------------- | ---------------------- | -------------------------------------------- |
| main dotnet, react                                  | fullstack              | reject, rule 2: requires dotnet (csharp)     |
| main rails, react, javascript                       | fullstack              | reject, rule 2: requires rails (ruby)        |
| main dotnet, react                                  | fullstack + csharp     | qualified, Missing: dotnet                   |
| main csharp, dotnet                                 | fullstack              | reject, rule 2, both named                   |
| main nodejs, react                                  | Python, FastAPI, React | reject, rule 2: requires nodejs (javascript) |
| main react; must express                            | Python, FastAPI, React | qualified, Missing: express (no link)        |
| group "spring or nodejs" (min 1)                    | fullstack              | passes rule 2 (javascript)                   |
| main aspnet                                         | fullstack              | reject, rule 2: requires aspnet (csharp)     |
| main Twilio Flex (uncoded); must JS, TS, React      | fullstack              | reject, rule 1 (reading is a golden case)    |
| main SuiteScript, NetSuite (uncoded); must JS, Node | fullstack              | reject, rule 1 (reading is a golden case)    |

## Shipping

Never stacked: PR 2 opens from `main`, independent of PR 1; either may merge first, though PR 1 is expected first.

1. **PR 1, matcher.** Rule 2, reason, `aspnet` migration (advance the migration ref hash and regenerate `database.types.ts` if the migration tooling needs it), `db:vocab --implies`, `MATCHER_VERSION` 19, README.
2. **PR 2, reading.** Prompt sentence, golden cases, scorer change, prompt spec test. Listing eval before merge.
3. After #250 and PR 2 have merged: one `--posts` run, owner sets the new `EMAIL_SENDING_KEY`.

## Rollout checks

After PR 1 deploys and the v19 sweep finishes:

- The 11 dismissals re-decided on the fullstack profile: the four .NET jobs and Rails reject by rule 2; the other six unchanged.
- Stack review share (`db:match-shares`) not above today's (about 850 of 3,028 reviews, of about 109k decisions).
- Every match that moved from qualified to rejected by a framework rule 2 reason, counted by framework and profile; a sample read by eye for wrong rejects (Node.js against Python-only profiles especially).

After PR 2 deploys, on jobs read from then on (allow a few days):

- New Twilio Flex, NetSuite and SharePoint-type jobs reject by rule 1.
- Every new reading with a platform as `main` is spot-checked for being a platform job (watch for Shopify-app or Salesforce-integration jobs read as platform-built).
- 20 recent readings have sensible mains.
- `db:vocab techTags list` for new uncoded technologies worth approving (with `--implies` for frameworks).

## Left to the builder

- Exact reason and label wording within the examples above.
- How the matcher loads the language links (from `TechInfo.implies` filtered by `languages`, or a new map).
- The golden case files' layout and labels beyond `main` and `must`.
- Whether `db:vocab --implies` takes one code or several.
