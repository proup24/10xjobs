# Post eval flakiness part 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full post eval re-reads a hiring post whose verdict came out `hiring (unsure)` and counts it as kept when both retries are sure. #38 comes off the role-kind check, so #275 can get a steady eval.

**Architecture:** A new `hiring-retry.ts` mirrors #286's `role-kind-retry.ts`. `runPostEval` queues the hiring retry reads through the same queue and workers as role-kind retries; one retry read serves both when a post needs both. `summarizePosts` counts a cleared post as kept in hiringKept, in both the all-cases bars and the owner-reviewed bars. Every other bar still uses first reads only.

**Tech Stack:** TypeScript (strict, nodenext), Vitest, Nx.

**Spec:** `docs/superpowers/specs/2026-12-25-post-eval-flakiness-part-2-design.md`

## Global Constraints

- Branch `feat/post-eval-hiring-retries` from `origin/main`, in a new worktree `.worktrees/post-eval-hiring-retries`. One PR to `main` for Tasks 1–3. Task 4 is a commit on `feat/ml-vs-ai-role` (PR #275), after Tasks 1–3 merge.
- Retries run only in a full `--posts` run; a `--case` subset gets no retries.
- Retried posts: label `hiring`, not borderline, generation not failed, first read `hiring` with confidence `unsure`. Nothing else is retried for hiring.
- `HIRING_RETRIES = 2`. Kept only if reads 2 and 3 are both sure `hiring` and no retry was stopped by a limit.
- Only hiringKept changes. wrongSends, contactEmailExact and the role fact bars use first reads only.
- Print line shape: `#180 hiring: unsure, sure ✓, unsure ✗ → miss` (or `→ kept`, or `→ miss (retry not run)`).
- A limit or provider stop marks every unfinished hiring retry `notRun`; a not-run retry is a miss.
- No change to bars, thresholds, prompts or any label other than #38.

## Review Focus

1. **A post that needs both a role-kind retry and a hiring retry.** Expect one read 2 for both, and a read 3 when either still needs it. Each result is recorded independently (Task 2, `one read serves both retries`).
2. **Read 2 unsure.** Read 3 is not queued for hiring, and the post is a miss (Task 2, `stops after an unsure read 2`).
3. **A borderline hiring post that came out unsure.** It is not retried; it is already left out of hiringKept (Task 1, `needsHiringRetry`).
4. **A cleared post that is owner-reviewed.** The owner hiringKept bar counts it as kept too (Task 3, `owner bars count cleared posts`).
5. **A retry read whose generation fails.** It counts as not sure, so a miss, and the run does not crash (Task 1, `hiringReadOf on a failed read`).

---

### Task 1: Hiring retry helpers

**Files:**

- Create: `apps/xjobs/src/modules/processor/golden/posts/hiring-retry.ts`
- Test: `apps/xjobs/src/modules/processor/golden/posts/hiring-retry.spec.ts`

**Interfaces:**

- Consumes: `PostScore` from `./score-posts` (fields `label`, `borderline`, `failed`, `got: { value; confidence } | null`, `index`, `sureHiring`), and `Confidence` from `../../schema`.
- Produces:

```ts
export const HIRING_RETRIES = 2;
export interface HiringRead {
  read: 1 | 2 | 3;
  got: { value: string; confidence: Confidence } | null; // null: generation failed
  sure: boolean; // got is hiring with confidence sure
  failed: string[] | null;
}
export interface HiringRetry {
  index: number;
  reads: HiringRead[];
  notRun: boolean;
  pass: boolean;
}
export function needsHiringRetry(score: PostScore): boolean;
export function hiringReadOf(score: PostScore, read: 1 | 2 | 3): HiringRead;
export function hiringRetryPasses(retry: Pick<HiringRetry, 'reads' | 'notRun'>): boolean;
```

- [ ] **Step 1: Write the failing tests in `hiring-retry.spec.ts`**

Build `PostScore`s the way `role-kind-retry.spec.ts` does.

- `needsHiringRetry`: true for label `hiring`, `borderline: false`, `failed: null`, `got: { value: 'hiring', confidence: 'unsure' }`. False for each of the following, with the other fields unchanged: `got.confidence: 'sure'`; `got.value: 'junk'`; `got: null` with `failed: ['x']`; `borderline: true`; label `not_hiring`.
- `hiringReadOf on a failed read`: `{ read: 2, got: null, sure: false, failed: ['x'] }`.
- `hiringReadOf` on `hiring (sure)` gives `sure: true`, and on `hiring (unsure)` gives `sure: false`.
- `hiringRetryPasses`: true for reads `[1 unsure, 2 sure, 3 sure]`. False for `[1, 2 sure]` (no read 3), `[1, 2 unsure]`, `[1, 2 sure, 3 unsure]`, and for `[1, 2 sure, 3 sure]` with `notRun: true`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs --output-style=static -- hiring-retry`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `hiring-retry.ts` with the interfaces above**

`hiringRetryPasses` ignores read 1, as `retryPasses` does in `role-kind-retry.ts`.

- [ ] **Step 4: Run them and see them pass**

Run: `npx nx test xjobs --output-style=static -- hiring-retry`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/processor/golden/posts/hiring-retry*.ts
git commit -m "feat(processor): hiring retry helpers for the post eval"
```

### Task 2: Queue hiring retries in `runPostEval`

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/run-posts.ts` (`PostEvalRun`, `QueueItem`, `runPostEval` options, `scheduleRetries`, `recordRetry`, the end-of-run sweep)
- Test: `apps/xjobs/src/modules/processor/golden/posts/run-posts.spec.ts`

**Interfaces:**

- Consumes: everything Task 1 produces.
- Produces:
  - `runPostEval` option `retryHiring?: boolean`.
  - Option `onHiringRetryRead?: (index: number, read: 2 | 3, result: HiringRead) => void`.
  - `PostEvalRun.hiringRetries: HiringRetry[]`, sorted by index; `[]` when `retryHiring` is off.
  - `QueueItem` gains `hiring: boolean`: this retry read also re-reads the verdict. It is false for first reads.
  - Hiring retry reads add to the existing `retryCost`.

- [ ] **Step 1: Write the failing tests in `run-posts.spec.ts`**

Use the fake pipeline the existing role-kind retry tests use, with scripted reads per case.

- `retries an unsure hiring post twice and keeps it when both are sure`: case labelled hiring, reads `hiring unsure`, `hiring sure`, `hiring sure`. Expect `hiringRetries` to be `[{ index, pass: true, notRun: false, reads.length: 3 }]`, `retryCost.reads === 2`, and `scores` to hold only the first read.
- `stops after an unsure read 2`: reads `unsure`, `unsure`. Expect 2 reads in total, and `pass: false`.
- `one read serves both retries`: a post whose first read misses a checked role kind and is `hiring unsure`. Read 2 gets the role right and the verdict sure; read 3 gets both right. Expect 3 pipeline calls for the case, the role-kind retry `pass: true` and the hiring retry `pass: true`.
- `read 3 when only one still needs it`: as above, but read 2 gets the role wrong and the verdict sure. Expect a read 3, that the role-kind retry records no read 3, and that the hiring retry records read 3.
- `no hiring retries without retryHiring`: the same unsure case with `retryHiring` off gives `hiringRetries: []` and 1 call.
- `a limit stop marks unfinished hiring retries not run`: the limit trips after read 1. Expect `notRun: true` and `pass: false`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs --output-style=static -- run-posts`
Expected: the new tests FAIL; the existing ones pass.

- [ ] **Step 3: Implement**

- In `scheduleRetries`, also create a `HiringRetry` when `options.retryHiring && needsHiringRetry(score)`, add it to an unfinished set, and queue one read 2 with `caseIds` (possibly `[]`) and `hiring`.
- In `recordRetry`, when `item.hiring`, push `hiringReadOf(score, read)`, call `onHiringRetryRead`, and include hiring in read 3 when read 2 was sure.
- Queue read 3 when any role or the hiring verdict still needs it.
- In the end-of-run sweep, set `notRun` and `pass` (via `hiringRetryPasses`), and sort by index.

- [ ] **Step 4: Run them and see them pass**

Run: `npx nx test xjobs --output-style=static -- run-posts role-kind-retry hiring-retry`
Expected: PASS, the existing role-kind tests included.

- [ ] **Step 5: Commit**

```bash
git add apps/xjobs/src/modules/processor/golden/posts/run-posts*.ts
git commit -m "feat(processor): re-read unsure hiring posts in the post eval"
```

### Task 3: Score, print and document

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/score-posts.ts` (`barsOf`, `summarizePosts`, the hiringKept failure line, `PostEvalReport`)
- Modify: `apps/xjobs/src/scripts/processor-eval.ts` (pass `retryHiring: !selected`; print; the not-run message)
- Modify: `CLAUDE.md` (the `processor:eval` line)
- Test: `apps/xjobs/src/modules/processor/golden/posts/score-posts.spec.ts`

**Interfaces:**

- Consumes: `HiringRetry` (Task 1) and `PostEvalRun.hiringRetries` (Task 2).
- Produces:
  - `summarizePosts(scores, retries = [], hiringRetries: HiringRetry[] = [])`.
  - `barsOf(scores, verdictBlocked, roleBlocked, keptByRetry: Set<number>)`.
  - `PostEvalReport.hiringRetried: HiringRetry[]`.

- [ ] **Step 1: Write the failing tests in `score-posts.spec.ts`**

- `a cleared hiring retry counts as kept`: 20 hiring scores, one of which is `hiring unsure`. With no retries, hiringKept is 0.95. With a passing `HiringRetry` for that index, it is 1.0, and its failure line ends with `(cleared by retries)`.
- `a failed hiring retry stays a miss`: the same, but the retry has `pass: false`. hiringKept stays 0.95, with no "cleared" suffix.
- `owner bars count cleared posts`: the unsure score is `ownerReviewed: true`, so `ownerBars.hiringKept` rises the same way.
- `other bars ignore hiring retries`: a passing hiring retry leaves `wrongSends`, `contactEmailExact` and `roleFacts` exactly as with no retries.

- [ ] **Step 2: Run them and see them fail**

Run: `npx nx test xjobs --output-style=static -- score-posts`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement**

- In `barsOf`, a gated hiring score is kept when `s.sureHiring || keptByRetry.has(s.index)`.
- `summarizePosts` builds the set from passing hiring retries and passes it to both `barsOf` calls. It marks those posts' hiringKept failure lines `(cleared by retries)`, the same way `markCleared` marks role kinds, and returns `hiringRetried`.
- In `processor-eval.ts`:
  - Pass `retryHiring: !selected` next to `retryRoleKind`.
  - Pass `run.hiringRetries` to `summarizePosts`.
  - Print one line per hiring retry after the role-kind retry lines, in the Global Constraints shape: confidence words from each read, `✓` for sure and `✗` for not, `failed` for a read that never generated.
  - Add `N hiring retries not run.` to the STOPPED message.
  - Print live retry reads through `onHiringRetryRead`, like `onRetryRead`.
- In `CLAUDE.md`'s `processor:eval` line, after the role-kind retry clause, add: "a hiring post whose verdict comes out unsure is also re-read twice and counts as kept only if both retries are sure".

- [ ] **Step 4: Run them and see them pass, then run what CI runs**

Run: `npx nx test xjobs --output-style=static -- score-posts run-posts hiring-retry role-kind-retry golden`
Expected: PASS.

Run: `npx nx affected -t lint test build typecheck --base=origin/main`
Expected: all green.

- [ ] **Step 5: Commit, push, open the PR**

```bash
git add -A apps/xjobs/src/modules/processor/golden/posts apps/xjobs/src/scripts/processor-eval.ts CLAUDE.md
git commit -m "feat(processor): hiringKept counts posts kept by two sure retries"
git push -u origin feat/post-eval-hiring-retries
gh pr create --base main --title "feat(processor): re-read unsure hiring posts in the post eval, keep on two sure retries"
```

The PR body links the spec and says no paid eval was run. The first full run is #275's.

### Task 4: #38 either kind, then #275's eval (after the Task 3 PR merges)

**Files:**

- Modify, on `feat/ml-vs-ai-role` (worktree `.worktrees/ml-vs-ai-role`): `apps/xjobs/src/modules/processor/golden/posts/cases.json` (case 38) and `apps/xjobs/src/modules/processor/golden/posts/golden-posts.spec.ts` (the pinned checked count)

- [ ] **Step 1: Take main into #275**

Run: `git fetch origin && git merge --no-edit origin/main`
Expected: no conflicts.

- [ ] **Step 2: Change the label as commit 6e8889e0 did for #117**

- On case 38's "Tech Lead Fullstack" role, remove `"roleKindCheck": true`.
- Append to its note: `; role kind of the Tech Lead Fullstack role not checked: the owner accepts either kind (2026-12-25, read tech_lead in 2 of 3 reads in ML vs AI post eval run 8)`.
- In `golden-posts.spec.ts`, change `toBe(22)` to `toBe(21)`, and add #38 to the comment's list.

- [ ] **Step 3: Run the golden tests**

Run: `npx nx test xjobs --output-style=static -- golden`
Expected: PASS.

- [ ] **Step 4: Commit and push**

```bash
git commit -am "test(processor): owner accepts either role kind on post #38"
git push -u origin feat/ml-vs-ai-role
```

- [ ] **Step 5: One paid post eval (about $5, approved by the owner on 2026-12-25)**

Run: `pnpm --filter @xjobs/xjobs processor:eval -- --posts`
Expected: `overall: PASS` and an `EMAIL_SENDING_KEY` line.

- If it passes, put the key and the summary in #275's body.
- If it fails, stop and report to the owner. No second run without their OK.
