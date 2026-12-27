# Roadmap

The build plan: tracks, what each deliverable needs, the order, the candidates, and what blocks a stage. `/slipway:plan` writes it; `/slipway:scope` reads one entry when it cuts a plan; nothing else reads it.

## Tracks

- **Maintenance** — follow-ups left from shipped versions: stale docs, flaky tests. D1.
- **Dogfood fixes** — defects found by running lanes with slipway on slipway (D1, PR #23). D2, D3, D4, D5, D6.
- **Context** — what a session loads and what enforces the process, checked against Claude Code's own guidance (2026-12-21). D7.
- **Docs alignment** — where Slipway leans on behaviour Claude Code's docs contradict, or leaves a documented mechanism unused (review of 2026-12-23). D8.
- **Autonomous queue** — several scoped deliverables delivered one after another without the operator, who hears of a lane that needs them (design agreed 2026-12-25). D9, D10, D11.
- **Speed** — less time per lane at the same quality, from two reviews of real lanes (agreed 2026-12-27). D12, D13, D14, in that order and before D11.

## Planned

<!-- One entry per planned row: "### D<n> — <title>", its one-line scope, what it needs, the records it will likely write or touch. -->

### D11 — Finish the runner's loose ends

What slipway auto has not yet met in a real session, and the notices that read wrong.

- See a real plan-limit wait and an API error in a session's events, and correct `scripts/session.mjs` by them: `api_retry`, an assistant message's `error`, the result's `api_error_status` (carried from D10.2). The rest of that line was seen in real sessions on 2026-12-26: the launch flags are taken, the tool lists hold, edits work, and subagents write to the `--add-dir` folder.
- Reword four phrases in the notices: the misfit headline, which blames changes on the default branch even when they are not the cause; "Naming the lane as it is says that it fits"; a refused command cut at 200 characters with no sign that it was cut; and "green in 0 s".
- Weigh a known gap: a session whose runner was killed can still alter the runner's log.

Needs: D10.

### D12 — Stop repeating checks, and record what each command takes

A step check that already passed on the same files is not run again, every command's duration is logged, and Slipway's own test suite takes less time.

- A step check given extra arguments must not record the whole tree as green: today `slipway run step-check one.test` does.
- A green `check` counts for `step-check` when both are the same command.
- An interrupted ship finds the green gate of its commit, as `slipway auto` already does.
- The `auto*` test files hold most of the suite's time; Node runs the files side by side, and the tests in one file one by one.

Needs: nothing. Records: none expected.

### D13 — Test each step for what it changes, and pass findings on

Builders run only the tests their step reaches, the full suite waits for the gate, and a finding that keeps coming back reaches later builders.

- Reviewers launched together are told what the others cover, and the builder reads a CI run that was still going once more before it commits.

Needs: D12, whose changes to the ship skill it builds on. Records: none expected.

### D14 — CI by flag, and a lane environment that is started and removed

CI is set per project or by a flag per deliverable, and a repository can name commands that start and remove a lane's environment.

- The flag writes the plan's `CI:` line, so a resumed session and `slipway auto` read the same value.
- Services such as a database server may be shared between lanes; the app under test runs from the lane's own worktree.

Needs: D13, which changes the same skills. Records: a new one on a lane's environment and the CI flag.

## Candidates

- PowerShell tool allow rules let `a; b` chains through, so the one-command rule is unenforced there; the pwsh parser once timed out on a plain `npm ci`.
- The ship orchestrator committed with a PowerShell here-string that Windows PowerShell 5.1 split at an embedded quote: ship should write the message with Write and run `git commit -F`, as the builder does.
- A ship fix-forward's commit says `Review: owed to the orchestrator`, though no review follows it.
- `pr-open --plan` does not rebuild the body of a pull request that an older `pr-open` opened.
- The D1–D3 lane measurements are not yet in `docs/measurements.md`.
- `slipway lane D<n>` run from the default branch has the same gap D6 fixed for `worktree D<n>`: findLane reads the plan only from the checkout, so it says the lane has no plan while the plan is only on the lane branch (found opening D6).
- The process template that `init` writes has no Guard line in its `## Rules`, so a new repository's digest does not carry the rules the hook enforces; its Branch-first paragraph states them in prose only (found shipping D7).
- Recipes for the queue: reusable plans whose scope answers are already given, started by hand or on a schedule. First, dependency updates, patch and minor only (needs D10).
