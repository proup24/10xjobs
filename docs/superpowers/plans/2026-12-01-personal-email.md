# Personal email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every automatic post email names the company and the role as posted, uses the subject the post demands, carries one fit line, is written in the post's language, and is held instead of sent when a required question has no answer or a code check fails.

**Architecture:** A writer step (one `claude -p` call through the existing `ExtractionModel`) drafts each pending automatic row before its claim and stores structured slots on the row. At send time code renders the user's template (per language, with `[[ ]]` optional parts) from those slots, checks the result, and sends or holds. A new stored `held` status takes a post out of Email pending into Matches. The post extraction, its key and `EMAIL_SENDING_KEY` are untouched.

**Tech Stack:** NestJS engine (`apps/xjobs`), `@xjobs/email` lib (`libs/email`), Prisma contract + TS migrations (`libs/database`), Next.js web (`apps/web`), Vitest, zod.

**Spec:** `docs/superpowers/specs/2026-12-01-personal-email-design.md` (read it with this plan; it builds on `2026-11-29-send-email-design.md`).

## Global Constraints

- Never change the post prompt, post schema or `PROCESSOR_EXTRACTION_MODEL` default: `EMAIL_SENDING_KEY` must keep matching (sending is live on dev).
- Logs name ids and codes only: never an address, subject, body, fit line, question text or post text.
- Placeholders: `{role}`, `{name}`, `{linkedin}`, `{company}`, `{fit}`. Optional parts: `[[ ... ]]`, not nested. `{fit}` may appear only inside an optional part.
- The default template language is `en`. Language codes are ISO 639-1.
- Fit line: at most 2 technologies, at most 300 characters, one line.
- Draft retries: 5 tries; then held `draft_failed`.
- New hold/never codes (exact strings): `needs_answers`, `draft_failed`, `translation_failed`, `check_failed`, `wrong_language`.
- Migrations: one per PR that needs one, named `YYYYMMDDTHHMM_snake_name`, chained from `libs/database/src/migrations/app/refs/db.json`'s current hash; advance the ref and re-list every earlier invariant (see `20261130T0210_post_email_block/migration.ts:14-16`); regenerate `libs/database/src/supabase/database.types.ts` with `pnpm db:types` (CI diffs it).
- Postgres specs (`apps/db-tests`, `email-sends.postgres.spec.ts`) never run in CI: run them on a scratch Postgres container, never on the shared local Supabase, and never `db:reset` it.
- One PR per part, each from `main` after the previous merges. Work in a worktree. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A tech form that is an ordinary word ("go", "rest", "spring", "express", "react" as a verb) in the fit line must not hold the email: the other-tech scan ignores forms under 3 letters and a stoplist (Task 6 test `ignores common words`).
2. A French post whose required subject is in French and whose user has no French template: translation is saved once and the second French post reuses it with no Claude translation call (Task 7 test `reuses a saved translation`).
3. The user applies by hand from Matches to a held post: the held row becomes `cancelled` within one sweep and no second webhook goes out (Task 3 db test `held row cancelled on a group decision`).
4. Both optional parts on one line dropped (no company, no fit): the email has no line of stray spaces and no triple blank line (Task 1 test `drops a line left empty`).
5. A post whose `postingLanguages` is not confident: the email uses the `en` template and the language check passes when the detector isn't confident on the body (Task 7 test `unconfident language uses en`).

---

## PR 1: Templates (company, fit, optional parts, languages)

