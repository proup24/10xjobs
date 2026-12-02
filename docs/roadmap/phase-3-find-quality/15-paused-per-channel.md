# 15: Paused searches per channel

Found 2026-12-01. The owner wanted their social posts search back on without restarting their job board searches, and couldn't.

**Built** in two PRs: PR 1 (per-scope engine pause, API and the Job board and Social posts notices) and PR 2 (the Indeed tab in Matches, with its own notice and Resume). See the [spec](../../superpowers/specs/2026-12-01-paused-per-list-design.md) and the [plan](../../superpowers/plans/2026-12-01-paused-per-channel.md).

## Background

A user is paused or active as a whole today: one waiting match anywhere and 24 quiet hours stop every search only they need, and one Resume turns them all back on. Preferences already split the channels (each profile has a LinkedIn job board, Indeed and Social posts switch). The pause should follow the same split.

## Owner's decisions (2026-12-01)

- Each switched channel (LinkedIn job board, Indeed, Social posts) pauses and resumes on its own.
- Matches gets an Indeed tab beside Job board and Social posts.
- Each tab shows its own paused notice, and its Resume restarts only that channel.
- Post searches keep running while the user's Gmail sending works, or while the user works the Social posts list; they stop when an expired Gmail is not reconnected.

## Rollout checks

Owner runs these on dev after the merge and deploy.

1. The migration applied and `search_resumes` holds three rows per user who had `searchesResumedAt`.
2. On the next ticks each builder's `pausedAt` follows its scope.
3. Resume on Social posts wakes only the posts builders.
4. With Gmail connected, posts builders stay unpaused with no activity; after the 2026-12-07 expiry without reconnect, they pause within a tick plus 24 hours.
