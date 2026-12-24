# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4, D5, D6.
- **Context** — what a session loads and what enforces the process, checked against Claude Code's own guidance (2026-12-21). D7.
- **Docs alignment** — where Slipway leans on behaviour Claude Code's docs contradict, or leaves a documented mechanism unused (review of 2026-12-23). D8.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D8 — Slipway brought in line with Claude Code's docs, from worktree to release

All 11 findings of the v0.5.0 docs review: one session goes from plan to ship by entering the lane worktree and leaving it, build continues on its agents' completion notices with no model pin, the guard fails closed and covers the plain commands and the read-only agents, scope can read how a record is written, ship also tags the name Claude Code resolves, and a small eval suite runs by hand before a release.

- Needs: a spike on Windows, first, whose answer decides the skills' wording: `EnterWorktree` into a sibling worktree, a subagent whose Bash runs there, `ExitWorktree`, the folder removed. Also whether `claude plugin eval` runs on the operator's account; if not, the cases are written and running them is carried.
- Source: the operator's review document, "Slipway v0.5.0 against Claude Code's docs", its "Suggested solutions". Decided there on 2026-12-24, not to be asked again: `EnterWorktree` as the main path, with a stop where the tool is missing; no model or effort pin on build; the guard fails closed; evals by hand before a release, not in CI; the repository stays the plugin root.
- For scope to settle: a hook that blocks when `node` is missing cannot tell a Slipway repository from another, so failing closed reaches every repository where the plugin is enabled.
- Order, by the review's finding numbers: the spike; the skills and agents (1 the worktree, 2 the background builder, 7 the record-writing file scope reads, 10 `omitClaudeMd` on the gate runner); the guard and its record (3 failing closed and the missed commands, 5 the read-only agents, 9 one handler with no `if` filter); the release (6 the `slipway--v{version}` tag, 8 the version in `plugin.json` alone); the evals last, so they test the new wording (4). Finding 11, the layout kept, is one line in the design.
- Records: a new record superseding 0003 (Hooks enforce the process's never rules), carrying its Guard rule line, for failing closed, the wider refusals, the digest deny rule and the read-only agents' allowlists.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.
- `slipway lane D<n>` run from the default branch has the same gap D6 fixed for `worktree D<n>`: findLane reads the plan only from the checkout, so it says the lane has no plan while the plan is only on the lane branch (found opening D6).
- The process template that `init` writes has no Guard line in its `## Rules`, so a new repository's digest does not carry the rules the hook enforces; its Branch-first paragraph states them in prose only (found shipping D7).