Ships alone: emails start naming the company (from Extract's employer) and `{fit}` renders empty until PR 3. No Claude call yet.

### Task 1: `@xjobs/email` template grammar

**Files:**

- Modify: `libs/email/src/template.ts`, `libs/email/src/template.cases.ts`, `libs/email/src/index.ts`
- Test: `libs/email/src/template.spec.ts`

**Interfaces:**

- Produces:
  - `PLACEHOLDERS = ['role','name','linkedin','company','fit'] as const`
  - `DEFAULT_TEMPLATE` = the spec's "New default template" block exactly (subject `Application to {role}[[ at {company}]]`, body lines as in the spec, `{linkedin}` after "feel free to connect: ").
  - `validateTemplate(t)`: existing rules plus: `[[`/`]]` balanced and not nested; an optional part holds at least one placeholder; `{fit}` outside an optional part refused with message `{fit} must sit inside [[ ]].`; the brace message lists all five placeholders.
  - `usedPlaceholders(t): Placeholder[]` (unchanged meaning: anywhere).
  - `requiredPlaceholders(t): Placeholder[]`: those outside optional parts.
  - `renderTemplate(t, values: Record<Placeholder,string>): Template`: drops an optional part if any placeholder in it has a blank value, else keeps its inner text filled; then `tidy`: trim trailing spaces on each line, collapse runs of spaces left by a dropped part inside a line to one, and collapse 3+ newlines to 2; the subject is trimmed.

- [ ] **Step 1: Write failing tests** in `template.spec.ts`: `renders the default with company and fit`; `drops the company part when company is blank` (subject `Application to Backend Engineer`); `drops a line left empty` (both parts on the fit line blank → body has `LinkedIn.\n\nI have attached`, no whitespace-only line); `refuses {fit} outside [[ ]]`; `refuses nested [[`; `refuses an unbalanced ]]`; `refuses an optional part with no placeholder`; `requiredPlaceholders skips optional parts`.
- [ ] **Step 2: Run** `npx vitest run --config libs/email/vitest.config.mts` (or the lib's configured test target `npx nx test email`). Expected: the new tests FAIL.
- [ ] **Step 3: Implement** in `template.ts`. Parse optional parts with one regex `\[\[([^\[\]]*)\]\]` after the nesting/balance check.
- [ ] **Step 4: Run** the lib tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(email): company and fit placeholders, optional parts`.

### Task 2: Templates per language, the other-languages setting, SQL mirror, engine and web

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (`EmailTemplate`, `EmailSettings`)
- Create: `libs/database/src/migrations/app/<YYYYMMDDTHHMM>_email_template_languages/{migration.ts,migration.json,ops.json}`
- Modify: `libs/database/src/migrations/app/refs/db.json`, `libs/database/src/supabase/database.types.ts`
- Modify: `apps/xjobs/src/modules/email/repositories/email-sends.repository.ts` (`loadForSend`), `apps/xjobs/src/modules/email/services/email-send.service.ts` (`prepare`)
- Modify: `apps/web/src/lib/preferences/email-template.ts`, `apps/web/src/components/preferences/template-editor.tsx`, `apps/web/src/app/(app)/preferences/email-template/{page.tsx,actions.ts}`, `apps/web/src/app/(app)/preferences/profiles/[profileId]/email/page.tsx`, the Sending page component under `apps/web/src/components/preferences/`
- Test: `apps/db-tests/src/post-email-block.db.spec.ts`, a new `apps/db-tests/src/email-templates.db.spec.ts`, `apps/xjobs/src/modules/email/services/email-send.service.spec.ts`, `apps/web/src/components/preferences/template-editor.spec.tsx`

**Interfaces:**

- Consumes: Task 1.
- Produces:
  - `email_templates.language text NOT NULL DEFAULT 'en'` (check `language ~ '^[a-z]{2}$'`), `email_templates.translated boolean NOT NULL DEFAULT false`; unique `(userId, profileId, language)`; the user-wide unique index becomes `(userId, language) WHERE profileId IS NULL`. Existing rows get `en`.
  - `email_settings."otherLanguages" text NOT NULL DEFAULT 'translate'`, check `IN ('translate','as_is')`, with a user UPDATE column grant beside `paused`, `dailyCap`, `profileOrder`.
  - `email_template_valid(subject, body)` replaced to mirror Task 1's `validateTemplate` (five placeholders, `[[ ]]` rules, `{fit}` inside a part). `email_default_placeholders()` returns the placeholders of the new `DEFAULT_TEMPLATE`.
  - `post_email_block`'s `missing_name`/`missing_linkedin` holds read only the `en` template (same override order) and only `requiredPlaceholders` (outside optional parts) count; logic otherwise unchanged.
  - `SendInput` gains `company: string | null` (the role job's `normalized_jobs.companyName`). `loadForSend` picks the `en` template (override, user, default) in this PR; Task 7 makes it language-aware.
  - `prepare` fills `company` from `SendInput.company` and `fit` with `''`; a blank required placeholder keeps today's behaviour (`role` → fail, `name`/`linkedin` → later).
  - Web: the editor lists the five placeholders with meanings (`{company}`: "The company, when the post names it"; `{fit}`: "One line on why you fit, written per post"), explains `[[ ]]` in one line, shows a language picker (tabs: `en` plus each saved language, and "Add language"), marks a translated template "Translated by Claude, edit to make it yours". The Sending page gets "Posts in other languages": "Translate my template" (default) / "Use my template as is".
  - Preview sample values: `company` "Acme", `fit` "I've worked with TypeScript and Node.js, both of which your post lists."

- [ ] **Step 1: Failing db tests**: `email_template_valid accepts the new default`, `refuses {fit} outside [[ ]]`, `one template per user, profile and language`, `missing_name ignores {name} inside an optional part`; update the `email_default_placeholders` parity test.
- [ ] **Step 2: Run** `pnpm db:test` on a scratch container (see `.superpowers` recipe / memory "processor_test DB recipe"). Expected: FAIL.
- [ ] **Step 3: Contract + migration**; `pnpm --filter @xjobs/database db:migration:plan`, then migrate the scratch DB; `pnpm db:types`.
- [ ] **Step 4: Run** db tests. Expected: PASS.
- [ ] **Step 5: Engine test** `fills {company} from the role job and drops the fit part` in `email-send.service.spec.ts`; run `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email` → FAIL; implement; → PASS.
- [ ] **Step 6: Web tests**: `lists five placeholders`, `shows the translated mark`, `saves a template per language`; implement; `npx nx test web` → PASS.
- [ ] **Step 7: Run** `npx nx affected -t lint test build typecheck`. Expected: PASS.
- [ ] **Step 8: Commit** and open PR 1 (`feat/email-template-languages`). PR body: the owner pastes the new default into their saved template after merge (their dev template is not rewritten).

---

## PR 2: Held emails and saved questions (database and views)

Ships alone: nothing writes `held` yet; Matches and webhooks know how to show it.

### Task 3: `held` status, drafts, questions, settle

**Files:**

- Modify: `libs/database/src/contract/contract.prisma` (`EmailSend`, new `EmailQuestion`)
- Create: `libs/database/src/migrations/app/<YYYYMMDDTHHMM>_email_held_drafts/…`
- Modify: `refs/db.json`, `database.types.ts`
- Test: new `apps/db-tests/src/email-held.db.spec.ts` (fixtures from `support/email-fixtures.ts`)

**Interfaces:**

- Produces (columns on `email_sends`): `draftedAt timestamptz NULL`, `draftAttempts int NOT NULL DEFAULT 0`, `draftLanguage text NULL`, `draftSlots jsonb NULL` (the `DraftSlots` shape of Task 5), status check widened to add `held`; `held` joins the `email_sends_live_post` partial unique index.
- `email_questions` (owner-readable RLS select, engine-written): `id uuid`, `userId`, `emailSendId` (cascade), `postJobId` (cascade), `quote text`, `required text CHECK IN ('yes','no','unsure')`, `why text`, `createdAt`. Index on `(userId, postJobId)`.
- SQL functions:
  - `email_record_draft(p_id uuid, p_language text, p_slots jsonb, p_questions jsonb) → void`: on a `pending` auto row sets `draftedAt = now()`, `draftLanguage`, `draftSlots`; inserts one `email_questions` row per element `{quote, required, why}` (replacing earlier ones of the row).
  - `email_defer_draft(p_id uuid, p_error text) → int`: `draftAttempts + 1`, `dueAt = now() + 5 min`, `lastError`; returns the new attempts.
  - `email_record_held(p_id uuid, p_reason text) → void`: a `pending` or `sending` auto row → `status='held'`, `reason`, `claimedAt NULL`, then `email_settle_webhook(p_id)`.
  - `email_block_is_hold`: unchanged (the new codes are never codes for `post_email_block`'s purposes; a held row is settled).
  - `post_email_block`: `held` joins the rule 8 `post_emailed` statuses and the `email_settled` statuses, so the post shows in Matches with `email_settled` and other roles of the post are not emailed.
  - `email_settle_webhook`: a `held` auto row gives a `not_emailed` delivery (same as a skipped one).
  - `email_sweep_settle`: also `UPDATE … SET status='cancelled' WHERE status='held' AND source='auto' AND group_decision_status(userId, jobId) IS NOT NULL` (no webhook).
  - Counted sends (`email_counted_sends`, burst) unchanged: `held` never counts.

- [ ] **Step 1: Failing db tests**: `record_held moves the post to Matches` (`post_email_pending` false, reason `email_settled`); `held blocks the post's other role` (`post_emailed`); `held makes a not_emailed delivery`; `held row cancelled on a group decision`; `held never counts toward address limits`; `record_draft replaces questions`; `defer_draft counts attempts`.
- [ ] **Step 2: Run** on the scratch DB → FAIL. **Step 3:** contract + migration + types. **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(db): held emails, drafts and saved questions`.

### Task 4: Matches, Applications and webhook copy for held

**Files:**

- Modify: `apps/web/src/lib/posts/email-reason.ts`, `apps/web/src/lib/posts/email-env.ts`, `apps/web/src/components/posts/post-row.tsx`
- Modify: `apps/xjobs/src/modules/webhooks/repositories/webhooks.repository.ts` (`notEmailedReason`), `docs/webhooks.md`
- Test: `apps/web/src/lib/posts/email-reason.spec.ts`, `apps/xjobs/src/modules/webhooks/repositories/*.spec.ts`

**Interfaces:**

- `emailReasonText('email_settled', { settled: { status: 'held', reason } })` → by reason: `needs_answers` "Email held: the post asks a question to answer first"; `check_failed` "Email held: the written email failed a check"; `wrong_language` "Email held: the email came out in the wrong language"; `translation_failed` "Email held: your template couldn't be translated"; `draft_failed` "Email held: the email couldn't be written". `loadEmailEnv` loads `held` rows with `reason`.
- Matches row shows the post's saved questions (from `email_questions`, read under RLS) under a held reason, as a short list of quotes.
- `notEmailedReason`: a `held` row → its `reason`. `docs/webhooks.md` line ~107 lists the five new values (additive).

- [ ] **Step 1: Failing tests** for each copy string and `notEmailedReason` on a held row. **Step 2:** FAIL. **Step 3:** implement. **Step 4:** `npx nx affected -t lint test build typecheck` PASS.
- [ ] **Step 5: Commit**, open PR 2 (`feat/email-held`), Tasks 3–4.

---

## PR 3: The writer

### Task 5: Writer schema, prompt and model

**Files:**

- Create: `apps/xjobs/src/modules/email/writer/{slots.ts,writer.prompt.ts,email-writer.ts,email-writer.spec.ts}`
- Modify: `apps/xjobs/src/modules/email/email.module.ts`, `apps/xjobs/src/modules/processor/index.ts` (export `createClaudeExtractionModel`, `ModelOutputError`, `TransientModelError`, `UsageLimitError`, `ClaudeAuthError` if not exported)

**Interfaces:**

- `slots.ts`:
  - `writerOutputSchema` (zod, strict): `{ company: string|null, titleAsPosted: string|null, requiredSubject: { quote: string, template: string } | null, fit: string|null, questions: { quote: string, required: 'yes'|'no'|'unsure', why: string }[] }`. `requiredSubject.template` is the quote with each blank replaced by one of `{name}`, `{position}`, `{years}`, `{notice}`, `{role}`, `{company}`, or `{?<short label>}` for a blank none of these fills.
  - `type DraftSlots = { company: string|null; title: string; requiredSubject: { quote: string; template: string } | null; fit: string|null; tech: string[] }` (what `email_record_draft` stores; `title` already resolved, `tech` = the picked labels).
- `writer.prompt.ts`: `WRITER_SYSTEM_PROMPT` (string). It must say: return only the schema; `company`/`titleAsPosted` copied exactly from the post or null; `requiredSubject` only when the post requires a subject line; `fit` one sentence in language `<L>`, naming exactly the given technologies (or none if none given), using only the given profile facts, never inventing experience, years only as given; `questions` every question or request the post makes of applicants, `required: 'yes'` only when the post says it is mandatory.
- `email-writer.ts`: `class EmailWriter { constructor(model: ExtractionModel); write(input: WriterInput): Promise<WriterOutput> }` with `WriterInput = { jobId: string; postText: string; extractedTitle: string; language: string; tech: string[]; profile: { position: string; yearsOfExperience: number } }`. It calls `model.generate({ jobId, title: extractedTitle, description: <message>, truncated: false }, { systemPrompt: WRITER_SYSTEM_PROMPT, schema: writerOutputSchema })`; the message lists language, technologies, position, years, then the post text. Model errors propagate.
- `EmailModule` provides `EMAIL_WRITER_MODEL` via `createClaudeExtractionModel({ model: PROCESSOR_EXTRACTION_MODEL, effort: PROCESSOR_EFFORT, timeoutMs: PROCESSOR_CALL_TIMEOUT_MS, bin: CLAUDE_BIN })` and `EmailWriter`.

- [ ] **Step 1: Failing test** `sends language, tech and profile and returns parsed slots` with a fake `ExtractionModel`. **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `feat(email): the writer`.

### Task 6: Code picks and checks

**Files:**

- Create: `apps/xjobs/src/modules/email/writer/{pick-tech.ts,check-draft.ts,fill-subject.ts}` with specs, and `writer/fixtures/*.txt` (real-shaped post texts: English with company, French, required subject with blanks, required questions, no company)

**Interfaces:**

- `pickTech(requirements: { technology: { code: string|null; text: string }; kind: 'main'|'must'|'nice'; importance: number }[], skills: { technology: string; mastery: number }[], labels: Map<string,string>): string[]`: `main`/`must` with a code in `skills`; order importance desc, mastery (max over domains) desc, code asc; top 2; returns labels.
- `checkDraft(out: WriterOutput, ctx: { postText: string; extractedTitle: string; tech: string[]; techForms: { code: string; forms: string[] }[]; years: number }): { slots: DraftSlots; hold: string | null }`:
  - `company` kept only if `quoteFinder(postText)(company)`, else null (never holds).
  - `title` = `titleAsPosted` if found in the post, else `extractedTitle`.
  - `requiredSubject`: `quote` found in the post, and the literal pieces of `template` (placeholders removed) appear in order inside the normalized quote; else hold `check_failed`. A `{?…}` placeholder → hold `needs_answers`.
  - `fit`: null allowed. Else ≤ 300 chars, no newline; names each of `tech` (label or alias, whole word, case-insensitive); names no other tech form (forms of 3+ letters, or containing `+`, `#` or `.`, minus the stoplist `['express','spring','rest','go','swift','rust','dart','ruby','elixir','flutter','react']` matched only when not capitalised); every standalone integer equals `years`. Any failure → hold `check_failed`.
  - Any question with `required: 'yes'` → hold `needs_answers` (after the checks above, which take precedence only if they fail).
  - Each question `quote` must be found in the post; a question whose quote isn't found is kept with `required` downgraded to `unsure` (never holds).
- `fillSubject(template: string, v: { name: string; position: string; years: number; notice: string; role: string; company: string|null }): string | null`: fills; null if any value is blank; refuses (null) a result with `[`, `]`, `{`, `}`, `<`, `>`, `___`, a newline, or over 200 chars. `notice` is `<n> days` for `en`, `<n> jours` for `fr`, `<n> days` otherwise.

- [ ] **Step 1: Failing tests**: `pickTech` (`keeps main and must only`, `orders by importance then mastery`, `none shared gives []`); `checkDraft` (`drops a company not in the post`, `falls back to the extracted title`, `holds needs_answers on a required question`, `holds needs_answers on a {?} blank`, `holds check_failed when fit names an unpicked tech`, `ignores common words`, `holds check_failed on wrong years`, `downgrades an unquoted question`); `fillSubject` (`fills name and years`, `null on a blank company`, `refuses brackets left`).
- [ ] **Step 2:** FAIL. **Step 3:** implement (reuse `quoteFinder` from `processor/rules/validate.ts`). **Step 4:** PASS. **Step 5: Commit** `feat(email): pick and check the writer's slots`.

### Task 7: Drafting, language, translation and the send path

**Files:**

- Create: `apps/xjobs/src/modules/email/services/email-draft.service.ts` (+ spec), `apps/xjobs/src/modules/email/writer/translate.ts` (+ spec)
- Create: `libs/database/src/migrations/app/<YYYYMMDDTHHMM>_email_claim_drafted/…` (+ `refs/db.json`, `database.types.ts`); test in `apps/db-tests/src/email-held.db.spec.ts`
- Modify: `email-sends.repository.ts` (+ memory fake), `email-send.service.ts` (+ spec), `apps/xjobs/src/infrastructure/jobs/steps/email/processor.ts` (+ spec), `apps/xjobs/src/modules/email/README.md`

**Interfaces:**

- Repository additions: `loadForDraft(id): Promise<DraftInput | null>` (only a `pending` auto row with `draftedAt IS NULL` whose `post_email_block` is null; returns `{ id, userId, jobId, postJobId, profileId, extractedTitle, techRequirements, postingLanguages, skills, techLabels, techForms, position, yearsOfExperience, noticePeriodDays, otherLanguages }`); `recordDraft(id, language, slots, questions)`; `deferDraft(id, error): Promise<number>`; `recordHeld(id, reason)`; `findTemplate(userId, profileId, language): Promise<{ template: Template; language: string } | null>` (override, then user-wide); `saveTranslation(userId, profileId: string|null, language, template)` (`translated = true`, `ON CONFLICT DO NOTHING`).
- `EmailDraftService.draft(id): Promise<'drafted'|'held'|'deferred'|'none'>`:
  - language `L` = `postingLanguages.codes[0]` when `confident`, else `en`.
  - post text = `buildPostInput(await processorRepo.loadJob(postJobId)).postText`.
  - tech = `pickTech(…)`; writer called with `L` (or `en` when `L` has no template and `otherLanguages = 'as_is'`).
  - `checkDraft`; hold → `recordDraft` then `recordHeld(id, hold)` → `'held'`; else `recordDraft` → `'drafted'`.
  - A model error → `deferDraft`; at 5 attempts `recordHeld(id,'draft_failed')`.
- `translateTemplate(model, source: Template, language: string): Promise<Template | null>`: one Claude call (its own small prompt and schema `{ subject, body }`); null unless `validateTemplate` passes and the multiset of placeholders and the count of `[[` parts equal the source's.
- `EmailSendService.send(id)`: before `claim`, `if (await repo.needsDraft(id)) { const r = await drafts.draft(id); if (r !== 'drafted') return { result: r === 'held' ? 'skipped' : 'retry', userId } }` (chain as today). In `prepare` for auto rows: template = `findTemplate(…, draftLanguage)`; none → `otherLanguages = 'translate'` ? translate the `en` template the row would use, `saveTranslation` where the source lives, failure → `recordHeld('translation_failed')` : `en` template. Values: `role` = `slots.title`, `company` = `slots.company ?? ''`, `fit` = `slots.fit ?? ''`; subject = `fillSubject(slots.requiredSubject.template, …)` when set (null → held `needs_answers`). After render: `detectPostingLanguages(body)` confident and `codes[0] !== language used` → held `wrong_language`. The translate call happens before the 4-minute Gmail bound check (`tooSlow`).
- `email_claim` (this PR's migration, not PR 2's: before the engine drafts, it would hold every automatic row): an auto row with `draftedAt IS NULL` returns `('held','not_drafted')` without touching `dueAt`; db test `claim refuses an undrafted auto row`.
- `processEmailJob` unchanged except: a `held` returned by drafting chains like `skipped`.

- [ ] **Step 1: Failing tests** (memory repo + fake model): `drafts then sends exactly the rendered slots`; `holds needs_answers and saves questions`; `defers on a transient model error and holds draft_failed at 5`; `reuses a saved translation` (second French row: no translate call); `as_is writes the fit line in en`; `translation_failed holds`; `wrong_language holds`; `unconfident language uses en`; `hand rows never draft`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** `npx vitest run --config apps/xjobs/vitest.config.mts src/modules/email src/infrastructure/jobs/steps/email` PASS; `email-sends.postgres.spec.ts` on the scratch DB PASS.
- [ ] **Step 5:** update `apps/xjobs/src/modules/email/README.md` (Flow step "Draft", Outcomes rows for the five codes).
- [ ] **Step 6:** `npx nx affected -t lint test build typecheck` PASS. **Commit**, open PR 3 (`feat/email-writer`), Tasks 5–7.

---

## PR 4: Applications shows questions; roadmap

### Task 8: Questions on the email record, roadmap and rollout

**Files:**

- Modify: `apps/web/src/lib/applications/emails.ts`, `apps/web/src/components/applications/email-record.tsx` (+ specs)
- Create: `docs/roadmap/phase-4-social-posts/05a-personal-email.md`; Modify: `docs/roadmap/phase-4-social-posts/README.md` (slice list)

**Interfaces:**

- `EmailRecord` gains `questions: { quote: string; required: 'yes'|'no'|'unsure' }[]`; `email-record.tsx` lists them under "Questions in the post" with "required" marked.
- The brief records the owner rollout: paste the new default into the saved template; check the first personalized email (company, title, fit line, language); check the first held post appears in Matches with its questions.

- [ ] **Step 1:** failing spec `shows the post's questions`. **Step 2:** FAIL. **Step 3:** implement. **Step 4:** `npx nx affected -t lint test build typecheck` PASS. **Step 5: Commit**, open PR 4 (`feat/email-questions-view`).
