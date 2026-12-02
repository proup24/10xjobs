# Email language: skill lists read as French, and gender-neutral wording

Date: 2026-12-02
Status: design, awaiting owner approval; no implementation yet
Changes: the posting-language detector (`apps/xjobs/src/modules/facts/rules/posting-language.ts`), the email writer and translator prompts (`apps/xjobs/src/modules/email/writer/`)

Two problems in the French emails that went out on dev on 2026-12-02. They are separate fixes in one spec because both decide what a non-English email says.

## Part 1: English posts read as French

### What happened

The eWebWorld post (role "Full-Stack Engineer (.NET)") is entirely English: two short opening lines, three blocks of `Label: value` lines and bulleted skills, one closing sentence and a hashtag line. Its facts say `postingLanguages = { codes: ["fr", "en"], confident: true }`. The email uses the first code, so the role got a French subject ("Candidature au poste de … chez eWebWorld"), a French fit line and the French template.

`detectPostingLanguages` joins runs of lines under 50 characters into one paragraph, splits it into sentence pieces and asks `franc` about each piece. On this post (reproduced locally with the real code):

| Piece                                                                                                                      | Chars  | `franc` top scores           | Result                        |
| -------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------- | ----------------------------- |
| "Hello LinkedIn! eWebWorld is Hiring! 1. Full-Stack Engineer (."                                                           | 62     | af 1.00, en 0.92             | af (24%, under the 25% share) |
| "NET) Experience: 5+ Years Location: Remote Contract: 6 Months (Extendable) Required Skills: • HTML, CSS & JavaScript • C" | 125    | **fr 1.00**, en 0.87         | **sure French**               |
| the other two role blocks and skill lists                                                                                  | 73–291 | fr 1.00, a rival within 0.06 | unsure, not counted           |
| "Interested candidates can share their updated CV at: hr@…"                                                                | 68     | en 1.00                      | sure English                  |

French holds 125 of the 255 detected characters (49%), English 68 (27%): `["fr", "en"]`. The post's prose is about 150 characters; one block of labels and tool names outvotes it. The code's own comment assumes "a bare list of tool names leaves almost none" (margin); this one cleared it by 0.13.

### Why it matters beyond email

`postingLanguages` is a role fact. The email picks its language from it, and the matcher's posting-language rule compares it with the profile's languages. A false `["fr", "en"]` still passes an English speaker (English is in the list), but a false French-only reading (`["fr"]`, when the prose is too short to count as English) fails an English-only profile ("missing the right jobs"); a not-confident reading is `unknown`, never a fail.

In the last 14 days on dev, 22 post roles and 38 listings read `["fr", "en"]`, and 98 post roles and 603 listings read `["fr"]`. Some of the `["fr", "en"]` ones are genuinely bilingual; how many are misreads like eWebWorld is not known yet (see "Checking the change").

### The fix: only prose votes

A posting's language is the language of its sentences, not of its labels and tool names. Before detection, lines that are not prose are left out:

- **List items:** a line starting with a bullet (`•`, `-`, `*`, `·`, `▪`, `✓`, `→`, an emoji used as a bullet) or a number and `.` or `)`.
- **Label lines:** `Label: value` where the label is at most three words (`Experience: 5+ Years`, `Location: Remote`, `Required Skills:`).
- **Tag lines:** a line made only of hashtags, or of words with no spaces inside joined tags (`hiring fullstackdeveloper dotnetdeveloper …`) _(builder: the rule that tells this from a short sentence)_.

Short prose lines still join into one paragraph as today, and everything after (sentence pieces, margins, the 25% share, close calls, the 200-character minimums) is unchanged. A post with less than 200 characters of prose is not confident, as any short text is today.

On eWebWorld that leaves "Hello LinkedIn! eWebWorld is Hiring!" and "Interested candidates can share their updated CV at: …": under 200 characters, so **not confident**. The email then uses English, the default for a not-confident post _(as today: `postLanguage` returns `en` unless the facts are confident)_, and the matcher treats the language as unknown, as it does for any short post.

A French post written as bullets with a French paragraph keeps French; a French post with no prose at all (only French bullets) becomes not confident and gets an English email _(my call: an English email to a French recruiter is the safe failure; a French email to an English recruiter reads as a mistake. If the check below shows many such posts, bullets in the post's own words can vote again with a lower weight)_.

### Checking the change

- `FACTS_VERSION` goes from 8 to 9 (the file's own rule), so the matcher's sweep re-decides every job with stale facts by itself (200 a minute).
- Before merging, a read-only comparison over the last 14 days of dev jobs (listings and post roles): old against new detector, every job whose `codes` or `confident` changes, grouped (fr → not confident, fr+en → en, …), with 20 samples of each group's text for the owner to read _(builder: a one-off script or test run; nothing written)_. The owner approves the groups before merge.
- The detector's fixtures (`posting-language.fixtures.testing.ts`) gain the eWebWorld post (not confident, or `en`), a French post with French bullets and a French paragraph (`fr`), and a bilingual post with prose in both (`fr`, `en`). Every existing fixture keeps its result unless the comparison shows it was wrong.

## Part 2: gender-neutral wording

### What happened

The French template was translated by Claude at 14:49 UTC: "Je serais ravi(e) d'échanger…". "ravi(e)" is French inclusive writing for "ravi or ravie"; the translator does not know the user's gender, so it wrote both. In an email it reads like a placeholder. The writer did the opposite in the French fit lines: "Ingénieur Fullstack avec 3 ans d'expérience…", the masculine noun, which is wrong for a woman.

### The fix: wording that does not depend on gender

_(owner, 2026-12-02: no gender question for now)_

- **Translator prompt** (`translate.ts`): write in the first person in a way that does not depend on the writer's gender; never write alternative forms (`ravi(e)`, `ravi·e`, `ravi/e`, `ravi-e`, `(ne)`, `·ne`); rephrase instead ("Ce serait un plaisir d'échanger…" for "Je serais ravi(e) d'échanger…").
- **Writer prompt** (`writer.prompt.ts`), for the fit line in a language that genders nouns or adjectives about the writer: the same rule. The applicant's position is not turned into a gendered noun about them; the line speaks of the experience instead ("Avec 6 ans d'expérience en développement fullstack…").
- Templates already saved are not re-translated: a translated template is the user's to edit (the owner's French template is edited by hand).
- No code check for these forms _(my call: the owner dropped the fit-line checks on 2026-12-02; this is a prompt rule, and the template editor shows every translated template)_.

### Not now

A per-user setting for how to be addressed (masculine, feminine, neutral wording), given to both prompts. Added only if neutral wording reads awkwardly in practice.

### Checking the change

No eval covers the writer or the translator. Before merging, a manual run, about 20 Claude calls: the default template translated into French, Spanish, Italian, Portuguese and German; fit lines for three French posts from dev. The owner reads them: no alternative forms, no gendered noun or adjective about the writer, natural text. The outputs go in the PR.

## Rollout

- Part 1: after deploy, the sweep re-decides the jobs whose facts changed; `db:match-shares` before and after, and the owner rereads the email language of the next non-English posts.
- Part 2: takes effect on the next translation and the next draft; nothing to run.

## My calls, for the owner to check

- List items, label lines and tag lines do not vote on the language.
- A French post with no prose gets an English email (the safe failure).
- The comparison over 14 days of dev jobs, owner-approved, gates the merge.
- No code check for alternative or gendered forms; prompt rules only.
- Saved templates are not re-translated.
