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

- A Discord message says what stopped, collection or processing, and since when.
- It still works when the engine itself is down.
- A channel that is not scheduled to run now is not reported.
- Processing counts as stopped only while jobs are waiting.
- The webhook URL is a secret and is never logged.

**Non-goals.** Saying why it stopped. A message when it works again. Remembering what was already
sent: a repeat while it is still stopped is fine. Restarting anything. Alerts for users.

**Open questions.** Where does the check run? How late is too late, per channel?
