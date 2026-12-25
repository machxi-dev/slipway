# 0003. Hooks enforce the process's never rules

- Status: superseded by [0004](0004-the-guard-fails-closed-and-holds-the-read-only-agents-to-the.md)
- Date: 2026-12-21
- Supersedes: none

## Context

Three of the process's rules allow no exception: a lane branch is never force-pushed, nothing is committed on the default branch but the ship's merge, and a digest is never edited by hand (in [0002](0002-the-process.md)'s rule lines when this was written; this record's Guard line states them now). Today each is only a line of text in every session's context. Claude Code's own guidance (memory and best-practice docs, read 2026-12-21) says a rule with zero exceptions belongs in a hook or a permission rule, where it is enforced, not in prose, where it is a request. On this repository GitHub's rulesets protect the default branch, but nothing protects a lane branch, and a consuming repository may have no rulesets at all.

## Decision

- **The plugin carries a `PreToolUse` hook**, in `hooks/hooks.json` beside the `SessionStart` one, exec form (`node` with `args`), that refuses three tool calls with `permissionDecision: "deny"` and a reason naming the rule and the way that is allowed:
  - a `git push` that forces (`-f`, `--force`, `--force-with-lease`, a `+` refspec) onto a lane branch, from the Bash or PowerShell tool. A lane branch matches `lane.branch` or is named in a plan's `- Branch:` line;
  - a `git commit` while the checkout it runs in is on the default branch, from the Bash or PowerShell tool;
  - an Edit or Write to a file `slipway digest` writes.
- **It refuses; it does not ask.** A refusal tells Claude which rule it hit, so it reroutes; a prompt would stall the headless build and ship runs. There is no switch in `slipway.config.json` to turn it off.
- **It acts only in a Slipway repository.** Outside one, and on any error of its own, it prints nothing and the call goes on: a broken hook never stops a session.
- **The rule lines stop restating what the hook enforces.** 0002's `## Rules`, and the process template, lose the clauses the hook now holds and keep the rest. Amended 2026-12-21 (D7.1): this record's Guard line states the three rules once, so a rule line in force still says them where the hook misses a command's shape; in a repository `init` sets up, the process record's own text says them.
- **It changes nothing of Claude Code's own** (design §3.1): no bundled command is hidden or hooked, and `/ship` stays Claude Code's.

## Consequences

- A force-push of a lane branch, a commit on the default branch and a hand edit of a digest fail the same way in every consuming repository, with or without forge rulesets.
- Every Bash, PowerShell, Edit and Write call in a Slipway repository starts one short `node` process first.
- The hook parses shell commands, so a command shaped in a way it does not read goes through; the rule line below covers what it misses.
- The operator, typing in their own terminal, is not stopped: the hook sees only Claude's tool calls.

## Alternatives

- Permission `deny` rules in the settings fragment `init` writes: declined. They match command prefixes, cannot tell a lane branch from another or know which branch is checked out, and each repository would carry its own copy.
- Ask instead of refuse: declined, since headless runs have no one to answer.
- A config switch to turn the hook off: declined for now; the rules it enforces already say never.
- Leaving the rules as prose: declined, per Claude Code's own guidance.

## Rules

- **Guard.** A lane branch is never force-pushed, nothing is committed on the default branch but the ship's merge, and a digest is never edited by hand; a refusal from Slipway's hook names one of these: take the way it gives instead of reaching the same result another way.
