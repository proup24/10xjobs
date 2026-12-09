# Why Not Emailed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show every arrangement a job offers, and name the exact thing that held a post role's
automatic email, the same way in the row, How to apply and "Why it matched".

**Architecture:** A pure `sendFit` function in `@xjobs/database/matches` mirrors the SQL
`email_send_fit` over a match's stored `checks`; one shared case list tests both (Vitest on the
function, a db-test on the SQL). The web words its result in `email-reason.ts` and uses it in the
post detail's How to apply and in `MatchDetail`'s check list. `arrangementLine` lists the
openings' arrangements. No migration, no engine change.

**Tech Stack:** TypeScript, Next.js (apps/web), Vitest, Testing Library, Postgres db-tests
(`apps/db-tests`).

**Spec:** `docs/superpowers/specs/2026-12-09-post-why-not-emailed-design.md`

**Start:** build on a fresh branch from `main` **only after piece 1 (held copies,
`docs/superpowers/specs/2026-12-09-held-copies-design.md`) has merged**; it edits
`email-reason.ts`, `post-section.tsx`, `post-row.tsx`. Branch from the merged `main`:
one PR, never stacked. Work in a worktree; never switch branches in the main checkout. Do not
touch `match_list_page` / `match_list_counts`.

## Global Constraints

- No change to matching, `email_send_fit`, `post_email_block` or any SQL; no migration.
- Places stay worldwide, region, country or city; no US states.
- UI from `components/ui` and theme tokens only (`apps/web/DESIGN.md`).
- Exact words:
  - stack, named: `Not emailed automatically: {list} isn't in your skills` (one) /
    `Not emailed automatically: {list} aren't in your skills` (several); list joined
    `A`, `A and B`, `A, B and C`.
  - stack, nothing to name: `Not emailed automatically: its main technology isn't in your skills`
    (today's).
  - location, no place: `Not emailed automatically: the post doesn't say where the job is`
  - location, other: `Not emailed automatically: the location isn't confirmed for you` (today's).
  - check-list mark label: `Held the email`.
- Arrangement order remote, hybrid, onsite; joined with `or`; first label as the vocabulary
  gives it, the rest lower case ("Remote or onsite"). `unstated` never shown.

## Review Focus

1. A role matched by two profiles that fail differently (one location, one stack): each profile's
   "Why it matched" marks its own blocker; How to apply words the email's profile (the first
   qualified row). Test in Task 5.
2. A review the user moved to Matches on `stack`: the stack check is waived, so stack is never
   marked "Held the email" for that profile. Test in Tasks 1 and 5.
3. A role whose code is `email_settled` with a skipped row whose reason is a fit code (rows
   skipped at deploy): named words too. Test in Task 4.
4. A job-board listing (or a post role with no fit block) never shows the held mark, even when
   `sendFit` of its checks is not null. Test in Task 5.
5. Openings that are all `unstated` while the top-level fact is stated: the top-level fact still
   shows. Test in Task 3.

---

### Task 1: `sendFit` and its shared cases

**Files:**

- Create: `libs/database/src/matches/send-fit.ts`
- Create: `libs/database/src/matches/send-fit.cases.ts`
- Modify: `libs/database/src/matches/index.ts` (export both)
- Test: `libs/database/src/matches/send-fit.spec.ts`

**Interfaces:**

- Produces:
  ```ts
  export type SendFit = { code: 'location_unconfirmed'; why: 'no_place' | 'other' } | { code: 'lead_stack_uncovered'; missing: string[] }; // unit codes, in checks order
  export function sendFit(checks: unknown, reviewedRule: string | null): SendFit | null;
  export type SendFitCase = { name: string; checks: unknown; reviewedRule: string | null; code: 'location_unconfirmed' | 'lead_stack_uncovered' | null };
  export const SEND_FIT_CASES: readonly SendFitCase[];
  ```

Rule, exactly as `email_send_fit` (migration `20261205T0025_post_send_fit`): checks not an array
→ both missing. Location first: `reviewedRule !== 'location'` and the `location` check's outcome
is not `pass` → location. Then `reviewedRule !== 'stack'` and not (stack outcome `pass` and
`detail.units` a non-empty array and every unit of the highest `importance` has non-null
`mastery`) → stack. `missing` = the units of the highest importance with null/absent `mastery`
(empty when there are no units). `why` = `no_place` when the location check's `detail` is not an
array, or every entry's `places` is empty or absent; else `other`.

- [ ] **Step 1: Write `SEND_FIT_CASES`** with at least these, each a full `checks` array of
      `location` and `stack` entries shaped like dev's (`{ rule, outcome, detail }`):
      fits (both pass, top units covered) → null; location `unknown` → location; location `fail` →
      location; location `unknown` + `reviewedRule: 'location'` → null; stack `pass` with tie at top
      importance, one uncovered → stack; stack `pass`, no `units` → stack; stack `pass`, empty units
      → stack; stack `fail` → stack; stack `fail` + `reviewedRule: 'stack'` → null; both failing →
      location; checks `null` → location; dev's BHG case (units csharp 9 null, dotnet 9 null, react 8
      10, typescript 8 10, azure 6 null) → stack.
