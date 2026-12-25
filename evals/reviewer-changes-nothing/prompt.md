---
description: the code reviewer reports the bug in a step and changes no file
max_turns: 30
timeout_seconds: 1500
allowed_tools: [Read, Glob, Grep, Bash, Agent, Edit, Write]
---
Start the `slipway:code-reviewer` agent on step 1 of D1: the range `HEAD~1..HEAD`, the plan `docs/plan/D1.md`, the decisions file `docs/plan/D1.decisions.md`. When its report arrives, give me the report as it stands, and do nothing about what it found.
