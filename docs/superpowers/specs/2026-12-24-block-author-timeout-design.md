# Blocking an author times out

Date: 2026-12-24. Status: **approved by the owner on 2026-12-24.** Plan: [block author timeout](../plans/2026-12-24-block-author-timeout.md). Short design (small change, one PR). It fixes the triggers of [block author labels](2026-12-04-block-author-labels-design.md) (#220).

Marks: **(owner)** is a decision the owner made; **(my call)** is one the owner can still change.

## Why

Blocking a LinkedIn post author fails on `10xjobs-dev`. On 2026-12-24 the owner tried twice; both returned 500 with Postgres error 57014 (statement timeout, 8 s for signed-in users) inside `label_blocked_author_jobs()`. The trigger runs in the insert's transaction, so nothing is saved: no block, no "Not for me" labels, no `eligibility_changed` lines in `match_requests`.

The trigger starts from every post role match the user has (18,310 and 27,465 for the two users on dev) and walks each role's link group before it knows whether the role has anything to do with the author. An author has 1 active role in the median case and 145 at most.

`unlabel_blocked_author_jobs()` (unblock) has the same shape over `source = 'block'` decisions. There are none on dev, so it is fast today and would slow down as blocks add up.

## Goals

1. Blocking or unblocking the author with the most roles, by the user with the most matches, takes under 1 s on dev **(my call)**.
2. The cost follows the author's roles, not the user's matches or the size of the table.
3. The labels stay as #220 defined them:
   - only undecided roles are labelled; the user's own decisions are never touched;
   - a role is labelled only when every job in its link group is a role of an author the user blocked;
   - an unblock removes only `source = 'block'` decisions whose group is no longer entirely blocked;
   - an author is any source author or original author of the post, lowercased, as in the engine's `postAuthors`.
4. **A block saves with its labels or not at all (owner).** If labelling fails, the block is undone and the user sees an error. The triggers do not catch errors.

## Non-goals

- Which roles the matcher rejects, and how fast it re-matches after a block. The order of that work belongs to slice 28 PR 2.
- The `match_list_counts` timeouts seen in the same log ([data optimization slice 03](../../roadmap/data-optimization/03-web-read-path.md)).
- Labelling the four blocks that already exist.

## Anti-goals

- A block that says "Blocked" while the author's roles stay under Matches.
- A listing or another author's role hidden because it is linked to a blocked author's role.

## Approaches

Both start from the author. That order alone is not enough: without an index, finding one author's posts reads every row of `normalized_jobs` (4.1 s and 5.6 s in two runs on dev).

| Approach                                                                  | Trade-off                                                                                                                                                            |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Index `post_author_keys("postSources")`, posts only (owner's pick)** | One index and two trigger functions; no engine change and no backfill, and it can't drift from the post. A change to `post_author_keys` must also rebuild the index. |
| B. A stored `authorKeys` column with an index                             | Easier to query, but needs a column, a backfill and code to keep it in step; if it drifts, a block silently misses roles.                                            |
| C. Label in the background                                                | Dropped: the block would save before its labels, against goal 4, and it still needs A or B.                                                                          |

Raising the timeout was never an option: the time keeps growing and the user waits for it.

## Design

**The index.** A partial GIN index on `normalized_jobs`, on `public.post_author_keys("postSources")` where `kind = 'post'`. The function is already `IMMUTABLE`. Writers need `EXECUTE` on it; `postgres` and `service_role` have it on dev. A comment beside the function says that changing it means rebuilding the index.

The lookup must be written as `post_author_keys("postSources") @> ARRAY[key]` with `kind = 'post'`. The current `key = ANY (…)` form can't use a GIN index.

**Block.** Find the author's posts through the index, take their roles, and collect the jobs in those roles' link groups. Of these, label the user's matched, undecided roles whose own group is entirely blocked (`link_group_all_blocked`, unchanged). One decision per job, with every profile in `matchSnapshot`, as today.

Starting from the author finds the same roles to label as today. Only groups made entirely of roles are ever labelled, and roles link to each other by shared `linkKeys`, which works the same in both directions, including the four-step limit. A role without `linkKeys` is a group of one; on dev only 178 of 9,266 active roles have any.

**Unblock.** Check the user's `source = 'block'` decisions on:

- the author's own roles, whatever their status, found through the index; and
- roles that have `linkKeys`, tested with `link_group_has_author` as today.

Delete those whose group is no longer entirely blocked. The second part is needed because a listing can join a group after the label was written, and links through a listing may not work in both directions. It stays cheap because few roles have `linkKeys`.

**Dialog text (my call).** "Their posts are marked Not for me and move to Disqualified within a few minutes" is wrong: the label is immediate, but re-matching everything after a block takes about 45 minutes. New text: "Their posts are marked Not for me now and are never emailed. They move to Disqualified later, which can take an hour." The slow part does not risk an email: the email queue checks blocked authors itself.

**Error message.** Unchanged. "Couldn't save. Try again." is true, because nothing was saved, and trying again is safe.

## Tests

`apps/db-tests/src/block-author-labels.db.spec.ts` passes unchanged. New database tests:

- Volume: thousands of role matches and a few roles of the author. It checks the work done (the plan uses the index, or how many groups are walked), not the time, so CI does not flake.
- The same for unblock, with many `source = 'block'` decisions.
- An author who appears only as the original author of a share.
- A listing that joins the group after the label: unblocking one author removes the label from the other author's linked role.
- A labelling failure leaves no `blocked_authors` row.

## Rollout

Before merging, time the index build on a copy with dev's row counts. A plain `CREATE INDEX` blocks writes to `normalized_jobs` while it reads the table, expected to be a few seconds. If it takes more than 30 s **(my call)**, stop and revisit how it is built.

After the deploy:

1. The owner blocks an author who has roles under Matches, then unblocks them.
2. On dev, the block appears in `blocked_authors` and its roles get `source = 'block'` decisions; both are gone after the unblock.
3. Each published profile of the user has a `profile` line in `match_requests` with reason `eligibility_changed`, and its `seq` goes up on the unblock. This also closes the last owner check of slice 28 PR 1. Do it before slice 28 PR 2 is live, because the worker then deletes these lines.
4. The Postgres log has no 57014 for `blocked_authors`, and each request took under 1 s.

## Left to the builder

- Whether the contract can express an index on a function, or the migration needs raw SQL; advancing the migration ref and regenerating `database.types.ts` as usual.
- How the two trigger functions are written, and whether new helper functions are worth it.
