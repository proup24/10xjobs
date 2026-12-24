# Posting Language on Short Posts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A short post whose sure sentences all agree on one language gets that language, so the matcher rejects it when the profile does not speak it.

**Architecture:** One extra branch in `detectPostingLanguages` for 100 to 199 detected characters. The matcher rule and the email sender already read the detector's result and need no code change, only tests. A `FACTS_VERSION` bump rebuilds stored facts.

**Tech Stack:** TypeScript, `franc` 6.2.0 (unchanged), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-short-post-language-design.md`

## Global Constraints

- One PR from worktree `.worktrees/short-post-language`. The spec and this plan ride in it. Run `pnpm install --frozen-lockfile` there first: linking another checkout's `node_modules` makes 14 matcher tests fail for no real reason.
- 200 or more detected characters: result exactly as today.
- 100 to 199: confident only with exactly one sure language and no close call. Under 100, or a whole text under 100: not confident.
- `FACTS_VERSION` goes up by one from its value on `main` at build time (16 when written). `MATCHER_VERSION` does not change.
- **Do not merge** before slice 28's PR 2 is live and checked, unless another `FACTS_VERSION` bump merges first and this rides with it.

## Review Focus

1. **A short Danish post read partly as sure Bokmål:** stays not confident, so a Danish speaker is not rejected (Task 1, `a short text with a close call is not confident`).
2. **A short bilingual post:** never rejected for one of its languages (Task 1, `two languages under 200 are not confident`).
3. **A short English post made of tool names and hashtags:** never given another language (Task 1, `short English posts never give another language`).
4. **A short email in the right language:** still goes out (Task 2, `a short email in the expected language goes out`).
5. **A long post:** the new branch does not change it (Task 1, the existing 74 tests, unedited).

---

### Task 1: The short-text rule

**Files:**

- Modify: `apps/xjobs/src/modules/facts/rules/posting-language.ts` (`MIN_TEXT`, `detectPostingLanguages` and its comment)
- Modify: `apps/xjobs/src/modules/facts/config/facts.config.ts` (version and its comment)
- Modify: `apps/xjobs/src/modules/matcher/README.md` (**Posting language** paragraph)
- Test: `apps/xjobs/src/modules/facts/rules/posting-language.spec.ts`
- Test: `apps/xjobs/src/modules/matcher/rules/posting-language.spec.ts`

**Interfaces:**

- Produces: `detectPostingLanguages(text: string): PostingLanguages`, signature unchanged.

- [ ] **Step 1: Write the failing tests** in the facts spec, a new `describe('short texts')`:

```ts
const VIETNAMESE_POST = 'Biết nói gì giờ taaaa\nMerry Christmas! Mãi keo, mãi bên nhau nha mấy ní ơiiii\n\nÀ tiện thể, em vẫn đang tìm đồng đội Fullstack Node.js làm ca đêm, 100% remote nha. Ai có duyên thì ibox em liền thôiiii\nAlten VMO Remote Hiring';
/** Exactly 100 characters each, one sure piece. */
const EN_100 = 'We are hiring a senior backend engineer who will build and run payment services with our small team.';
const FR_100 = 'Nous recherchons un développeur backend senior pour rejoindre notre équipe de paiement à Casablanca.';
const NOT_CONFIDENT = { codes: [], closeCalls: [], confident: false };
const only = (code: string) => ({
  codes: [code],
  closeCalls: [],
  confident: true,
});
```

| Test name                                         | Input                                                                                                               | Expected (`toEqual`)                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `the Vietnamese post is Vietnamese`               | `VIETNAMESE_POST`                                                                                                   | `only('vi')`                                               |
| `100 sure characters are enough`                  | `EN_100`; `FR_100` (assert both lengths are 100)                                                                    | `only('en')`; `only('fr')`                                 |
| `99 are not`                                      | `EN_100.slice(0, -1)`                                                                                               | `NOT_CONFIDENT`                                            |
| `99 sure characters in a longer text are not`     | `EN_100.slice(0, -1) + '\nGo, Kafka, gRPC'`                                                                         | `NOT_CONFIDENT`                                            |
| `two languages under 200 are not confident`       | `EN_100.slice(0, -1) + '\n' + FR_100` (199 detected)                                                                | `NOT_CONFIDENT`                                            |
| `two languages at 200 are both kept`              | `EN_100 + '\n' + FR_100`                                                                                            | `{ codes: ['en', 'fr'], closeCalls: [], confident: true }` |
| `a short text with a close call is not confident` | `KUBERNETES_DA + '\nVi søger en erfaren udvikler til vores team i København.'` (move `KUBERNETES_DA` to file scope) | `NOT_CONFIDENT`                                            |
| `short English posts never give another language` | `it.each` over the three posts below                                                                                | `codes` has nothing but `en`, and `closeCalls` is empty    |

The three posts:

```ts
'HIRING Senior Software Engineer I - RELX Vue.js + Node.js + Firebase Raleigh, US / Remote https://lnkd.in/gFGFJ9-8 vuejs vuejobs fullstack frontend';
'Hiring: OHana Entreprise - Full-Stack Developer, Node.js / React / Flutter Location: Remote - Worldwide https://lnkd.in/eNa8vZgm javascript reactjs nodejs vuejs jobs hiring';
'Fusemachines is hiring a remote Senior AI Agent Engineer Fusemachines remotework remotejob workfromhome Python LangGraph LangChain GoogleADK DistributedSystems PostgreSQL';
```

In the matcher spec, `a short Vietnamese post is rejected for an en and fr profile`: a `factsDoc` whose `postingLanguages` is `detectPostingLanguages(VIETNAMESE_POST)` gives `outcome: 'fail'` and reason `posting is written in vi, which you don't speak`. Move `VIETNAMESE_POST` to `posting-language.fixtures.testing.ts` so both specs import it.

