# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D4 — The lane worktree's folder removed after the ship on Windows

After a ship on Windows no empty slipway-D<n> folder is left behind, though the ship session's shell sits inside it and may not leave it; the fix works on every platform and is tested.

- Findings: seen at the ships of D1, D2 and D3 (v0.3.0). `slipway worktree remove D<n>` (`removeWorktree` in `scripts/worktree.mjs`) deletes the branch and git's worktree record, then prints "left …\slipway-D<n>: it is in use or not empty". D3.4's `cd` to the main checkout in ship step 9 does not help: a session started in the lane worktree may only access that worktree, and `Set-Location <main checkout>` was refused. Options seen: (a) `worktree remove` schedules a deferred delete, a detached process that waits for the shell to let go and retries; (b) ship is launched with `--add-dir <main checkout>`, documented; (c) the ship tells the operator up front and prints the one command that deletes the folder.
- Needs: nothing.
- Records: none expected; design §4.5 (ship step 9) and the ship skill's step 9. Scope asks the operator which option, or which mix of them, is the fix.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.