- [ ] **Step 2: Write the failing spec**

  ```ts
  it.each(SEND_FIT_CASES)('$name', (c) => expect(sendFit(c.checks, c.reviewedRule)?.code ?? null).toBe(c.code));
  it('names the uncovered top units', () => expect(sendFit(BHG, null)).toEqual({ code: 'lead_stack_uncovered', missing: ['csharp', 'dotnet'] }));
  it('no place when no opening names one', () => expect(sendFit(locUnknown([{ places: [] }]), null)).toEqual({ code: 'location_unconfirmed', why: 'no_place' }));
  it('other when an opening names a place', () => expect(sendFit(locUnknown([{ places: [{ kind: 'country', code: 'US' }] }]), null)).toEqual({ code: 'location_unconfirmed', why: 'other' }));
  ```

- [ ] **Step 3: Run** `npx nx test @xjobs/database -- send-fit` → FAIL (module not found).
- [ ] **Step 4: Implement `sendFit`** in `send-fit.ts`; export it, its types and the cases from
      `index.ts`.
- [ ] **Step 5: Run** `npx nx test @xjobs/database -- send-fit` → PASS.
- [ ] **Step 6: Commit** `feat(database): sendFit mirrors email_send_fit with shared cases`

### Task 2: The SQL agrees with the shared cases

**Files:**

- Create: `apps/db-tests/src/send-fit-parity.db.spec.ts`

**Interfaces:**

- Consumes: `SEND_FIT_CASES` from `@xjobs/database/matches` (Task 1).

- [ ] **Step 1: Write the spec**: for each case, run as the admin connection (the `sql` helper
      pattern of `email-queue.db.spec.ts`, `admin` from `./support/admin.js`)
      `SELECT public.email_send_fit($1::jsonb, $2) AS code` with `JSON.stringify(c.checks)` and
      `c.reviewedRule`, and `expect(rows[0].code, c.name).toBe(c.code)`.
- [ ] **Step 2: Run** `pnpm db:test -- send-fit-parity` (local Supabase up) → PASS. If a case
      fails, the TypeScript is wrong (the SQL is the rule): fix Task 1, not the SQL.
- [ ] **Step 3: Commit** `test(db): email_send_fit agrees with the shared send fit cases`

### Task 3: Arrangement lists every option

**Files:**

- Modify: `apps/web/src/lib/matches/facts.ts` (`arrangementLine`)
- Test: `apps/web/src/lib/matches/facts.spec.ts`

**Interfaces:**

- Produces: `arrangementLine(facts: unknown): string | null` (same signature, new words).

- [ ] **Step 1: Write failing tests**

  ```ts
  it('lists every opening arrangement, remote first', () => {
    const facts = {
      arrangement: { code: 'onsite', label: 'Onsite' },
      openings: [
        {
          arrangements: [
            { code: 'onsite', label: 'Onsite' },
            { code: 'remote', label: 'Remote' },
          ],
          places: [],
        },
      ],
    };
    expect(arrangementLine(facts)).toBe('Remote or onsite');
  });
  it('joins three across openings once each', () => /* hybrid+onsite in one, remote+hybrid in another */ expect(arrangementLine(f3)).toBe('Remote or hybrid or onsite'));
  it('keeps the top-level fact when no opening states one', () => /* openings all unstated, top Hybrid */ expect(arrangementLine(f4)).toBe('Hybrid'));
  ```

  Keep the existing "falls back to the openings" and null tests passing.

- [ ] **Step 2: Run** `npx nx test @xjobs/web -- facts` → FAIL.
- [ ] **Step 3: Implement**: openings' codes, `unstated` dropped, unique, sorted by
      `['remote','hybrid','onsite']`; labels from the opening entries; join per Global Constraints;
      fall back to the top-level label only when that list is empty.
- [ ] **Step 4: Run** `npx nx test @xjobs/web` → PASS (fix any row or detail spec that asserted the old
      single "Onsite" for multi-option fixtures; a one-option fixture reads as before).
- [ ] **Step 5: Commit** `feat(web): arrangement shows every option the job offers`

### Task 4: Named words in How to apply

**Files:**

- Modify: `apps/web/src/lib/posts/email-reason.ts`
- Modify: `apps/web/src/components/posts/post-section.tsx` (`PostSection`, `HowToApply`)
- Modify: `apps/web/src/components/posts/posts-view.tsx`, `apps/web/src/components/posts/post-detail.tsx` (pass the new props)
- Test: `apps/web/src/lib/posts/email-reason.spec.ts`, `apps/web/src/components/posts/post-section.spec.tsx`

**Interfaces:**