- [ ] **Step 2: Run them.** From `apps/xjobs`: `npx vitest run src/modules/facts/rules/posting-language.spec.ts src/modules/matcher/rules/posting-language.spec.ts`. Expected: the Vietnamese tests (both files) and `100 sure characters are enough` FAIL; the rest pass already and guard the change.

- [ ] **Step 3: Implement.** Add `const MIN_SHORT_TEXT = 100;`. The early exit on `text.trim().length` uses it. Replace the `detected < MIN_TEXT` exit: under `MIN_SHORT_TEXT`, or with `close.size > 0`, or with `sure.size !== 1`, return `notConfident()`; otherwise return the one sure code, confident. "One sure language" is judged on every sure piece, before the 25% share filter.

- [ ] **Step 4: Bump `FACTS_VERSION`** by one, adding `17: a short post is given a language when every sure sentence agrees on it` (with the real number) to its comment. Update the comments on `MIN_TEXT` and `detectPostingLanguages`, and the README sentence that says `unknown` means under 200 characters.

- [ ] **Step 5: Run** the Step 2 command. Expected: PASS, with none of the existing facts tests edited.

- [ ] **Step 6: Commit** `fix(facts): detect the language of short posts when every sure sentence agrees`.

### Task 2: Pin the email check, then the merge gate and PR

**Files:**

- Test: `apps/xjobs/src/modules/email/services/email-send.service.spec.ts` (after `wrong_language holds`)

**Interfaces:**

- Consumes: Task 1's detector, through the existing check at the end of rendering in `email-send.service.ts`. No code change there.

- [ ] **Step 1: Add two tests**, each `setup({ template: { subject: 'Application to {role}', body } })` then `service.send(ROW)`:
  - `a short email in the expected language goes out`: body is Task 1's `EN_100` text; result is `sent`.
  - `a short email in another language holds wrong_language`: body is Task 1's `FR_100` text; the row matches `{ status: 'held', reason: 'wrong_language' }` and `gmail.calls` has length 0.

- [ ] **Step 2: Run** `npx vitest run src/modules/email/services/email-send.service.spec.ts` from `apps/xjobs`. Expected: PASS. To see the second test bite, set `MIN_SHORT_TEXT` to 200 for one run: it must FAIL with status `sent`. Restore it.

- [ ] **Step 3: Commit** `test(email): hold a short email in the wrong language`.

- [ ] **Step 4: Run the full checks:** `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: PASS.

- [ ] **Step 5: Merge gate.** Ask the owner before connecting to dev. Then run `db:language-compare -- --days 30` against it (read-only; needs dev's `DATABASE_URL` and `XJOBS_ALLOW_REMOTE_DB=1`). Never read or copy an `.env` file.
  - Read every sample in each `not confident → <language>` group other than English. A group keeps at most 20 samples; when its count is higher, say so in the PR.
  - Every other kind of change must have a count of 0. A row already on an older facts version may show an earlier detector change; check it before counting it.
  - Pass: no post is given a language it is not written in. Otherwise stop and take the samples to the owner; do not tune the threshold.

- [ ] **Step 6: Open the PR.** Rename the branch with `git branch -m fix/short-post-language`, then `git push -u origin fix/short-post-language` and `gh pr create --base main`. The body has the gate's group counts, "do not merge before slice 28's PR 2 is live and checked", and this unchecked box for after the deploy: job `01a2a785-70c8-766b-ac10-9f3517345e58` is rejected with `posting is written in vi, which you don't speak`, or, if it is past the re-match window, the next short foreign-language post is.
