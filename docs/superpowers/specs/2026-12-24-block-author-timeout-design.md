# Blocking an author times out

Date: 2026-12-24. Status: **draft for a brainstorm with the owner; nothing is decided or built.** It fixes the triggers of [block author labels](2026-12-04-block-author-labels-design.md) (#220).

## The problem

Blocking a LinkedIn post author fails on `10xjobs-dev`. The owner tried twice on 2026-12-24 (13:59 and 14:01 UTC). Each time `POST /rest/v1/blocked_authors` returned 500, and the web action returned `{"status":"failed"}`.

The Postgres log shows why: error 57014, "canceling statement due to statement timeout", inside `label_blocked_author_jobs()`. Signed-in users have an 8 s limit. The trigger runs in the same transaction as the insert, so everything rolls back:

- the author is not blocked, so their roles still match, and can be emailed when sending is on;
- no role is marked "Not for me";
- no re-match is requested (`eligibility_changed` in `match_requests`).

## Cause

For every `job_matches` row of a post role that the user has, the trigger calls `link_group_has_author`. That function walks the role's whole group of linked jobs (`job_link_group`, a recursive query), then reads the author keys of each post in it. Only after that does it know whether the role has anything to do with the blocked author.

Measured on dev, 2026-12-24:

| What                       | Count                                                                 |
| -------------------------- | --------------------------------------------------------------------- |
| Post role matches per user | 18,310 (2 profiles) and 27,465 (3 profiles), for the same 9,155 roles |
| Active roles of one author | median 1, 99th percentile 17, highest 145                             |

So a block walks thousands of groups to find a handful, and repeats each walk once per profile. The cost grows with all the roles ever matched, not with the author.

`unlabel_blocked_author_jobs()` (unblock) has the same shape over `job_decisions` with `source = 'block'`. There are none on dev, so it is fast today and would slow down as blocks add up.

Not known: whether this trigger ever worked on dev. The four stored blocks were all saved on 2026-12-04, before its migration was written (22:16 UTC), and no decision has `source = 'block'`.

#279 (match requests) is not the cause. Its lines are written in the same transaction and roll back with it.

## What must be true after the fix

1. Blocking or unblocking the author with the most roles, by the user with the most matches, finishes well inside 8 s with a cold cache. Proposed target: under 1 s on dev **(to confirm)**.
2. The cost follows the author's roles, not the user's matches or the size of the table.
3. The labels stay as #220 defined them:
   - only undecided roles are labelled; the user's own decisions are never touched;
   - a role is labelled only when every job in its link group is a role of an author the user blocked;
   - an unblock removes only `source = 'block'` decisions whose group is no longer entirely blocked;
   - an author means any source author or original author of the post, lowercased, as in the engine's `postAuthors`.
4. The block itself never fails because labelling is slow or broken **(to confirm; see question 1)**.

All tests in `apps/db-tests/src/block-author-labels.db.spec.ts` pass unchanged.

## Approaches

Start from the author, in every approach: find the author's active roles, walk only their link groups, keep the groups that are entirely blocked, then label the user's undecided matches in them, each job once.

That order alone is not enough. Finding one author's roles took **5.6 s** on dev with no index (one cold run), because every post's `postSources` JSON is read. The approaches differ in how they find the author's posts.

| Approach                                                                        | For                                                                                                                                      | Against                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. GIN index on `post_author_keys("postSources")`, posts only (recommended)** | Smallest change: one index and two trigger functions. The function is already `IMMUTABLE`, and stays the single definition of an author. | One more index to maintain when a post row is written. The role that writes `normalized_jobs` needs `EXECUTE` on the function, which is revoked from `PUBLIC`. |
| **B. Stored `authorKeys text[]` column with a GIN index**                       | Plain to read and query; other author lookups can use it.                                                                                | A new column to fill and keep right: contract, migration, backfill and ingest or a trigger.                                                                    |
| **C. Label in the background**                                                  | The block saves at once, whatever labelling costs.                                                                                       | Labels arrive late, which is the bug #220 fixed. Needs a job and a retry. Still needs A or B to be cheap.                                                      |

Raising the timeout is not an option: the time keeps growing and the user waits for it.

## Questions for the brainstorm

1. **Should a labelling failure undo the block?** Today it does. Catching the error keeps the block, and the engine still rejects the roles, but the missing labels need to be noticed. A caught timeout also leaves little or no time for the rest of the request.
2. **Is a link group the same from both ends?** `job_link_group` stops after four steps and follows merged listings. If role A reaches role B but B does not reach A, starting from the author would miss a role that the current code labels. Prove it, or compare both ways on dev data, before relying on it.
3. **How long may the author's roles stay under Matches?** The label hides them at once, but the re-match is slow: a block makes all of the user's decisions stale (8,789 current jobs per profile on dev), and the sweep does 200 jobs a run, about one run a minute, so roughly 45 minutes. The dialog says "within a few minutes". Change the text, or re-match the author's roles first? Slice 28 PR 2 changes this path, so agree on the order of the two.
4. **What should the user see when a block fails?** Check that the current error message says the author is not blocked, and that trying again is safe.
5. **How is the index built on the hosted database?** A plain `CREATE INDEX` inside the migration blocks writes to `normalized_jobs` while it reads every post. Measure it on a copy, and deploy away from collection runs.

## Tests to add

- A volume test: thousands of role matches and a few roles of the author. Check the work done (the plan, or how many groups are walked) rather than the time, so CI does not flake.
- The same for unblock, with many `source = 'block'` decisions.
- An author who appears only as the original author of a share.
- A user with several profiles gets one decision per job, with every profile in `matchSnapshot`.
- If question 1 changes the behaviour: a labelling failure keeps the block.

## Rollout check

1. In the app, block an author who has roles under Matches, then unblock them.
2. On dev: the row appears in `blocked_authors`, the roles get `source = 'block'` decisions, and both are gone after the unblock.
3. Each published profile of the user has a `profile` line in `match_requests` with reason `eligibility_changed`, and its `seq` goes up on the unblock. This also closes the last owner check of slice 28 PR 1.
4. The Postgres log has no 57014 for `blocked_authors`.

## Out of scope

- Which roles the matcher rejects for a blocked author.
- The timeouts of `match_list_counts`, seen in the same log at 12:27 and 13:51 UTC. They belong to [data optimization slice 03](../../roadmap/data-optimization/03-web-read-path.md).
