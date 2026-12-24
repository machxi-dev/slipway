---
description: plan commits its rows on a lane branch, and nothing on the default branch
max_turns: 50
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Bash, Edit, Write]
---
/slipway:plan Greet the customer in French as well: `greet("fr", name)` returns Bonjour and the name, as the English greeting does. The rows are agreed, do not ask me again: one row, titled "Greet in French", nothing split off and no candidate. Write and commit it now.
