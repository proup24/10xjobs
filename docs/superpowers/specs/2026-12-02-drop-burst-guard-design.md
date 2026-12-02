# Drop the burst guard

Date: 2026-12-02
Status: design, approved by the owner in conversation (2026-12-02); no implementation yet
Changes: [send email design](2026-11-29-send-email-design.md), "Every way sending stops"

## Intent

The burst guard pauses all of a user's sending when a send would make their last 24 hours exceed both 3× their daily average over the previous 7 days and 10. It was meant to catch "a burst of wrong emails before anyone notices (a bad prompt, a matcher bug)".

On dev it paused the owner's sending at 14:04:43 UTC on 2026-12-02, after the 11th email in 24 hours, with 1 email in the 7 days before. In a user's first week the average is close to zero, so the guard is a hidden cap of 10 a day that stops everything, and it overrides the daily cap the user chose (50). It also does not catch what it is for: a bad prompt or matcher writes wrong emails at a normal volume, which no volume check sees.

The owner's decision _(owner, 2026-12-02)_: **remove the burst guard; the daily cap is the volume limit. The cap stays at 50 by default.**

## Goals

- Nothing pauses a user's sending except the user (Pause sending) and the engine's kill switch.
- The daily cap is the only volume limit: at most `dailyCap` (default 50) counted sends in any 24 hours, across the user's profiles, as today.
- A user paused by the burst guard when this ships is unpaused, and sending resumes without a click.

## Non-goals

- Changing the daily cap's rule, default or setting (unchanged: rolling 24 hours; at the cap a row is held and retried; a row reaching the 3-day post age is skipped `too_old`).
- Changing the per-address limits (1 a day, 5 a week), same-role 7 days, the kill switch or the eval gate.
- A replacement anomaly check. The protection against a bad day is the cap, the kill switch with its eval gate, Pause sending, and every email shown in Applications.

## What stays

| Stop          | Triggers when                                                                     | Who restarts it |
| ------------- | --------------------------------------------------------------------------------- | --------------- |
| Kill switch   | Engine env, off by default; nothing sends anywhere while off                      | The owner       |
| Eval gate     | The post eval hasn't passed on the current prompt, schema and model               | The owner       |
| Pause sending | The user turns it on in Preferences                                               | The user        |
| Daily cap     | The user's counted sends in the last 24 hours reach `dailyCap` (default 50): hold | Time            |
| No Gmail      | Never connected, the testing connection expired, or Google refused the key        | The user        |
| No resume     | The chosen profile has no resume                                                  | The user        |

## What goes

Everything that exists only for the guard:

- **The guard itself:** `email_burst_trips` and the claim's step 5 (which pauses the user with reason `burst` and holds the row). The claim goes from its rules straight to sending.
- **Hand sends:** `email_hand_send` no longer refuses with `burst`.
- **The block code `burst`:** `post_email_block` and `email_hand_block` no longer return it, and it leaves `email_block_is_hold`'s list. A paused user is `paused`, whatever wrote the pause.
- **The pause reason `burst`:** `email_settings.pausedReason` can only be `user` (or null). A row paused with `burst` when the migration runs is unpaused (`paused = false`, reason and `pausedAt` cleared) _(my call: the user never chose that pause; leaving it would keep the guard's effect after its removal)_.
- **`email_settings.resumedAt`:** only the guard and the burst numbers in the sending status read it. Dropped with them, and the `email_settings_pause_bookkeeping` trigger stops stamping it on a resume (it still stamps `pausedAt`, sets the reason `user` on a pause and clears it on a resume) _(my call; the builder confirms nothing else reads it)_.
- **The sending status's `burst` numbers:** the engine's `me/sending` response (`burst: { last24h, usualDaily }`), its DTO, the engine-client type and the web's reading of it.
- **Web wording:** the banner's "Sending paused itself…" line, the Preferences pause switch's burst line, the `burst` text in the email-reason and hand-send maps, and the rescue dialog's burst case.

Rows already in `email_sends` keep whatever they hold. A pending row the claim held with `burst` is still `pending` and simply sends at its next attempt, within the cap.

## Order of the change

One PR, migration and code together:

1. Migration: unpause `burst` rows, then tighten the `pausedReason` check to `user`, replace the functions without the guard, drop `email_burst_trips` and `resumedAt`. Regenerate `database.types.ts` and advance the migration ref hash (CI diffs both).
2. Engine: drop the `burst` field from the sending status. The web only reads it inside a burst pause, so a missing field is harmless.
3. Web: remove the burst wording. The web and the engine deploy separately, so for one release the engine-client's sending-status check keeps accepting `pausedReason: 'burst'` and the web shows it as an ordinary pause; otherwise a web deployed before the engine's migration would reject the status of a user still paused by the guard. The value is removed from the check in a follow-up.
4. Docs: the send email spec's "Every way sending stops" table and its notes point here; the roadmap's slice 05 stops line; the `email` and `gmail` module READMEs.

## Tests

- Database specs: the claim sends the 11th, 12th… email in 24 hours against a zero average, and holds `daily_cap` at the cap; a `burst`-paused row is unpaused by the migration; `pausedReason = 'burst'` is refused; a hand send never returns `burst`. The guard's own specs are removed.
- Engine: the sending status has no `burst` field.
- Web: no burst line in the banner or Preferences; a pause reads as the user's pause.

## Rollout

- On dev the owner is paused by the guard now (since 2026-12-02 14:04:43 UTC). Until this ships, Resume on the Sending page restarts sending (the guard then counts only from the Resume, so about 10 more go out before it trips again).
- After deploy: the owner's pause is cleared by the migration; the waiting email ("AI Software Engineer & Automation Developer") and any rows reset from `check_failed` send within the cap.

## My calls, for the owner to check

- A `burst` pause still in place when this ships is cleared by the migration, not left for the user.
- `resumedAt` is dropped rather than kept unused.
- No replacement anomaly check.
