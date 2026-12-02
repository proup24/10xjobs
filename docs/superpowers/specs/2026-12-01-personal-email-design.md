# Phase 4 slice 05a: Personal email

Date: 2026-12-01
Status: design, awaiting owner approval
Builds on: [send email design](2026-11-29-send-email-design.md) (slice 05, all merged; sending is live on dev since 2026-12-01 06:19 UTC)

## Intent

Slice 05 sends every qualified post with a stated address the same email: the owner's example, with only `{role}`, `{name}` and `{linkedin}` filled in. That is the generic email the project's anti-goals warn about. A recruiter should see that the sender read their post.

This slice makes each automatic email answer its post: the company and the exact role title they posted, the subject line the post asks for, one line on why the user fits, and the email in the post's language. It also finds the questions a post asks. A required question with no answer holds the email instead of sending it without one. Answering those questions is the job of the answer bank, a later project; this slice saves them for it.

The rest of the email stays the user's own fixed text _(owner)_.

## Goals

- Every automatic email names the company (when the post names one) and the role title as posted, in the subject and the body _(owner)_.
- A post that requires a subject line gets exactly that subject, its blanks (`[Your Name]`, `[Years of experience]`) filled from what we know about the user _(owner)_.
- One line per email on why the user fits, written per post _(owner)_. The technologies it names are picked by code and given to Claude; the line itself is Claude's, unchecked _(owner, 2026-12-01; no check at all, owner, 2026-12-02)_.
- A post in French (or any language) gets an email in that language _(owner)_.
- The questions a post asks are found, saved and marked required or not _(owner)_.
- Code checks every written email before it can send; one that fails is held with its reason, never sent _(owner, approved)_.

## Non-goals

