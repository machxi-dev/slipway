# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4, D5, D6.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D6 — slipway worktree D<n> on the plan's branch from the default branch, and worktree clean run from a held folder

Run from the main checkout on the default branch, slipway worktree D<n> finds the branch whose copy of the plan names it in - Branch: and checks that branch out rather than creating lane.branch; slipway worktree clean, live-tested on Windows while the folder is held, names the main checkout to run from instead of failing with a git error when run from inside the emptied folder.

- Needs: nothing; both fixes are in `scripts/worktree.mjs` and `scripts/lane.mjs`, on top of D5.
- Records: likely none; design §4.2 and §14 and the changelog change.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.