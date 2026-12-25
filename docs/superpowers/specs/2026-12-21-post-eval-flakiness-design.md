# Post eval flakiness: why the gate fails on borderline cases, and what to change

Status: decided by the owner 2026-12-24 (see Decisions). Nothing built, no paid run, no label changed. Plan: `docs/superpowers/plans/2026-12-24-post-eval-flakiness.md`.

## Why

The post eval (`processor:eval -- --posts`) prints `EMAIL_SENDING_KEY` only when every gate passes. On one prompt, runs fail on a different case each time. PR #269 needed 6 runs, and PR #275 failed 5 of 5. That is about $30 per prompt change, and still no decision. The gate should fail when the prompt is worse, not when one run of a sound prompt draws badly.

## What the runs show (question 1)

Sources: the #275 ledger, the #269 and #275 PR bodies, and the 11 post reports still on disk in other worktrees (2026-11-24 to 2026-12-20). Only the last report of each worktree survives, so earlier runs come from the ledger only.

### Gated misses in #275

| Run | Prompt                | Case | Miss                          | Read                   |
| --- | --------------------- | ---- | ----------------------------- | ---------------------- |
| 1   | must-haves (reverted) | #183 | ai → ml                       | sure                   |
| 2   | first wording         | #187 | ml → ai                       | unsure                 |
| 3   | first wording         | #64  | ai → ml                       | sure                   |
| 3   | first wording         | #102 | 1 role labelled, 2 extracted  | (no email anywhere)    |
| 4   | cb13ffc9              | #64  | ai → ml                       | unsure                 |
| 5   | cb13ffc9              | #38  | fullstack → tech_lead         | sure                   |
| 5   | cb13ffc9              | #128 | 1 role labelled, 17 extracted | same address on all 17 |

### What it means

- **Most misses were sure, not unsure.** 3 of the 5 role-kind misses were `sure`. Twice the same case flipped on the same prompt: #64 passed in run 2 and failed sure in run 3, and #38 passed in run 4 and failed sure in run 5. So filtering on `unsure` would not remove the noise.
- **The role-kind misses are model variance on hard cases.** The 23 checked roles were picked because they are hard. Ungated role-kind accuracy ran 93–97% across runs. At even 3% per checked role, 23 roles all pass about half the time (0.97²³ ≈ 0.50).
- **One miss has a rule we could tighten.** #38 "Tech Lead Fullstack | 8+ ans": the prompt's example is "Full Stack Tech Lead" → `fullstack_engineer`. The same prompt also says a lead title with no kind word is `tech_lead`. With the kind word after "Tech Lead", the model sometimes takes the second branch. An "in either order" wording could help. It is a prompt change, so it needs a paid eval of its own, and it is not part of this spec's recommendation.
- **#64 and #187 are ambiguous by the owner's own call.** The owner accepts either kind, and both are already off the check.
- **#183 failed on a wording that was reverted.** It is not a flip on the current prompt.
- **The email misses are scoring, not wrong addresses.** In the 11 surviving reports, contactEmailExact failed 4 times. Three of those came from role-count differences:
  - #77: 15 roles labelled, 7 extracted.
  - #80 and #155: roles labelled, 0 extracted.
  - #128 (run 5) and #102 (#275 run 3): the two misses above.

  Only #151 (2026-12-09) sent a role to the wrong address. #102 has no email at all, and #128 sends to the right address. Both fail only because `scorePost` sets `emailExact = false` on any role-count difference (`score-posts.ts`, `if (roleCountMiss) emailExact = false`). #128 even breaks a rule the prompt already states: "one programme … across many domains is one opening". The model ignores that rule some of the time.

## Should borderline posts count in contactEmailExact? (question 2)

**Yes, keep them in. Fix the role-count scoring instead.** A borderline post that reads as sure hiring still sends, so a wrong address on one is a real wrong send. What failed #128 was the role count, not borderlineness. With the scoring change below, #128 and #102 pass, and a real address error still fails.

### Why a split role at the same address is safe

The send rules already stop extra emails to one address:

- one live send per role (`email_sends_live_job`);
- `address_today`: no second email to an address on the same day;
- `address_week`: no more than 5 emails to an address in a week;
- `covered`: no second email about an ad already emailed.

So 17 roles at `info@loopx…` produce one email, not 17.

### Proposed scoring

A post fails contactEmailExact only when:

- a labelled role pairs with an extracted role whose address differs (#151's case);
- a labelled role with an address has no extracted role carrying it, which is a lost application (#77, #80, #155 still fail); or
- an extracted role carries an address that no labelled role on the post has, which is a new recipient.

An extra or split role whose address is null, or one the labels already use, is not a miss. The role count stays in the report as a warning line, like `roleKey`.

## Should one miss on a checked role fail the gate? (questions 3 and 4)

Price used below: $0.026 per post (run 5), so a full run of 190 posts is about $5. The 23 checked roles sit in 17 posts, which cost $0.63 to read once.

| Option                                   | What it does                                                                                  | Extra cost per decision                                  | Catches a real regression?                                                             | Weakness                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A. Status quo                            | One read, every checked role must match                                                       | $0 (but ~half of sound prompts fail; #275 has spent $30) | Yes                                                                                    | Fails sound prompts; owners take cases off the check to get a pass (#64, #187), which erodes the check |
| B. Rerun the failed cases                | After a full run, `--case` only the failed posts twice; pass if both rerun reads match        | ~$0.05–0.30                                              | Mostly: a case wrong 50% of the time slips through 1 in 4                              | Two runs to read, and a manual step that is easy to repeat until it passes                             |
| C. Tolerance                             | Allow 1 miss in 23, like hiringKept's 95%                                                     | $0                                                       | No: one case that went fully wrong passes silently                                     | Blind to which case broke                                                                              |
| D. Majority inside one run (recommended) | The run reads the 17 checked posts 3 times; each checked role passes on 2 of 3 matching reads | ~$1.30 (≈ $6.30 per run)                                 | Yes: a case wrong 2 of 3 times fails, and a case wrong 1 time in 3 shows in the report | Slightly more per run; repeats only the checked posts                                                  |
| E. Majority of whole runs                | 3 full runs, gate on 2 of 3                                                                   | ~$10                                                     | Yes                                                                                    | Costs the most, and the owner wants to stop spending on evals                                          |

**Recommendation: D, plus the email scoring change.** Together they make one paid run the deciding run:

- **Role-kind noise:** with a 3% chance per read, a checked role fails 2 of 3 reads about 0.3% of the time. Over 23 roles the check then fails about 6% of sound prompts, down from about 50%.
- **Email noise:** contactEmailExact stops failing on split roles and on posts with no email. It still fails on wrong or lost addresses.
- **Visibility:** the report prints each checked role's 3 reads with their confidence, such as `#38 tech-lead-fullstack: fullstack ✓ sure, tech_lead ✗ sure, fullstack ✓ sure`. The owner can see which cases are shaky without paying for another run.
- **Same gate otherwise:** the bars, borderline handling and labels stay as they are. The key is still printed only when the whole run passes, and only for a full run (`--case` subsets still print no key).

### Calls I made in the design (owner can change)

- **Repeated posts:** only posts that hold a `roleKindCheck` role are repeated. locationCheck held PASS in every surviving report, so its posts are read once.
- **Sure reads:** a `sure` wrong read does not fail the case on its own. 3 of 5 misses were sure, so a sure-means-fail rule would bring the noise back.
- **Other facts on repeated posts:** only the first read of a repeated post counts toward the other bars (hiringKept, contactEmailExact, wrongSends, role facts). The other bars keep their current meaning, and the extra reads only decide the role-kind check.

## Not in scope

- **Labels:** no label changes. The owner's word is needed for any.
- **#38:** no prompt change for it (see above). It is a separate decision with its own eval.
- **PR #275 and its branch:** untouched.
- **The listing eval:** it informs only and is unchanged.
- **Paid runs:** none until the owner approves one with the cost above.

## For the owner to decide

1. **contactEmailExact scoring:** adopt the change (split and extra roles at a labelled address are not a miss, and the role count becomes a warning)?
2. **Role-kind check:** adopt D (2 of 3 reads inside one run, about $1.30 more per run), or B or C instead?
3. **#38:** leave it to D's majority, or also brief a separate "Tech Lead Fullstack, in either order" prompt fix?
4. **Order with #275:** land this before #275's next post eval, so that one run on the final hashes can decide? Or run #275 once under today's gate first, at about $5 and with roughly even odds?

## Decisions (owner, 2026-12-24)

Asked one at a time, each with the recommendation above and its cost. The owner's words are quoted.

1. **contactEmailExact scoring: adopted.** Owner: "Adopt". A post fails only on a wrong address, a lost application or a new recipient. The role count becomes a warning line.
2. **Role-kind check: the owner's own option, not D, B or C.** Owner: "Can we make it where only the failed ones, get retried, like 3 times, if its persistent, then fail". Offered two readings of "persistent", the owner chose "2 retries, both right":
   - A checked role that misses on its first read gets its post read again, automatically, inside the same run (no manual step).
   - It passes only if both retries read the role kind right (so it was right on 2 of its 3 reads). Otherwise it fails.
   - A role right on its first read is never retried. Only the first read counts toward every other bar.
   - Cost: only the posts that miss are re-read, about $0.03–0.15 per run (at most 2 × the checked posts, about $0.60). On main there are 17 checked roles in 11 posts, not the 23 in 17 counted above. At 3% per read, a sound prompt fails about 3% of runs (about 4% at 23 roles).
   - Trade-off accepted: unlike D, a shaky role that comes back right on its first read shows nothing.
3. **#38: left to the retries.** Owner: "Leave it to the retries". No prompt change and no separate spec.
4. **Order with #275: land this first.** Owner: "Land this first". #275 runs its one post eval, on its final hashes, after this work merges, with the owner's OK for the spend.