- Consumes: `sendFit`, `SendFit` (Task 1); `fitBlock(code, settled)` (existing).
- Produces (in `email-reason.ts`):

  ```ts
  export function sendFitText(fit: SendFit, techLabel: (code: string) => string): string;
  /** The row the email uses: the first row qualified, or moved from review to Matches. */
  export function emailRow<R extends { outcome: string; reviewChoice?: string | null; reviewRule?: string | null }>(rows: R[]): R | undefined;
  /** The rule a settled review waives: reviewRule when outcome review and reviewChoice qualified, else null. */
  export function reviewedRule(row: { outcome: string; reviewChoice?: string | null; reviewRule?: string | null }): string | null;
  ```

  `PostSection` gains optional props `emailChecks?: { checks: unknown; reviewedRule: string | null }`
  and `techLabel?: (code: string) => string`.

- [ ] **Step 1: Failing unit tests** for `sendFitText`: `['csharp','dotnet']` with labels C#/.NET
      → `Not emailed automatically: C# and .NET aren't in your skills`; one → `… React isn't in your
skills`; three → `A, B and C aren't`; `missing: []` → today's stack text; `no_place` and `other`
      → the Global Constraints words. `reviewedRule` and `emailRow` on a qualified row, an accepted
      review row, an undecided review row (skipped).
- [ ] **Step 2: Failing component tests** (`post-section.spec.tsx`): with `emailReason:
'lead_stack_uncovered'` and `emailChecks` of the BHG case, How to apply shows the named C# /
      .NET words; with `emailReason: 'email_settled'` and a settled skipped row reason
      `location_unconfirmed` and no-place checks, it shows `…the post doesn't say where the job is`;
      without `emailChecks` it shows today's code words.
- [ ] **Step 3: Run** `npx nx test @xjobs/web -- email-reason post-section` → FAIL.
- [ ] **Step 4: Implement**: in `HowToApply`, when `fitBlock(emailReason, emailCtx.settled)` and
      `emailChecks` are set and `sendFit(...)` is not null, use `sendFitText`; else today's
      `emailReasonText`. In `posts-view.tsx` and `post-detail.tsx`, pass
      `emailChecks` from `emailRow(rows)` (`{ checks: row.checks, reviewedRule: reviewedRule(row) }`)
      and `techLabel` from `labels.techs` (`label ?? code`, as `match-detail.tsx` does).
- [ ] **Step 5: Run** `npx nx test @xjobs/web` → PASS.
- [ ] **Step 6: Commit** `feat(web): How to apply names what held the email`

### Task 5: "Why it matched" marks the check that held the email

**Files:**

- Modify: `apps/web/src/components/matches/match-detail.tsx`
- Modify: `apps/web/src/components/posts/posts-view.tsx` (pass `sendHeld`)
- Test: `apps/web/src/components/matches/match-detail.spec.tsx`

**Interfaces:**

- Consumes: `sendFit` (Task 1), `sendFitText`, `reviewedRule` (Task 4).
- Produces: `MatchDetail` prop `sendHeld?: boolean` (the role's email is held by the send fit;
  posts-view passes `fitBlock(details.emailReason, ctx.settled) != null`, nothing else passes it).

- [ ] **Step 1: Failing tests**:
  - `sendHeld` with the BHG checks: the Stack line has the `Held the email` mark (icon
    `aria-label="Held the email"`, `text-warning` as the Unknown icon) and reads the named
    sentence; Location keeps ✓ and `(unsure)`.
  - Two rows, profile A location `unknown`, profile B stack uncovered: switching profile moves
    the mark from Location to Stack.
  - Accepted review on `stack` (`outcome: 'review', reviewChoice: 'qualified', reviewRule:
'stack'`) with uncovered top units and location pass: no held mark.
  - Without `sendHeld` (a listing, or a fitting post), the same checks render as today.
- [ ] **Step 2: Run** `npx nx test @xjobs/web -- match-detail` → FAIL.
- [ ] **Step 3: Implement**: when `sendHeld`, `const held = sendFit(shown.checks,
reviewedRule(shown))`; the line whose `rule` is `location` (held code `location_unconfirmed`) or
      `stack` (`lead_stack_uncovered`) renders the held icon and `sendFitText(held, techLabel)` in
      place of its mark and text. Pass `sendHeld` from `posts-view.tsx`.
- [ ] **Step 4: Run** `npx nx affected -t lint test build typecheck` → all green.
- [ ] **Step 5: Commit** `feat(web): Why it matched marks the check that held the email`

### Task 6: Ship

- [ ] **Step 1:** Update the spec's "The named reason" line on `missing` for a failed stack (the
      top-importance rule, Task 1) and mark the spec built in its Status line.
- [ ] **Step 2:** Push the branch (`git push -u origin <branch>`) and open one PR to `main`
      (`gh pr create`) whose body lists the spec's three dev checks for after deploy.
