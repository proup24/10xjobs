---
id: eval-hiring-retries
title: Post eval re-reads unsure hiring posts
size: normal
depends_on: []
priority: 2
---

**Problem.** The post eval prints the key that keeps automatic emails on after a prompt change, and
it fails on chance. On 2026-12-25 one of two full runs on #275 missed the bar for hiring posts
because four real ones were read as hiring, but unsure.

**Why now.** #275 (ML or AI engineer) cannot merge without a passing eval. The
[spec](../../superpowers/specs/2026-12-25-post-eval-flakiness-part-2-design.md) and
[plan](../../superpowers/plans/2026-12-25-post-eval-flakiness-part-2.md) are merged (#288). It follows #284 and
#286, which steadied the email and role-kind checks.

**Requirements.**

- In a full run, a hiring post that comes out unsure is read twice more. It counts as kept only
  if both retries are sure.
- Only the hiring-kept bar changes. Every other bar still uses the first read.
- The report prints each retried post's reads.
- The 12-21 and 12-25 specs are marked built.

**Non-goals.** Bars, thresholds and prompts. The plan's Task 4, which takes post #38 off the
role-kind check, is a commit on #275 after this lands. #275 then needs one paid eval, about $5,
with the owner's OK.

**Open questions.**

- None. The plan names the branch `feat/post-eval-hiring-retries`; the claim's branch replaces it.
