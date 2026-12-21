# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4, D5, D6.
- **Context** — what a session loads and what enforces the process, checked against Claude Code's own guidance (2026-12-21). D7.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D7 — A hook that enforces the never rules, and a context report that names what it leaves out

A PreToolUse hook in the plugin refuses a force-push of a lane branch, a commit on the default branch and a hand edit of a digest; the process record's rule lines lose wording the hook now makes redundant; slipway report names the memory files outside Slipway and flags a step whose text passes its share, as D6.1's did.

- Needs: nothing first; the findings of the context review of 2026-12-21 (Claude Code's memory, hooks and best-practice docs).
- Records: a new record for the hook; 0002 (The process), whose `## Rules` lines it trims, amended in place while D7 is in progress.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.
- `slipway lane D<n>` run from the default branch has the same gap D6 fixed for `worktree D<n>`: findLane reads the plan only from the checkout, so it says the lane has no plan while the plan is only on the lane branch (found opening D6).
- The process template that `init` writes has no Guard line in its `## Rules`, so a new repository's digest does not carry the rules the hook enforces; its Branch-first paragraph states them in prose only (found shipping D7).
