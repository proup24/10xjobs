# Post eval flakiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One post eval (`processor:eval -- --posts`) on a sound prompt passes most of the time. It still fails on a wrong, lost or new address and on a role kind the model misreads persistently.

**Architecture:** Two changes to the post eval's scoring, shipped as two PRs to `main`, one after the other (never stacked).

- PR 1 rewrites contactEmailExact in `scorePost` from role-count and per-pair matching to address-level rules. The role count becomes a warning line.
- PR 2 teaches `runPostEval` to re-read, inside the same run, only the posts whose checked role kind missed on its first read. It reads them up to 2 more times, and `summarizePosts` passes a checked role only if both retries read it right.

Only first reads count toward every other bar.

**Tech Stack:** TypeScript (strict, nodenext), Vitest, Nx. The code lives in `apps/xjobs/src/modules/processor/golden/` and `apps/xjobs/src/scripts/processor-eval.ts`.

**Spec:** `docs/superpowers/specs/2026-12-21-post-eval-flakiness-design.md`, read through its "Decisions (owner, 2026-12-24)" section. The decisions override the spec's option D: the owner chose "retry only the failed ones; 2 retries, both right".

## Global Constraints

- No paid eval runs while building. Tests use fake models and stub pipelines only. `processor:eval` is never run in CI.
- No change to golden labels (`golden/posts/cases.json`), to `roleKindCheck` or `borderline` markers, or to `golden-posts.spec.ts` pins.
- No prompt or schema change. `emailGateKey` (prompt hash | schema version | model) must not change, so the merged code does not move any key.
- Do not touch PR #275 or its branch.
- Borderline posts stay in contactEmailExact (decision 3 of the spec).
- `--case` subset runs: no bars, no key, no retries.
- The key is printed only when the whole full run passes (`postRunPasses`), as today.
- Address comparison is trimmed and case-insensitive everywhere (reuse `sameEmail`'s normalisation).
- CI: `npx nx affected -t lint test build typecheck` green on each PR.
- Push only as `git push -u origin <branch>`; open each PR to `main` with `gh pr create`. Work in a worktree off `main`; other sessions share the main checkout.

## Review Focus

1. **A retry queued for the last post, when the queue is already empty.** Workers that found the queue empty have exited. The worker that ran the first read must pick its own retry up. Test in Task 4.
2. **A usage limit hit during a retry read.** The post's index must not go into `notRun`, since its first read was scored. The retry is marked not run, the role fails, the run fails and no key is printed. Test in Task 4.
3. **A post with several checked roles where only some miss.** Only the roles that missed are retried. Retry 2 runs only for roles still passing after retry 1, and a post with none left gets no retry 2. Test in Task 4.
4. **A retry read that extracts the post's roles differently** (the checked role is not extracted or does not pair). That read counts as wrong (`got: null`), as a first read already does. Test in Task 3.
5. **A paired role whose extracted email is null while its labelled address sits on another extracted role.** Not a miss: the address still gets the application (call made in this plan, see Task 1). Also, an address differing only in case or spaces is the same address. Tests in Task 1.

---

## PR 1: contactEmailExact by address (branch `feat/post-eval-email-scoring`)

### Task 1: Address-level contactEmailExact, role count as a warning

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/score-posts.ts`. Touches `PostScore` (lines 58–67), `scorePost` (lines 181–209), `PostFailure.bar` (line 288) and `failuresOf` (lines 535–547).
- Test: `apps/xjobs/src/modules/processor/golden/posts/score-posts.spec.ts`

**Interfaces:**

- Produces:
  ```ts
  export type EmailMiss =
    | { kind: 'wrong'; roleKey: string; want: string; got: string }
    | { kind: 'lost'; address: string; roleKeys: string[] } // labelled role keys carrying it
    | { kind: 'new'; address: string; roleKeys: string[] }; // extracted role keys carrying it
  // PostScore gains: emailMisses: EmailMiss[]  (empty when not labelled hiring)
  // PostScore.emailExact: null when no labelled and no extracted role has an address; else emailMisses.length === 0
  // PostScore.roleCountMiss: unchanged meaning, now a warning only
  // PostFailure['bar'] gains 'roleCount'
  ```

The rule, for a case labelled hiring. Addresses are normalised with trim and lowercase.

- `labelled` is the set of the labelled roles' non-null `contactEmail`s. `extracted` is the set of the extracted roles' non-null `howToApply.email`s.
- **wrong:** every pair from `pairRoles` where both sides have an address and they differ. This catches #151 and swapped addresses.
- **lost:** every address in `labelled` and not in `extracted`. This catches #77, #80 and #155, and every labelled address of a failed generation.
- **new:** every address in `extracted` and not in `labelled`.
- Not a miss: an extra or split extracted role with no address or with a labelled address, and a paired role with a null email whose labelled address another extracted role carries.

The `emails` array stays as it is (it is in the written report). Delete `if (roleCountMiss) emailExact = false`, and update the `emailExact` and `scorePost` doc comments to match.

Failure lines (exact copy):

- wrong: `role ${roleKey}: want ${want}, got ${got}` (bar `contactEmailExact`)
- lost: `lost application: ${address} (labelled on ${roleKeys.join(', ')}) is on no extracted role` (bar `contactEmailExact`)
- new: `new recipient: ${address} (extracted on ${roleKeys.join(', ')}) is on no labelled role` (bar `contactEmailExact`)
- role count: `warning: ${want} roles labelled, ${got} extracted` (bar `roleCount`, pushed when `roleCountMiss`)

`roleCount` is not in `BORDERLINE_BARS`, so a borderline post's warning shows in `failures`, as `roleKey` warnings do. Warnings never affect `pass`, because `pass` comes from the bars.

- [ ] **Step 1: Write the failing tests** in `describe('the post eval')`, using the file's `assembled`, `role`, `labelRole`, `goldenCase` and `passingSet` helpers. Only `jobs@acme.com` and `cv@acme.com` are in the fixture post text.

  ```ts
  it('passes #128: one labelled role, 17 extracted at the same address', async () => {
    const got = await assembled(
      'hiring',
      'sure',
      Array.from({ length: 17 }, (_, i) => role(`Backend Engineer ${i + 1}`, 'jobs@acme.com')),
    );
    const score = scorePost(goldenCase('hiring', [labelRole('Backend Engineer', 'jobs@acme.com')]), got, { index: 128 });
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBe(true);
    expect(report.bars.contactEmailExact.pass).toBe(true);
    expect(report.failures).toContainEqual({ index: 128, bar: 'roleCount', reason: 'warning: 1 roles labelled, 17 extracted' });
    expect(report.failures.filter((f) => f.bar === 'contactEmailExact')).toEqual([]);
  });

  it('does not score #102: one labelled role, two extracted, no email anywhere', async () => {
    const got = await assembled('hiring', 'sure', [role('Backend Engineer', null), role('Frontend Engineer', null)]);
    const score = scorePost(goldenCase('hiring', [labelRole('Backend Engineer', null)]), got, { index: 102 });
    const report = summarizePosts([...(await passingSet()), score]);
    expect(score.emailExact).toBeNull();
    expect(report.bars.contactEmailExact).toMatchObject({ scored: 1, pass: true });
    expect(report.failures).toContainEqual({ index: 102, bar: 'roleCount', reason: 'warning: 1 roles labelled, 2 extracted' });
  });

  it('fails a wrong address on a paired role (#151)', async () => {
    // labelled jobs@acme.com, extracted cv@acme.com on the same role
    expect(score.emailExact).toBe(false);
    expect(report.failures).toContainEqual({ index: 151, bar: 'contactEmailExact', reason: 'role backend-engineer: want jobs@acme.com, got cv@acme.com' });
  });

  it('fails a labelled address no extracted role carries (#77)', async () => {
    // labelled: Backend Engineer jobs@acme.com, Frontend Engineer cv@acme.com; extracted: Backend Engineer jobs@acme.com only
    expect(score.emailExact).toBe(false);
    expect(report.failures).toContainEqual({ index: 77, bar: 'contactEmailExact', reason: 'lost application: cv@acme.com (labelled on frontend-engineer) is on no extracted role' });
  });

  it('fails an extracted role with an address no labelled role has', async () => {
    // labelled: Backend Engineer jobs@acme.com; extracted: Backend Engineer jobs@acme.com, QA Engineer cv@acme.com
    expect(score.emailExact).toBe(false);
    expect(report.failures).toContainEqual({ index: 9, bar: 'contactEmailExact', reason: 'new recipient: cv@acme.com (extracted on qa-engineer) is on no labelled role' });
  });

  it('does not fail a paired role with no email when its labelled address is on another extracted role', async () => {
    // labelled: Backend Engineer jobs@acme.com; extracted: Backend Engineer null, Backend Developer jobs@acme.com
    expect(score.emailExact).toBe(true);
  });

  it('compares addresses trimmed and case-insensitively', () => {
    // scorePost on a hand-built doc (fixtureHiringPost from ../../schema/fixture-post.testing, roles[0].howToApply.email = ' JOBS@acme.com ')
    // against a label of jobs@acme.com: emailExact true, no lost or new line
  });
  ```

  Then update the existing tests that the decided rule flips, to the new copy and outcome:
  - line ~300, "pairs roles by role key order…": the extra QA role at the labelled `jobs@acme.com` now passes. Rename it to "…and an extra role at a labelled address is not a miss" and expect `emailExact` `true`. The `emails` array assertion is unchanged.
  - line ~629, "counts a missing role on a reviewed hiring case as an email miss": no email anywhere now gives `emailExact` `null` and a `roleCount` warning line. Rename it "warns on a missing role with no email anywhere, without scoring it".
  - line ~296: the expected reason becomes `new recipient: jobs@acme.com (extracted on backend-engineer) is on no labelled role`.
  - line ~882 (borderline, missing contact email): the expected reason becomes `lost application: jobs@acme.com (labelled on backend-engineer) is on no extracted role`. The bar still fails, since borderline posts stay in the bar.
  - line ~253 (failed generation): add `expect(report.failures).toContainEqual({ index: 4, bar: 'contactEmailExact', reason: 'lost application: jobs@acme.com (labelled on backend-engineer) is on no extracted role' })`.

- [ ] **Step 2: Run them to make sure the new ones fail**

  Run: `npx nx test xjobs -- src/modules/processor/golden/posts/score-posts.spec.ts`
  Expected: FAIL on the #128, #102, extra-role and new-copy assertions.

- [ ] **Step 3: Implement the rule** in `score-posts.ts` as specified above (`EmailMiss`, `emailMisses`, `emailExact`, the `'roleCount'` bar, the four failure lines). Remove the old per-pair `!sameEmail` loop and the old role-count line from `failuresOf`.

- [ ] **Step 4: Run the suite to make sure it passes**

  Run: `npx nx test xjobs -- src/modules/processor/golden`
  Expected: PASS, including `golden-posts.spec.ts` unchanged.

- [ ] **Step 5: Commit**

  ```bash
  git add apps/xjobs/src/modules/processor/golden/posts/score-posts.ts apps/xjobs/src/modules/processor/golden/posts/score-posts.spec.ts
  git commit -m "feat(processor): score post emails by address, role count as a warning"
  ```

### Task 2: PR 1 docs, CI and PR

**Files:**

- Modify: `apps/xjobs/src/scripts/processor-eval.ts`, lines 273–285. Change the borderline header copy only if it names the role count. `printPosts` already prints `roleCount` lines through `failures`, so check the output shape and change nothing else.
- Modify: `docs/superpowers/specs/2026-12-21-post-eval-flakiness-design.md`, status line: "PR 1 (email scoring) built in #<n>".

- [ ] **Step 1:** Run `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: all green.
- [ ] **Step 2:** Commit, then `git push -u origin feat/post-eval-email-scoring` and `gh pr create --base main`. The body says: what changes, the decided rule with its three misses, the five pinned cases, "no paid run; key unchanged", and that PR 2 (retries) opens only after this merges.

---

## PR 2: retry missed role kinds in the same run (branch `feat/post-eval-role-kind-retries`)

Start this only after PR 1 is merged: branch from the updated `origin/main` in a new worktree.

### Task 3: The retry rule, as pure functions

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/role-kind-check.ts`: `RoleKindCheckResult` gains `confidence`.
- Modify: `apps/xjobs/src/modules/processor/golden/score.ts`: nothing, unless a type needs widening. `summarize` keeps its own roleKindCheck pool, and the listing eval is unchanged.
- Create: `apps/xjobs/src/modules/processor/golden/posts/role-kind-retry.ts`
- Test: `apps/xjobs/src/modules/processor/golden/posts/role-kind-retry.spec.ts`, plus one case in `golden/role-kind-check` tests if they exist (else in `score.spec.ts`) for `confidence`.

**Interfaces:**

- Produces:

  ```ts
  // role-kind-check.ts
  export interface RoleKindCheckResult {
    caseId: string;
    pass: boolean;
    want: string;
    got: string | null;
    /** The read's position confidence; null when the role was not read. */ confidence: Confidence | null;
  }
  // checkRoleKind: confidence = doc.position.confidence; missedRoleKind: confidence = null

  // role-kind-retry.ts
  export const ROLE_KIND_RETRIES = 2;
  export interface RoleKindRead {
    read: 1 | 2 | 3;
    got: string | null;
    confidence: Confidence | null;
    pass: boolean;
    /** The generation's errors when this read never validated. */ failed: string[] | null;
  }
  export interface RoleKindRetry {
    index: number;
    caseId: string;
    want: string;
    reads: RoleKindRead[];
    /** A retry this role needed was stopped by a limit before it ran. */ notRun: boolean;
    pass: boolean;
  }
  /** The checked roles a generated first read missed; [] for a failed generation (it fails the run anyway). */
  export function missedChecks(score: PostScore): RoleKindCheckResult[];
  /** One read's result for `caseId` from a read scored with scorePost (a failed generation: got null, pass false). */
  export function readOf(score: PostScore, caseId: string, read: 2 | 3): RoleKindRead;
  /** True only when reads 2 and 3 both passed. */
  export function retryPasses(retry: Pick<RoleKindRetry, 'reads' | 'notRun'>): boolean;
  ```

  `readOf` finds the role's `roleKindCheck` in `score.roleFacts` by `caseId`. The caseId is `${index}:${labelKey}`, the same across reads. `scorePost` already yields a failed `roleKindCheck` for a marked role that was not extracted.

- [ ] **Step 1: Write the failing tests** in `role-kind-retry.spec.ts`. Build `PostScore`s with `scorePost` over `fixtureHiringPost()` (`../../schema/fixture-post.testing`), setting `roles[0].facts.position.value.roleKind` per read:
  - `missedChecks` returns the role whose kind misreads and not the one that matches, on a case with two `roleKindCheck` roles.
  - `missedChecks` returns `[]` for `scorePost(c, { failed: ['x'] })`.
  - `readOf` gives `{ read: 2, got: 'tech_lead', confidence: 'sure', pass: false, failed: null }` for a misread.
  - `readOf` on a read where the checked role is not extracted gives `got: null, pass: false`. This is Review Focus 4.
  - `readOf` on a failed generation gives `got: null, confidence: null, pass: false, failed: ['x']`.
  - `retryPasses`: true for reads [✗, ✓, ✓]. False for [✗, ✓, ✗], for [✗, ✗] (retry 2 never needed), for [✗, ✓] with `notRun: true`, and for [✗] with `notRun: true`.
  - `checkRoleKind` returns `confidence: 'unsure'` for a doc whose position confidence is `unsure`, and `missedRoleKind` returns `confidence: null`.
- [ ] **Step 2: Run them to make sure they fail.** Run: `npx nx test xjobs -- src/modules/processor/golden/posts/role-kind-retry.spec.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the interfaces above. Add `confidence` to every `RoleKindCheckResult` literal: `role-kind-check.ts`, and the `missedRoleKind` use in `score-posts.ts` needs nothing new. Fix any test literal that spells the type out.
- [ ] **Step 4: Run them to make sure they pass.** Run: `npx nx test xjobs -- src/modules/processor/golden`. Expected: PASS.
- [ ] **Step 5: Commit** with message `feat(processor): role-kind retry rule for the post eval`.

### Task 4: Schedule retries inside `runPostEval`

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/run-posts.ts`
- Test: `apps/xjobs/src/modules/processor/golden/posts/run-posts.spec.ts`

**Interfaces:**

- Consumes: `missedChecks`, `readOf`, `retryPasses`, `RoleKindRetry` and `ROLE_KIND_RETRIES` (Task 3).
- Produces:
  ```ts
  // runPostEval options gain:
  /** Re-read posts whose checked role kind missed (full runs only); default false. */
  retryRoleKind?: boolean;
  /** Called per retry read, with that read's result for each role it re-checked. */
  onRetryRead?: (index: number, read: 2 | 3, results: (RoleKindRead & { caseId: string })[]) => void;
  // PostEvalRun gains:
  retries: RoleKindRetry[];                       // sorted by index then caseId; [] when retryRoleKind is off
  retryCost: { reads: number; generatorCalls: number; costUsd: number };
  ```

Scheduling (the part the tests pin):

- Queue items become `{ c, index, read: 1 | 2 | 3, caseIds: string[] }`. First reads have `read: 1, caseIds: []`.
- After a first read is scored and recorded, if `retryRoleKind` is on and `missedChecks(score)` is not empty: create one `RoleKindRetry` per missed role with `reads: [first]`, then `queue.unshift` a read-2 item for those caseIds. Unshift so the post's reads finish close together.
- A retry read runs through the same `runOne` path: the same pipeline, transient retries up to `maxTries`, and usage-limit and provider stops. Its calls and cost add to `retryCost`, never to a `PostScore`. It is never `record`ed, so it never enters `scores` or `onScore`.
- After read 2: append `readOf(score, caseId, 2)` to each role. Queue a read-3 item only for the roles whose read 2 passed. A role whose read 2 failed is decided and gets no read 3.
- After read 3: append it. `pass = retryPasses(retry)`.
- A retry read whose generation fails counts as a wrong read for each of its roles (`readOf` handles it).
- `stop()` takes the item. Only read-1 items, the stopped one included, go to `notRun`. Every unfinished retry, whether the stopped item is a retry or a retry is still queued, gets `notRun: true, pass: false`.
- The worker loop is unchanged otherwise. A worker that queues a retry picks it up from the queue itself, which covers the last-post case.
- With `retryRoleKind` off, behaviour and output are identical to today, with `retries: []` and a zero `retryCost`.

Tests use a stub pipeline, `{ run: vi.fn(async () => ({ doc })) } as unknown as PostPipeline`, returning `fixtureHiringPost()` copies with `roles[0].facts.position.value.roleKind` set per call. Cases are `PostGoldenCase`s with a reviewed `Backend Engineer` role labelled `facts: { roleKind: 'backend' }, roleKindCheck: true` (the fixture's kind for role 0 is `fixtureDocument()`'s; read it and label to match).

- [ ] **Step 1: Write the failing tests** in a new `describe('role-kind retries')`:
  - "does not retry a checked role right on its first read": `pipeline.run` called once per case, and `retries` is `[]`.
  - "retries a missed role twice and passes it when both retries are right": reads ✗ ✓ ✓. `retries[0]` is `{ index: 0, reads: [read 1, 2, 3], pass: true, notRun: false }`. `scores` has one entry for the case and its `roleFacts` still holds the first read's failed check. `retryCost.reads` is 2.
  - "stops after retry 1 when it is wrong": reads ✗ ✗. 2 calls, `pass: false`, 2 reads.
  - "fails when retry 2 is wrong": reads ✗ ✓ ✗, `pass: false`.
  - "retries only the roles that missed, and runs retry 2 only for those still passing" (Review Focus 3): two checked roles. Role 0 misses on read 1 and role 1 passes. Then a second case where both miss on read 1, role 0 passes read 2 and role 1 fails it. Read 3 runs once, for role 0 only.
  - "runs a retry queued for the last post after the queue is empty" (Review Focus 1): `concurrency: 4`, three cases, only the last misses. The retries still run.
  - "counts a failed retry generation as a wrong read": read 2's output fails validation (quote not in the post) → `failed` set, `pass: false`.
  - "marks a retry stopped by a usage limit as not run, and keeps the case out of notRun" (Review Focus 2): read 2 throws `UsageLimitError`. Expect `notRun` to be `[]`, `retries[0]` to be `{ notRun: true, pass: false }`, `limitStop.reason` to be `usage_limit`, and the later first reads still queued to be listed in `notRun`.
  - "retries a transient failure inside a retry read": read 2 throws `TransientModelError` once, then reads right.
  - "never retries with retryRoleKind off": a miss, one call, `retries: []`.
- [ ] **Step 2: Run them to make sure they fail.** Run: `npx nx test xjobs -- src/modules/processor/golden/posts/run-posts.spec.ts`. Expected: the new tests FAIL. The existing ones still pass.
- [ ] **Step 3: Implement** the scheduling above in `run-posts.ts`. Update the `runPostEval` doc comment: retries share the workers, `maxTries` and the limit stop, and only first reads are scored.
- [ ] **Step 4: Run them to make sure they pass.** Run: `npx nx test xjobs -- src/modules/processor/golden/posts`. Expected: PASS.
- [ ] **Step 5: Commit** with message `feat(processor): re-read posts whose checked role kind missed, in the same run`.

### Task 5: The report decides checked roles with their retries

**Files:**

- Modify: `apps/xjobs/src/modules/processor/golden/posts/score-posts.ts`: `summarizePosts` and the `PostEvalReport.roleFacts` type.
- Test: `apps/xjobs/src/modules/processor/golden/posts/score-posts.spec.ts`, `run-posts.spec.ts`

**Interfaces:**

- Consumes: `RoleKindRetry` (Task 3), `PostEvalRun.retries` (Task 4).
- Produces:
  ```ts
  export function summarizePosts(scores: PostScore[], retries?: RoleKindRetry[]): PostEvalReport; // default []
  // PostEvalReport.roleFacts.roleKindCheck: EvalReport['roleKindCheck'] & { retried: RoleKindRetry[] }
  //   checked: unchanged count; failed: first-read failures with no passing retry (caseId match);
  //   pass: failed.length === 0; retried: every retry passed in, passed or not
  // roleFacts.pass and report.pass use this roleKindCheck, not summarize()'s
  ```

Borderline posts' checked roles (#42) are decided the same way, since they already gate `roleFacts.pass`. `postRunPasses` needs no change: a not-run retry fails its role, so it fails `report.pass`.

- [ ] **Step 1: Write the failing tests** in `score-posts.spec.ts`, in the existing role-kind style (line ~525):
  - "passes a checked role whose first read missed when its retry passed": `summarizePosts([score], [{ caseId: '0:backend-engineer', pass: true, … }])` gives `roleKindCheck` `{ checked: 1, failed: [], pass: true }`, `retried` with 1 entry, and `roleFacts.pass` true.
  - "still fails it when its retry failed or did not run": `pass: false` (and `notRun: true`) both give `failed` with 1 entry, `roleFacts.pass` false and `report.pass` false.
  - "ignores a retry for a role that is not in the scores": an unrelated caseId leaves `failed` as is.
  - "decides a borderline post's checked role with its retry".

  In `run-posts.spec.ts`: "fails the run when a retry was stopped" gives `postRunPasses(summarizePosts(r.scores, r.retries), r)` false for the usage-limit run of Task 4.

- [ ] **Step 2: Run them to make sure they fail.** Run: `npx nx test xjobs -- src/modules/processor/golden/posts`.
- [ ] **Step 3: Implement** in `summarizePosts`.
- [ ] **Step 4: Run them to make sure they pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit** with message `feat(processor): post report passes a missed role kind only on two right retries`.

### Task 6: The eval script prints and writes the reads; docs; PR

**Files:**

- Modify: `apps/xjobs/src/scripts/processor-eval.ts`: `runPosts` (lines 307–370), `printPosts` (lines 210–287) and the header comment (lines 1–20).
- Modify: `CLAUDE.md`: the `processor:eval` command line.
- Modify: `docs/superpowers/specs/2026-12-21-post-eval-flakiness-design.md`: status line.

What changes:

- `runPosts` passes `retryRoleKind: !selected` and an `onRetryRead` that prints `  #${index} retry ${read - 1}: ${caseId} ${got ?? 'not read'} ${pass ? '✓' : '✗'} ${confidence ?? ''}`. It calls `summarizePosts(run.scores, run.retries)`.
- `printPosts`: after `printRoleKindCheck(rf.roleKindCheck, '  roleFacts.')`, it prints one line per retried role:
  `   ${caseId} want ${want}: ${reads.map(r => r.failed ? 'failed ✗' :`${r.got ?? 'not read'} ${r.pass ? '✓' : '✗'} ${r.confidence ?? ''}`.trim()).join(', ')} → ${pass ? 'pass' : notRun ? 'fail (retry not run)' : 'fail'}`
  For example: `#38:tech-lead-fullstack want fullstack_engineer: tech_lead ✗ sure, fullstack_engineer ✓ sure, fullstack_engineer ✓ sure → pass`.
  The header becomes `roleKindCheck: PASS (17 cases, 1 retried)`. Keep `printRoleKindCheck`'s listing output unchanged by adding the retried count only in the post path.
- After the `per post:` line: `retries: ${reads} reads, ${generatorCalls} generator calls, ${costUsd.toFixed(4)} USD`.
- The limit message adds `; ${n} role-kind retries not run` when any retry has `notRun`.
- Written JSON (full run): the report already carries `roleFacts.roleKindCheck.retried`, each with its reads and confidences. Add top-level `retryCost`. The subset file is unchanged: no bars, no retries.
- The key line is unchanged: `emailGateEvalLine({ pass, subset })`.
- `CLAUDE.md`: replace `(--posts: the LinkedIn post set and its sending bars, about $3; …)` with `(--posts: the LinkedIn post set and its sending bars, about $5; a checked role kind that misses is re-read twice in the same run and passes only if both retries are right, a few cents more; --case runs only those posts, with no bars, no retries and no key)`.

- [ ] **Step 1:** Implement the above. There is no unit test for the script's console output (it has none today). The behaviour behind it is tested in Tasks 4–5.
- [ ] **Step 2:** Run `npx nx run xjobs:typecheck` and `npx nx test xjobs -- src/modules/processor src/scripts`. Expected: PASS.
- [ ] **Step 3:** Run `npx nx affected -t lint test build typecheck --base=origin/main`. Expected: all green.
- [ ] **Step 4:** Commit with message `feat(processor): print and write role-kind retry reads in the post eval`. Then `git push -u origin feat/post-eval-role-kind-retries` and `gh pr create --base main`. The body covers the rule, the scheduling, the report lines, "no paid run; key unchanged", and the rollout below.

---

## Rollout

No paid run is part of either PR. After PR 2 merges:

1. **First paid post eval: #275's, on its final hashes** (4eeb20e7… listings, 143b11e1… posts), per the owner's decision 4. It needs the owner's OK before it runs.
   - #275's branch must first take `main` (its own session does that; this plan does not touch it).
   - Cost: 182 posts × about $0.026 ≈ $4.75, plus retries. Retries usually cost $0.03–0.15. Worst case is every checked post re-read twice: 11 posts × 2 × $0.026 ≈ $0.57, so ≤ about $5.30 in total.
   - Odds a sound prompt fails the role-kind check: about 3% (17 checked roles, 3% per read).
2. **Read the run's report for the retried roles.** Each line shows the 3 reads with their confidence. A role that needed retries often is a candidate for the owner to look at. The owner decides what to do; no label or marker changes without them.
3. **Close-out.** Mark the spec `Status: built (#<PR 1>, #<PR 2>)` in a docs PR once both merge.
