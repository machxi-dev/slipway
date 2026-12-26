# 0007. The slipway auto runner

- Status: accepted
- Date: 2026-12-26
- Supersedes: none

## Context

The operator wants several scoped deliverables delivered one after another, and to hear of a lane only when it needs them. [0005](0005-a-lane-runs-alone-only-as-far-as-its-plan-says.md) wrote the contract each plan carries and the reasons a script stops a lane, and left the runner to a record of its own. The operator answered this record's questions on 2026-12-26.

## Decision

- **The runner is an ordinary script**, the verb `slipway auto [D<n> ...] [--max <lanes>] [--dry-run]`, run from the main checkout. It works one lane at a time, one runner to a clone. State is git, the plans and the pull request; a log in the git common directory keeps only what those cannot say: what each session spent and the commit it started on, the head a proof or a stop was on and whether the operator was told, which commit of the default branch a plan was judged against, and how far the runner's own work got. Amended 2026-12-26 (D10.4): this named only the spend, the heads and the merge. Running the command again goes on from there.
- **The order.** The lowest number whose needs `SHIPPED.md` on the default branch lists. A lane that stops or waits holds back the lanes that need it and no other. A stopped lane is tried again when its branch has moved or when it is named. Lanes named on the command line are the whole run. A ship commit that has not merged and that the runner did not make is the operator's: the runner leaves that lane alone. Amended 2026-12-26 (D10.3): this did not say what naming lanes leaves out, nor whose such a ship commit is.
- **A lane's course.** Worktree; opened; the default branch merged in; if a path or record its plan names changed on the default branch since scope, a read-only session says whether the plan still fits, and one that does not stops the lane, until the operator changes the plan or names the lane as it is; one session per step; the gate and CI; then, for `to-ready`, the notice, and for `to-merge`, the ship. Amended 2026-12-26 (D10.4): this did not say how the operator answers a plan that may not fit.
- **Each session is `claude -p` in the lane's worktree**, with the plugin the script itself belongs to, edits accepted, a short allow list and nobody to prompt (`--permission-prompts none`), so anything else is refused and the run goes on. The list is `slipway`, `git`, `node`, `npm` and the reading `gh` commands; `auto.allow` in the config adds commands. The verbs that merge, mark ready and tag are denied, and so is the PowerShell tool. This is no sandbox: a test may run any code. The operator's own settings still load, since sign-in may depend on them, so a command they allow for every session is allowed here too, and the denials win over it; none of their MCP servers does. Amended 2026-12-26 (D10.2): this did not say that the operator's settings and MCP servers would load.
- **A session cannot loosen its own limits.** After each one the script compares the plan's header, its `## Done when` and its steps' `Paths:`, and the decisions file, with what they were before it. A changed contract, a changed list of steps, or a decision line a session closed, changed, removed or wrote as closed, stops the lane; so does a change to the runner's own log, which is put back. Amended 2026-12-26 (D10.4): this did not name the list of steps, which sets what the lane may spend, a line written as closed, or the log.
- **Reasons to stop that only a run shows**: a blocked step; a finding of the security reviewer, fixed or not; a gate or CI run still red after two fixes; a CI run that was cancelled, never started or did not end; a spend limit; the ship commit holding anything but the ship's own files; a merge conflict a session could not resolve; changes in the worktree that are the operator's or that no step committed. Amended 2026-12-26 (D10.4): this named neither the CI run without a result nor the uncommitted changes.
- **Spend.** Each session's cap is the plan's limit for a step or the ship, and never more than the lane has left; the lane has the sum of its steps and its ship, fixes and the fit check included. A session that was killed counts as its whole cap, since its cost is unknown.
- **Plan limits.** Claude Code waits for a session limit itself (`CLAUDE_CODE_RETRY_WATCHDOG`), with a cap that lets a session limit reset and a weekly one fail at once. The runner notifies when a wait starts. A second wait in the same lane, or a limit past the cap, ends the run.
- **The merge is the script's.** On the ship commit it requires a green gate, green CI where the lane has it, no reason to stop, the needs merged, and the default branch already in the lane; it merges that exact commit (`--match-head-commit`), then tags, publishes the release and removes the worktree and the branch.
- **What ends the whole run**: CI on the default branch not green after a merge; a failure outside the lanes, such as an expired sign-in or a forge that cannot be reached after one retry; a plan limit as above; `--max` reached; no lane left that can start.
- **Notices.** A lane that is ready or stopped gets a comment on its pull request: why, what to decide, and the command that goes on. `auto.notify`, a command in the config, gets the same text on its standard input, and also the start of a wait and the summary at the end. What Claude wrote is never put on a command line.
- **The config the runner obeys is the default branch's**, never the lane's.

## Consequences

- A stopped lane is an ordinary lane: `/slipway:build` or `/slipway:ship` finishes it, or the operator answers and runs `slipway auto` again.
- The run lasts as long as what started it. From `/slipway:auto` that is the session, from a terminal the terminal.
- A repository that sets `auto.allow` or `auto.notify` needs the version that knows them.
- Usage credits, where the operator has them on, let work go on past the plan limit at a real price. The runner cannot tell; the documentation says to keep them off or capped.
- The runner needs Claude Code 2.1.336, newer than the plugin's floor, and checks the version it finds before it starts: that version is the first that can cap a subagent's wait at a usage limit, and a step is built by a subagent. Amended 2026-12-26 (D10.2): this named `--permission-prompts` and the wait events, but the flag (2.1.259) and the cap on a session's own wait (2.1.301) are older than the floor.

## Alternatives

- One long Claude session, or a Claude Code workflow, as the engine: declined. Neither survives a restart from git alone, and a workflow cannot send findings back to the same builder.
- Auto mode, whose classifier judges each command: declined by the operator for a list that can be read beforehand.
- Skipping permission checks: declined, since nothing would then be refused.
- Lanes in parallel: declined, since each lane is proved with what the one before it delivered.
- Starting no new step once Claude Code warns that the allowance is nearly used: declined, since the wait now resumes the step where it was.

## Rules

- **Runner.** `slipway auto` decides by script and never asks a session whether a lane may go on or merge. A session it starts can neither merge nor tag, and what one changes in the plan's contract or closes in the decisions file stops the lane. Text a session wrote reaches a command on standard input or in a file, never on its command line. (with: 0005) (areas: scripts)
