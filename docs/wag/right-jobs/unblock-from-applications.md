---
id: unblock-from-applications
title: Unblock an author from Applications
size: small
depends_on: []
priority: 6
---

**Problem.** Blocking an author moves their roles to Applications, under Not for me. Nothing there
offers Unblock or says where it is. "Move back to Matches" brings back one role and leaves the
author blocked. The owner hit this on 2026-12-25 while testing the block on dev.

**Why now.** Small, and the button already exists: Social posts shows it on a role rejected for a
blocked author.

**Requirements.**

- In Applications, a role dismissed because its author is blocked has an Unblock button that names
  the author.
- After an unblock, the roles that lose their label leave Not for me without a page reload, and
  show in Matches again if they still match.
- A role linked to posts by several blocked authors offers each of them, because it stays
  dismissed until all are unblocked.
- A role the user dismissed themselves has no Unblock button.
- It works at 360px and follows `apps/web/DESIGN.md`.

**Non-goals.** Changing what a block or an unblock does in the database. Blocked email addresses.

**Open questions.**

- Social posts reads the author from the match's checks. Does the open job in Applications have
  the author's key, or must it be read?
- Should "Move back to Matches" stay on these roles, beside Unblock?
