# Blocking an author labels their jobs "Not for me"

Short design (small change). Agreed with the owner 2026-12-04.

## Why

When the owner blocks a LinkedIn post author, their roles stay under Matches until a refresh
lands after the engine re-decides (a few minutes), and nothing labels them: the owner labels
each one "Not for me" by hand. Blocking should do that itself, at once.

On dev (2026-12-04), the six matches from the two authors blocked that day were all rejected
by the engine and none had a decision: the engine half works, the label half does not exist.

## What

- **Block:** adding a `blocked_authors` row dismisses ("Not for me") every match of that user
  whose job is from that author and has no `job_decisions` row yet, in the same transaction.
  A dismissal already hides the job from Matches and Review, so the role leaves Matches on the
  refresh that follows the Block confirm. "From that author" means the same as the matcher's
  `blockedAuthor` rule: any author in the job's `postSources` (each source's author and each
  share's original author, keys lowercased) equals the blocked key.
- **Any tab:** every undecided match from the author is labelled, whatever its outcome
  (qualified, review or rejected). A job already marked applied, expired or dismissed keeps
  its decision.
- **Reason:** a new reason, `blocked_author`, shown as "You blocked this author". It is not in
  the "Not for me" picker: users cannot choose it.
- **Marked as automatic:** the decision's `source` is a new value, `block`. Reports that count
  dismiss reasons to find wrong rejections (`db:analyze` and the like) count `source = 'block'`
  apart from the user's own dismissals, or leave them out.
- **Unblock:** deleting the `blocked_authors` row deletes that user's `source = 'block'`
  decisions on jobs that no longer have any blocked author (a role reposted by two blocked
  authors stays labelled until both are unblocked). Decisions the user made are never touched.
- **Unchanged:** the engine still rejects these roles (Disqualified, never emailed), and the
  existing trigger that bumps `users.eligibilityVersion` stays.

## Approaches

1. **Trigger on `blocked_authors` (chosen).** Insert and delete triggers write and remove the
   decisions. Covers both ways of blocking (the Block button on a post, and a pasted link on
   Preferences → Blocked authors) and can never fall out of step with the block. Cost: the
   "jobs from this author" test lives in SQL beside the engine's `postAuthors`; they must
   agree.
2. **A `block_author` / `unblock_author` RPC the web app calls.** Same result, but every way of
   blocking must call it, and a future path that skips it skips the labels.
3. **The engine labels when it rejects for a blocked author.** Dropped: it lands minutes later,
   which is the bug.

## Constraints

- The Prisma contract is the only schema source: the triggers, the new `reason` and `source`
  values in the `job_decisions_reason` and `job_decisions_source` checks, and the migration go
  through it (advance the migration ref hash and regenerate `database.types.ts`).
- RLS stays as is: the triggers run on the user's own rows.

## Left to the builder

- Whether the triggers run as invoker (the user's insert/delete policies already allow the
  rows: a match exists) or security definer with an explicit `userId` filter.
- How the web shows a `blocked_author` decision wherever dismiss reasons are displayed
  (`DISMISS_REASON_LABELS` and the decision views), keeping it out of the picker.
- What happens when the user edits an automatic label (a new reason or note): my call is that
  it becomes theirs (`source` moves to `app`), so an unblock leaves it.
- Whether to label existing blocks once on deploy: my call is no, since the owner's blocked
  roles are already rejected and this is about new blocks.
- Tests: a database spec in `apps/db-tests` for block, unblock, an already-decided job, a role
  with two blocked authors, and another user's matches untouched.