- The answer bank and its answer review screen: a separate project, which uses the questions this slice saves _(owner)_.
- A resume tailored per job (Phase 6).
- Personalizing hand sends ("Also email" on a rescue): they keep today's template rendering (see "Hand sends").
- An eval for the writer, and a sending key for it _(owner: "no evals" for now)_. The code checks below are the safeguard.
- Changing the post extraction prompt, schema or model: that would turn sending off until a new passing eval (approach B, rejected).
- Changing the rules for when an email is sent (slice 05's `post_email_block`), except the new hold.

## Anti-goals

- An email that states something about the user that their profile doesn't show.
- An email with a blank, a bracket or a placeholder left in it, or with a guessed answer to a required question.
- An email in a language the recruiter didn't write in, or a mix of two.
- An email whose subject ignores the one the post demanded.
- Sending stopping because of this slice (the sending key stays valid).

## Constraints

- Sending is live and stays live while this is built _(owner, option C)_: automatic emails keep going out with today's template until this ships. The owner judges content from the first real emails.
- The post extraction key (`EMAIL_SENDING_KEY`) must not change. Nothing here touches the post prompt, schema or model.
- Claude is called from the engine through `claude -p` (`apps/xjobs/src/modules/processor/models/claude/runner.ts`), on the owner's subscription. The email worker runs on the hosted engine, which already has the Claude credentials.
- The user's resume is a stored PDF that nothing reads. What we know about the user is the profile: `users.name`, the LinkedIn contact, `profiles` (position, years of experience, notice period, locations, languages, salary) and `profile_skills` (technologies).
- The post's languages are already detected by code (`postingLanguages` in the role facts, `apps/xjobs/src/modules/facts/schema/facts.ts`).
- Logs never contain addresses, subjects, bodies or question texts (slice 05 rule).
- Multi-tenant conventions: user rows carry `userId` with RLS; the Prisma contract is the only schema source; UI follows `apps/web/DESIGN.md`.

## Approaches

**Where Claude reads the post's application instructions and writes the fit line:**

- **A. A writing step before send (chosen, owner).** One Claude call per automatic email reads the post text, the user's profile and the role's facts, and returns structured slots: the company, the title as posted, a required subject if any, the fit line, and the questions. Code renders the user's template with those slots and checks the result. Leaves the post extraction untouched, so sending stays on with no eval; costs one call per email (a few a day). Instructions are read only for posts about to be emailed.
- B. Add the instructions to the post extraction. Every post gets them, but the sending key changes: sending goes off until new golden labels, a passing $3 eval and a reprocess. Rejected for now; it may follow with the answer bank if Matches needs instructions on every post.
- C. A separate instructions step after matching, plus the writer at send time. Instructions for every matched post without touching the key, but two new Claude steps to build and keep healthy. Rejected.

## How it works

### The writer returns slots, code writes the email

The writer never writes the whole email. It returns, as JSON against a schema:

| Slot              | What                                                                                                 | Checked by code                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `company`         | The hiring company's name as the post gives it, or null                                              | Appears in the post text (case-insensitive), or null                                                                                                |
| `titleAsPosted`   | The role title exactly as the post words it                                                          | Appears in the post text; else code uses Extract's role title                                                                                       |
| `requiredSubject` | `{ quote, filled }` when the post requires a subject line, else null                                 | `quote` appears in the post; `filled` is `quote` with each blank replaced (see "Required subject"); no `[`, `]`, `{`, `}`, `<`, `>` or `_____` left |
| `fit`             | One sentence on why the user fits, built around the technologies code picked (see "The fit line")    | None _(owner, 2026-12-02)_                                                                                                                          |
| `questions`       | Each question or request the post makes of applicants: `{ quote, required: yes / no / unsure, why }` | Each `quote` appears in the post                                                                                                                    |

Code then renders the template (below). The fixed text is the user's, character for character, so only the slots can be wrong, and the slots are what the checks cover.

### The fit line

_(owner, 2026-12-01)_

- **Code picks the technologies, not Claude.** From the role's `techStack` facts, take the `main` and `must` technologies that the profile's `profile_skills` also lists. Keep the top 2, ordered by the post's importance, then the profile's mastery. None shared: the line names no technology and speaks to the role instead.
- **Claude writes the sentence** around those technologies. It may also draw on the rest of the profile (position, years of experience) and the post. Anything beyond the picked technologies and the years is not checked _(owner: "fine for now")_. The prompt tells Claude to use only the profile and the post, never to invent experience.
- **No check** _(owner, 2026-12-02)_. The fit line goes out as Claude wrote it. The first build checked it (the picked technologies named, no other `tech_tags` term, every number equal to the years, one line within 300 characters), and on its first morning on dev it held every email: the position "Fullstack Engineer" is itself a `tech_tags` spelling, and the vocabulary is built for search recall (role words such as Backend or Mobile, plain words such as skills, dashboard or tests), not as a list of technology claims. The safeguards left are the prompt (only the profile and the post, never invented experience) and the checks on the rendered email (nothing unfilled, the language).

### Template

- New placeholders: `{company}` and `{fit}`, beside `{role}` (now the title as posted), `{name}` and `{linkedin}`.
- **Optional parts** (my call): a template may wrap text in `[[ ... ]]`. A part whose placeholders have no value is dropped whole, so `Reaching out about the {role} role[[ at {company}]]` reads right with or without a company. A placeholder outside an optional part that has no value holds the email, as today.
- **Templates per language** _(owner)_: a user template and a per-profile override each exist per language (ISO 639-1).
- **New default template** _(owner, 2026-12-01)_: the owner's example with the new slots. The fit line replaces "The role aligns with my expertise…", and a company sentence appears only when the post names the company. The owner's saved template on dev is not rewritten; the owner updates it in the editor.

  ```
  Subject: Application to {role}[[ at {company}]]

  Hi there,

  Reaching out regarding the {role} position[[ at {company}]] you posted on LinkedIn.

  [[{fit}]] [[Based on your needs, I believe I can bring real value to {company}.]]

  I have attached my resume to this email, find me on LinkedIn and feel free to connect: {linkedin}

  I'd love to chat with you and your team about the role!

  Best,
  {name}
  ```

- **Which template** (my call): the most specific one in the post's language: the profile's override in that language, else the user's in that language. With none, the setting below applies to the template that would be used in the default language (the profile's override if it has one, so a profile's translated template is saved as that profile's override).
- **No template in the post's language** _(owner: the user chooses; default translate)_: a per-user setting, `translate` (default) or `use my template as is`. Translate: Claude translates the user's template once into that language, keeping placeholders and optional parts; it is saved as the user's template for that language, marked "translated", shown in the editor to edit, and reused. The translation is checked: the same placeholders and optional parts as the source; a translation that fails is not saved and the email is held (`translation_failed`) (my call). `Use my template as is`: the whole email, fit line included, is written in the template's language; only a required subject stays as the post wrote it.
- The editor's preview fills the new slots from a sample.

### Which language

The post's language is the role facts' `postingLanguages`: the first code when `confident`. Not confident, or no code: the user's default template language (English). The language check runs on the whole rendered body with the facts' detector (`posting-language.ts`; it needs 200 characters, which a full email has; the fit line alone is too short) (my call). A body whose detected language is not the expected one fails the check; a body too short or not confident passes.

