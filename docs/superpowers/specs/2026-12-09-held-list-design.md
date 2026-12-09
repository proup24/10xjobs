# Held: a fifth list on the Social posts page

Project. Owner brainstorm, 2026-12-09. Builds on held copies (#229, #230) and hand-send-leaves-list (#228), all on `main` at 30056c73.

## Why

On the Social posts page, Matches holds roles that need nothing from the owner: copies or siblings of an ad already emailed (`covered`), roles waiting on a limit, roles about to be emailed. The owner's rule: **Matches holds only roles that need my action.** Roles that are covered or waiting must leave Matches by themselves, without a click. But they must not disappear: the owner wants to see each one with the reason its email isn't going out.

A related gap came up during the brainstorm. A role whose post the system read as hiring but **unsure**, moved from Review to Matches by the owner, can be neither emailed automatically nor emailed by hand, and its row says nothing about why (example on dev: job `01a25b5c-2bd8-751c-a7e4-08b570470325`). The owner's approval should unlock a hand email.

## Goals

- A fifth posts list, **Held**, between Matches and Review. It holds every emailable post role whose email hasn't gone out, each with its reason line.
- **Matches** keeps only roles the owner acts on: roles with no contact email (apply yourself), and rescues, as today.
- **Review** is unchanged: every role with an open question about the job, whether or not it has an address.
- ~~The Held entry's count says how many of its roles need the owner, e.g. "Held · 108 · 3 need you".~~ Dropped after the timing test (see "Decision after the timing test"): Held shows its count only.
- An approved unsure-hiring role is in Held (group 4) and can be emailed by hand. It's still never emailed automatically.
- The Review button names where the role goes.

## Non-goals

- Job board and Indeed lists: unchanged (they send no email).
- Any change to when an email goes out automatically, its limits, or its checks.
- Storing a role's email reason (see Approaches).

## Anti-goals

- A role that needs the owner hidden in a list that reads "nothing to do here". That is why Review stays whole and Held counts "need you".
- An unsure post emailed without the owner's say-so.
- A posts page that loads noticeably slower.

## The lists, by who takes the next step

The line between the lists is one question at a time _(owner)_:

1. **Is there a question about the job only I can answer?** Then it's in **Review**: position, stack, location, hiring verdict and the other unsure rules. This applies with or without an address _(owner: "keep Review whole")_.
2. Otherwise, **will the system email it, or is it waiting on something other than a judgment about the job?** Then it's in **Held**.
3. Otherwise the owner acts: **Matches**.

Concretely, an open (undecided, unclosed, last seen within 7 days) qualified post role, after reviews, is in:

| The role                                                                                             | List                                                                            |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| has a hand email `pending` or `sending`                                                              | **Held**, shown as "Being emailed" _(owner default 3; today #228 hides it)_     |
| has a contact email (normalized), a `hiring` verdict (sure or unsure), and the address isn't blocked | **Held** _(owner: approved unsure roles are group 4)_                           |
| has a blocked address (`blocked_addresses`)                                                          | **Disqualified** _(owner default 2; a blocked author already goes there today)_ |
| anything else: no contact email, a live rescue, an approved non-hiring verdict                       | **Matches**                                                                     |

The Held rule reads only cheap stored facts: `post_role_contact_email`, `blocked_addresses`, `email_sends`, and the post's verdict, which must be `hiring` (sure or unsure). An approved role whose unsure verdict is `not_hiring` or `junk` stays in Matches, where a Junk rescue is the way to email it, as today _(my call)_. It never runs `post_email_block` for list membership _(approach C, owner)_.

A role whose hand email the owner cancels goes back to the list these rules give it. The owner's default 1 said "back to Matches". That held when every hand-sendable role was in Matches. Group 4 below is now in Held, so a role cancelled from Held returns to Held _(my call)_.

## Decision after the timing test (owner, 2026-12-09)

The timing test failed: with 500 Held roles, `match_list_counts('posts', …)` took a median of 1886 ms. About 1 s of that went on `post_email_block` over every Held role, for the need-you number. The owner picked **no need-you number**: Held shows its count only, and the roles that need the owner are known by their reason line. Everything below about "need you" (the count, `email_code_needs_you`, its tests and the select text) is superseded. The four groups still describe the reason lines.

Without need-you, and with each role placed once per call, the posts counts took 393 ms on the same volume, against 426 ms for the counts before Held. The 200 ms target isn't met, but Held adds no cost; the remaining time is the lists' own read.

## What Held holds, and "need you"

Each row shows its reason from `post_email_block`, run only for the rows on screen (`post_list_extras`, `post_details`) as today. The reasons fall into four groups _(agreed with the owner)_:

| Group                                      | Codes (`post_email_block`, `email_sends`)                                                                                                                                                                            | Needs you |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1. Will go by itself                       | email pending (null code), `address_today`, `address_week`, `daily_cap`, `group_pending`, `sending_off`, a live hand email ("Being emailed")                                                                         | no        |
| 2. Already covered                         | `covered`, `same_role`, `webhook_sent`                                                                                                                                                                               | no        |
| 3. Waiting on a setting                    | `paused`, `no_gmail`, `no_resume`, `missing_name`, `missing_linkedin`, `email_settled` with a held draft (`needs_answers`, `check_failed`, `wrong_language`, `translation_failed`, `draft_failed`, `no_mail_server`) | yes       |
| 4. Never automatic, owner decides per role | `not_sure` (approved unsure hiring post), `too_old`, `old_extraction`, `not_switched_on`, `location_unconfirmed`, `lead_stack_uncovered`, `email_settled` failed or skipped                                          | yes       |

- Group 4 stays in Held and counts in "need you" _(owner)_. Each row offers what it offers today: the hand-email button for fit codes and the other hand-sendable cases, and its reason line.
- `sending_off` is the global kill switch: nothing for the user to do, so it's group 1.
- "Need you" = the role's code is in group 3 or 4. The codes live in one SQL function (`email_code_needs_you`), with a test that classifies every code. The page never needs the list itself, since it shows the count the database returns _(planning call)_.

### The count's cost, and its test

"N need you" needs the code of every Held role, not just the rows on screen: a full `post_email_block` per Held role (about 108 for the owner today) each time the tab counts load. Cost grows with each user's Held size, not with the number of users _(discussed with the owner)_.

- **Timing test, before anything ships** _(owner)_: a local test user with 500 Held roles. `match_list_counts('posts', …)` must return in under 200 ms (warm, median of several runs). The test lives with the database specs and is run by hand during the build; its result goes in the PR.
- **If it fails:** stop and bring the measured time to the owner. Don't pick a fallback silently. Note: "sort the roles that need you to the top" needs the same per-role check, so it isn't a cheaper fallback. The candidates are storing the code from the email sweep, or showing no number.

## Unsure hiring posts: hand email after approval

- Today `post_email_block` rule 1 returns `not_sure` for any role whose post verdict isn't `hiring` + `sure`, approved or not. The hand-send offer and `email_hand_block`/the claim then refuse it, and the page shows no line (`not_sure` is one of the silent codes).
- The matcher asks about one rule per role: the first unsure failing check, in rule order. `hiringVerdict` comes 11th of 13. So an unsure-hiring role often reaches Review on another rule (location, stack…), and the owner is never asked "is it hiring?".
- New rule _(owner)_: **automatic sending never emails an unsure post** (unchanged, from the send-email spec). **Any approval that makes the role qualified** (the applicable `match_reviews` choice is `qualified`, as `match_list_keys` reads it, on whatever rule) **unlocks the hand email.** This narrows the send-email spec's "an unsure verdict is never emailed" to automatic sends. That rule predates hand sending (12-04).
- The owner's say-so is the Send itself _(owner)_. For an unsure post the hand-send dialog says plainly: _"The system isn't sure this post is hiring. Send anyway?"_ The wording is the builder's; the meaning is fixed.
- The verdict must still be `hiring`. A `not_hiring` or `junk` verdict is a Junk rescue's business, as today.
- Such a role is in **Held, group 4**, counted in "need you" _(owner)_, with the line "Unsure hiring post: email it yourself" and the "Email by hand" button. If another reason explains the role first (`covered`, `email_settled`, `too_old`, `blocked_address`, …), that reason's line shows instead and the hand rules decide the button, so a covered unsure role doesn't look like it needs you _(my call)_. Every hand-send rule still applies (blocks, address limits, daily cap, confirmations).

## Review button: named by where the role goes

On the posts page only (the job board keeps "Move to matches") _(owner)_:

| The role                                                     | Button                | Then                       |
| ------------------------------------------------------------ | --------------------- | -------------------------- |
| contact email + `hiring`/`sure` verdict, address not blocked | **Approve, email it** | in Held, "Email pending"   |
| contact email + unsure verdict                               | **Move to Held**      | in Held, "Email by hand"   |
| no contact email                                             | **Move to matches**   | in Matches, apply yourself |

The detail's status line follows: "Approved, in Held", "Moved to Held" or "Moved to matches". After the click, the next post opens and the role leaves Review as today. Held's and Matches' counts change after the refetch.

## The page

```
List: [ Matches · 42               ▾ ]      [ 24h | 7 days ]
        Matches · 42
        Held · 108 · 3 need you
        Review · 90
        Disqualified · 311
        Junk · 57
```

- Held is the second entry. "· N need you" shows only when N > 0 _(my call)_.
- Held uses the same 24h / 7 days window as Matches, by posted time _(my call)_.
- Empty states: "Nothing held in the last 24 hours" (with the 7-days link) and "Nothing held" _(my call)_.
- Held rows show their reason line (today only Matches rows show it) and the "Email pending" badge as today. Inside Held, the "Held" badge (`covered`) is dropped, since the list says it _(my call)_. The covering line ("Same ad as …, emailed …") stays.
- Matches rows: the reason line now appears only for the cases that stay there (rescue lines).
- Check by eye at 360 px that the longest select label fits.

## Calls made after the builder check

- **A blocked address in Disqualified** _(my call)_. It applies only to roles that would otherwise be in Matches or Held. Review stays whole. The row's line is "Address blocked" (no failed check to show). It sorts with Disqualified by its posted time, since it has no rejected decision time. It offers no Rescue, because a hand send would be refused anyway.
- **A rescue with a live hand email** is in Held as "Being emailed", like every live hand email _(my call)_. A rescue otherwise stays in Matches. When the email is cancelled, the rescue is back in Matches.
- **Codes outside the four groups** _(my call)_:
  - `email_settled` for a cancelled own email is group 4: "Not emailed", with the hand-email button where the hand rules allow it.
  - `group_decided` and `not_qualified` can't reach an open listed role. The list already drops decided groups and unqualified roles.
  - The Held rule uses the **normalized** contact address (`normalize_email_address`), so `no_email` never reaches Held.
  - Any code the need-you list doesn't name counts as **need you**, so a new code can never hide a role. A test classifies every code `post_email_block` can return.

## Approaches

Brainstormed with the owner. How the page decides which roles are Held:

- **A. Run the full check (`post_email_block`) for every role inside `match_list_filtered`.** Exact, but about 15 lookups per role for ~640 roles on every list read and count. Not picked: the cost is unknown and grows with every list read.
- **B. Store each role's code**, refreshed by the email sweep and by events (send, cancel, decision, settings). Cheap reads, but a role can sit in the wrong list for minutes, and it adds the most machinery. Not picked.
- **C. Decide the list by cheap stored facts** (contact email, blocked address, a live hand email), with reasons from the per-page check. **Picked by the owner.** The cost: a role about to be emailed shows in Held as "Email pending" for at most one sweep. The "need you" count still runs the full check over Held roles only, behind the timing test above.

## Design notes for the builder

- **Database.**
  - `match_list_keys`/`match_list_filtered`: posts scope gains `p_list = 'held'`. Its keys are the posts Matches keys (qualified after reviews) that meet the Held rule. Posts Matches loses them. Rescues stay in Matches.
  - The hand-email clause from #228 changes. A live hand email moves the role to Held instead of hiding it from Matches and Review. A Review role with a live hand email should not occur after this spec (approved roles leave Review), but keep it out of Review.
  - A blocked address moves an otherwise-Held role to Disqualified.
  - `match_list_counts('posts', …)` adds `held` and the need-you numbers (24h and 7d). The return type may change: regenerate `database.types.ts` and advance the ref hash (memory: migration ref hash).
  - `match_list_sources` follows.
  - `post_email_block` (rule 1), `email_hand_block`, the hand-send offer (`email_hand_fit_blocked` or its successor) and the claim allow the hand send of an approved unsure role. `post_email_block` keeps returning `not_sure` for it (never automatic), but after the codes that explain a role better (as above).
- **Web.**
  - `PostList` gains `held`: view state, `LISTS`, `EMPTY`, `match-empty.tsx` kinds, count text.
  - `post-row.tsx`/`post-section.tsx` show the reason line on Held, drop the Held badge there, and show "Being emailed".
  - `HandSendControls`: a successful Send moves the row to Held instead of dropping it from every list. Undo puts it back.
  - `email-reason.ts`: the unsure line (`not_sure` is no longer silent for a qualified role) and the need-you code list.
  - The hand-send dialog's unsure warning.
  - The Review button label and the decided-notice text per destination. The row/detail already has the email and verdict facts, or gets them from `post_details`.
  - `dropJob` lists include `held` where a decision leaves.
- **Docs.** The email README's hand-send and list lines. The roadmap entry.

## Tests

- Database specs:
  - Membership per the table above: email → Held, no email → Matches, unsure approved on any rule → Held, blocked address → Disqualified, live hand email → Held, cancelled hand email → back by the rules.
  - Counts agree with the pages.
  - need-you counts only groups 3 and 4.
  - The approved-unsure hand send is accepted, while an unapproved unsure one and an automatic one are refused.
- Timing test (above), run by hand, result in the PR.
- Web specs:
  - The fifth select entry and its count text, with and without need-you.
  - Held empty states.
  - Reason lines on Held, with no Held badge there.
  - The unsure line, its hand-email button and the dialog warning on Held; a covered unsure role shows the covering line.
  - The Review button label per destination.
  - Send and Undo moving the row between lists.

## Rollout checks (dev)

- The owner's counts before and after: about 108 roles move from Matches to Held (dev, 2026-12-09).
- `01a25b5c-2bd8-751c-a7e4-08b570470325`: in Held with the unsure line, and hand-sendable.
- By eye at 360 px.

## Left to the builder

- The exact SQL shape and whether the Held rule is a helper function shared by keys and counts.
- How the need-you codes are computed in the counts (`post_email_block` over Held keys, joined once).
- Splitting into PRs (likely: SQL, then web), without stacking.
