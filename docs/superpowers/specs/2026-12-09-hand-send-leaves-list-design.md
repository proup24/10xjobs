# A hand-sent role leaves the list at once

Small change. Owner request, 2026-12-09.

## Why

On the Social posts Matches tab, a role emailed with **Email by hand** stays open, and its row stays at the top of the list until a reload. The engine records the `applied` decision only when Gmail accepts the email, about 30 seconds after Send. The owner then has to open the next post by hand and reload to clear the row. Once the email is queued, the role is done from the owner's side. It should leave the list the way a decision does.

## Goals

- After a successful Send, the role leaves Matches and Review at once, the counts go down, and the next post opens (on a phone, where an open post hides the list, it closes instead), exactly like a decision button.
- A reload or a list refetch while the email is queued or sending does not bring the row back.
- The `applied` decision is still written only when Gmail accepts the email (`email_record_sent`, unchanged).
- The toast's Undo cancels the email and puts the row back where it was.
- A cancelled, skipped or failed hand email brings the role back to Matches on the next list read, with its hand email status shown as today.

## Non-goals

- Automatic emails (`source = 'auto'`): untouched.
- Roles that qualify but can never be sent (the "limbo" cases): a separate brainstorm.
- Recording `applied` at Send time: rejected by the owner (see Approaches).

## Approaches

1. **Record applied at Send** and remove it on Undo or failure. Rejected by the owner: it could show "applied" for an email that never went out.
2. **Browser only.** Take the row out of the cached lists after Send. Rejected: the decision path refetches the lists right after every change, so a refetch within the 30 seconds brings the row back.
3. **Browser plus list query (picked).** The same browser behaviour as 2, and the Matches and Review list reads and their counts skip a post role that has a live hand email. The database stays the source of truth, and a failed or cancelled email brings the role back by itself.

## Design

- **Database.** `match_list_page` and `match_list_counts` (last defined in `20261204T1716_paged_lists`) leave out a job that has an `email_sends` row of the same user with `source = 'hand'`, `status IN ('pending','sending')` and `"jobId"` = the job. This applies to the posts scope (only post roles have email rows). A `sent` row needs no filter: the `applied` decision written in the same transaction already takes the job out. Add a new migration through the contract: advance the ref hash and regenerate `database.types.ts` if the signatures change (they don't).
- **Web.** In `HandSendControls` (`apps/web/src/components/posts/hand-send-dialog.tsx`), on `sent.ok`, take the job out the way `useListDecisions.leave(jobId, true)` does (`dropJob` over Matches and Review of the posts scope, counts included, running fetches cancelled). Then open the next job (`nextJob` over the visible job ids, in the list it was picked from) and invalidate the lists as `invalidateAfterDecision(..., { left: true })` does. The toast keeps its text and 30-second Undo. On `cancelled`, Undo puts the row back (the `dropJob` undo) and invalidates the lists, the job and the sending facts. On a refused or failed Send, nothing leaves the list (as today, the dialog stays open with the message). The control needs the list wiring that `OpenPost` already passes to `onDecideJob`. Pass a small `onSent` callback down from `posts-view.tsx` rather than reimplementing the cache edits in the dialog.
- **Copy.** The dialog's "The open post stays open" no longer holds. Update the component comment and the email README line about the hand send if it says so.

## Tests

- Database spec: a post role with a `pending` or `sending` hand email is absent from `match_list_page` and from `match_list_counts`. With a `cancelled`, `skipped` or `failed` hand email it is present. An `auto` pending row does not hide it.
- Web spec: a successful Send drops the row, lowers the counts and opens the next post. Undo with `cancelled` puts the row back. A refused Send leaves the list as it was.

## Left to the builder

- Whether the shared "leave + next + invalidate" steps become a helper in `use-list-decisions.ts` or stay as a callback from `posts-view.tsx`.
- The exact SQL shape (`NOT EXISTS` against `email_sends` using the `(userId, jobId)` index).
