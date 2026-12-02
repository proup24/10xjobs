# Email language: skill lists read as French, and gender-neutral wording

Date: 2026-12-02
Status: approved 2026-12-02 (list rule narrowed to short lines, owner decision); plan in `docs/superpowers/plans/2026-12-02-email-language-and-neutral-wording.md`
Changes: the posting-language detector (`apps/xjobs/src/modules/facts/rules/posting-language.ts`; also read by the send-time language check in `email-send.service.ts`), the email writer and translator prompts (`apps/xjobs/src/modules/email/writer/`)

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

In the last 14 days on dev (facts by `updatedAt`, read 2026-12-02), 22 post roles and 40 listings read `["fr", "en"]` (58 and 15 more read `["en", "fr"]`, which already gives an English email), and 98 post roles and 705 listings read `["fr"]`. Some of the `["fr", "en"]` ones are genuinely bilingual; how many are misreads like eWebWorld is not known yet (see "Checking the change").

### The fix: short list and label lines do not vote

A posting's language is the language of its sentences, not of its labels and tool names. Today a line of 50 or more characters is judged on its own and a run of shorter lines is joined into one paragraph; the eWebWorld block that read as French is such a run. Before the runs are joined, short lines (under 50 characters, the existing `MIN_PARAGRAPH`) that are not prose are left out:

- **List items:** a line starting with a bullet (`•`, `-`, `*`, `·`, `▪`, `✓`, `→`, an emoji used as a bullet) or a number and `.` or `)`.
- **Label lines:** `Label: value` where the label is at most three words (`Experience: 5+ Years`, `Location: Remote`, `Required Skills:`, `Lieu : Paris`).
- **Hashtag lines:** a line where every word starts with `#`. A line of joined tags without `#` (`hiring fullstackdeveloper dotnetdeveloper …`) gets no rule: franc scores it Danish 1.00, Afrikaans 0.99, Bokmål 0.98, English 0.97, inside the 0.06 margin, so it is already unsure and does not count _(owner, 2026-12-02: a joined-word rule would catch German compounds)_.

A line of 50 or more characters still votes on its own, as today, whatever it starts with: a long bullet is usually a sentence ("• Concevoir et développer des API REST pour…"). Everything after (sentence pieces, margins, the 25% share, close calls, the 200-character minimums) is unchanged.

_(owner, 2026-12-02: short lines only. Leaving out every list item and label line, whatever its length, would leave about 600 of the ~16,700 confident jobs of the last 14 days under 200 characters (472 English, 30 German, 23 Spanish, 13 French listings), and a not-confident French or German listing passes an English-only profile; leaving out short ones only leaves 11. Estimates by line length in SQL; the comparison below gives the real counts. If it shows long tool-list bullets misread, a fallback is added before merge: leave out every list item, and count the long ones again only when the rest is under 200 characters.)_

On eWebWorld every bullet and label is short, which leaves "Hello LinkedIn! eWebWorld is Hiring!", "Interested candidates can share their updated CV at: …" and the unsure tag line: under 200 characters, so **not confident** (checked with the real code). The email then uses English, the default for a not-confident post _(as today: `postLanguage` returns `en` unless the facts are confident)_, and the matcher treats the language as unknown, as it does for any short post.

A French post written as short French bullets with a French paragraph keeps French. A French post of short bullets only becomes not confident and gets an English email _(my call: an English email to a French recruiter is the safe failure; a French email to an English recruiter reads as a mistake)_.

The send-time language check (`email-send.service.ts`) runs the same detector on the rendered email body; a rendered default template, in English or in French, still reads as its language (checked with the real code), since its lines are prose.

### Checking the change

- `FACTS_VERSION` goes from 8 to 9 (the file's own rule), so the matcher's sweep re-decides every job with stale facts by itself (200 a minute).
- Before merging, a read-only comparison over the last 14 days of dev jobs (listings and post roles): the stored (version 8) facts against the new detector on the same text, every job whose `codes` or `confident` changes, grouped (fr → not confident, fr+en → en, …), with 20 samples of each group's text for the owner to read. It is a read-only script, `db:language-compare`, that the owner runs against dev with `XJOBS_ALLOW_REMOTE_DB=1` (it writes only to `tmp/`) _(owner, 2026-12-02)_. The owner approves the groups before merge.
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

- Short (under 50 characters) list items, label lines and hashtag lines do not vote on the language; long lines still do _(owner-approved 2026-12-02)_.
- A French post with no prose gets an English email (the safe failure).
- The comparison over 14 days of dev jobs, run by the owner and approved, gates the merge.
- No code check for alternative or gendered forms; prompt rules only.
- Saved templates are not re-translated.