### Required subject

When the post requires a subject line, it replaces the template's subject. Blanks are filled from: `users.name`, the profile's position, years of experience, notice period, the role title as posted, and the company (the profile stores accepted places, not where the user lives, so a location blank is a question). A blank none of these fills makes the email **held for answers** (below), with the blank saved as a required question. A blank is never guessed and never sent empty _(owner)_.

### Questions

- **Required with no answer: hold** _(owner)_. "Required" means the post says so ("must include", "applications without X are ignored"). The email is held for answers; the post shows in Matches so the user can apply by hand; the questions are saved.
- **Optional, unsure or unstated: send** _(owner, for now; may change)_. The email goes out without answering them; the questions are still saved, with their `required` value and `why`, so the rule can be tightened later.
- Until the answer bank exists, no question is answered in the email (my call: answering from the profile is the answer bank's job, with its own review). A required question therefore always holds.
- Saved in a new owner-readable table, one row per question: user, email row, post job, quote, required, why, created time. The answer bank project adds the answers and the review screen.

### Held for answers, and held by a failed check

A written email that fails any code check, or has a required question or blank with no answer, is **held**: the email row keeps its draft and a reason (`needs_answers`, or the failed check's code), is not sent, and the post appears in **Matches** at once (not Email pending), with the reason shown, so the user can apply by hand _(owner)_. The role gets its `match.qualified` webhook with that reason, as slice 05 does for a role that can't be emailed.

If the user applies by hand from Matches, the held email is cancelled (my call: the recruiter must never get both). Whether a held email can be sent later is the answer bank's business; this slice only keeps it.

A held row counts toward no limit (nothing was sent) and keeps the one-live-row-per-post rule: the post's other roles are not emailed (my call: a post's required questions usually apply to all its roles, and one email per post stands).

A `company` that fails its check is dropped, not held: the optional parts holding it fall away and the email sends (my call: the company is "if stated", and a spelling difference shouldn't hold an email). The title has its own fallback (Extract's title); every other failed check, the fit line's included, holds.

### When the writer runs

Before the claim, not inside it (my call): the claim's Gmail step is bounded at 4 minutes and a Claude call can take a minute. A pending automatic row that would send now is **drafted** first: the writer runs and code checks its slots; the slots, the language and the check result are stored on the row. The claim then renders the user's template with the stored slots at send time (no Claude call), runs the checks on the rendered email, and sends it. A template edit between draft and send therefore needs no redraft: the slots don't depend on the template. A Claude error (timeout, bad JSON, usage limit) retries the draft later; after 5 tries the row is held (`draft_failed`).

### Hand sends

Unchanged: the user typed the title and sees a preview within the 30-second undo, so no Claude call. `{company}` is filled from Extract's employer name when there is one; `{fit}` has no value, so an optional part holding it is dropped. A template using `{fit}` outside an optional part is refused on save (my call), so hand sends always render.

### Stored and shown

The row stores what went out (as today) plus the slots and the check result. Applications shows, beside the email as sent, the questions found. Matches shows the hold reason on a held post.

## Left to the builder

- Table, column and code names; where drafting runs (a step of the email worker, or its own queue).
- The writer's prompt and model (default: the processor's model), its effort and timeout.
- The bounds: fit line length, how "appears in the post" normalizes whitespace and case.
- How the template editor shows language tabs and the "translated" mark.
- The webhook payload's new reason values (additive, `docs/webhooks.md`).
- Tests: the checks get unit tests with real post texts (French, a required subject with blanks, a post with required questions, no company); postgres specs run on a scratch container (they never run in CI).

## My calls, for the owner to check

- The writer returns slots and code renders the template; the writer never writes free text beyond the fit line.
- Optional parts `[[ ... ]]` in templates.
- Drafting before the claim; the draft stores only the slots, so the template is rendered at send time and an edit needs no redraft.
- No question answered in the email until the answer bank (not even from the profile).
- A held email is cancelled when the user applies by hand.
- Hand sends stay on today's rendering; `{fit}` must sit in an optional part.
- A translated template is saved and editable, not translated anew each time.
- Language not confident: the default template language.
- The most specific template in the post's language is used; a translation is saved where the source template lives (a profile's override stays a profile override); a failed translation holds (`translation_failed`).
- `Use my template as is`: the whole email in the template's language, the required subject as the post wrote it.
- The language check runs on the whole rendered body (the detector needs 200 characters).
- A held row blocks the post's other roles and counts toward no limit.
- A `company` that fails its check is dropped, not held.
