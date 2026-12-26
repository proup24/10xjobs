---
id: stop-alerts
title: Discord alert when collection or processing stops
size: normal
depends_on: []
---

**Problem.** When collection or processing stops, nobody is told. The app still works and
only shows no new jobs, which looks like a quiet day.

**Why now.** Several things can stop the pipeline without an error anyone sees: the engine
is down, runs fail, the daily budget is spent, or Claude's limit or token stops the processor.

**Requirements.**

- A Discord message says what stopped, since when, and the likely reason.
- It still works when the engine itself is down.
- A channel that is not scheduled to run now is not reported.
- The webhook URL is a secret and is never logged.

**Non-goals.** Restarting anything. A status page. Alerts for users.

**Open questions.** Where does the check run? How late is too late, per channel?
