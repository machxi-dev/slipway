# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4, D5.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D5 — slipway worktree clean for shipped lanes' folders

A command the operator runs to delete the empty folders shipped lanes' worktrees left behind, never run by a skill; ship prints it at its end.

- Needs: D4 (shipped), whose `worktree remove` leaves a held folder with an `rmdir` to run.
- Records: none.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.
