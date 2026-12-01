# 05a: Personal email

Status: built as four stacked PRs. PR 1 is #182 (templates per language, `{company}`, `{fit}`, optional `[[ ]]` parts, the Sending page's "Posts in other languages"). PRs 2 to 4 are the stacked branches `feat/email-held` (held sends and the saved questions table), `feat/email-writer` (the writer, the code checks, send-time rendering) and `feat/email-questions-view` (the post's questions on the Applications record); their PRs are to be opened after #182 merges. Spec: [personal email design](../../superpowers/specs/2026-12-01-personal-email-design.md).

## Goal

Every automatic email answers its post: the company and the exact role title as posted, the subject line the post demands, one line on why the user fits, and the post's language. The questions a post asks are found and saved, and a required one with no answer holds the email instead of sending it.

## What already exists (on `main`)

- Slice 05 sends every qualified post with a stated address the same template, with only `{role}`, `{name}` and `{linkedin}` filled in. Sending is live on dev.

## Decided

See the spec. In short _(owner)_:

- One Claude call per automatic email, before the claim, returns slots (company, title as posted, required subject, fit line, questions). Code checks them and renders the user's template at send time in the post's language.
- A failed check holds the email (`draft_failed`, `translation_failed`, `check_failed`, `wrong_language`); a required question with no answer holds it too (`needs_answers`). A held post shows in Matches with its reason and up to 3 quotes, and the user can apply by hand. Applications shows the questions of emails that went out, on the email record.
- Optional, unsure or unstated questions do not hold the email; they are saved with `required` and `why` for the later answer bank.
- Hand sends keep today's rendering. No eval and no new sending key: the post extraction is untouched, so sending stays on.

## In scope

- The four PRs above: templates and slots, held sends and `email_questions`, the writer and its checks, and the questions on the Applications record ("Questions in the post", required ones marked).

## Out of scope

- The answer bank and its review screen, a tailored resume, an eval for the writer, personalised hand sends.

## Rollout (open)

After the PRs merge and deploy to dev, the owner:

1. Checks that the email worker's env has Claude credentials (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, the ones the processor already uses): the email worker now calls Claude for the writer and for template translation. A missing credential only delays drafts (no try is counted); it does not hold them.
2. Dev has no saved templates, so the new default applies at once; no paste is needed.
3. Checks the first personalised email in Gmail: company, role title, fit line, language and subject.
4. Checks the first held post in Matches, with its reason and questions.

Behaviours to know:

- An `en` template written in another language holds every email `wrong_language`.
- With "use my template as is", a French required subject shows the notice as "30 days".
- A required question the post words differently than quoted is downgraded to "unsure", and the email sends.
- A draft that fails 5 times in a row (transient Claude errors, about 5 minutes apart) is held `draft_failed` for good.
- During a Claude usage limit, each pending email retries its draft every 5 minutes.
