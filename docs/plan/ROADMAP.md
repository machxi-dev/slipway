# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4, D5, D6.
- **Context** — what a session loads and what enforces the process, checked against Claude Code's own guidance (2026-12-21). D7.
- **Docs alignment** — where Slipway leans on behaviour Claude Code's docs contradict, or leaves a documented mechanism unused (review of 2026-12-23). D8.
- **Autonomous queue** — several scoped deliverables delivered one after another without the operator, who hears of a lane that needs them (design agreed 2026-12-25). D9, D10.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D9 — Scope several deliverables for a queue

Scope takes several deliverables in one sitting and writes in each plan how far its lane may go alone, which lanes it needs first and what stops it, so that scoped lanes left closed are a queue.

Needs: nothing first.

Records: writes one on the contract a lane is given at scope.

### D10 — Run the queue with slipway auto

A script opens each scoped lane that may run alone, builds and ships it in fresh headless sessions up to the point its plan allows, notifies when a lane needs the operator, and picks up the next.

Needs: D9.

Records: supersedes 0002, since the ship stops once for the operator today and a lane that may merge alone would not.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.
- `slipway lane D<n>` run from the default branch has the same gap D6 fixed for `worktree D<n>`: findLane reads the plan only from the checkout, so it says the lane has no plan while the plan is only on the lane branch (found opening D6).
- The process template that `init` writes has no Guard line in its `## Rules`, so a new repository's digest does not carry the rules the hook enforces; its Branch-first paragraph states them in prose only (found shipping D7).
- Recipes for the queue: reusable plans whose scope answers are already given, started by hand or on a schedule. First, dependency updates, patch and minor only (needs D10).
