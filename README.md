# Slipway

Slipway is a [Claude Code](https://claude.com/claude-code) plugin that gives a repository a **scope → build → ship** workflow:

- **Decisions as records.** Each decision that would be expensive to reverse is written down, proposed at scope and accepted at the step that builds it.
- **One-page plans.** A deliverable's plan fits on a page, and its done-whens are commands and test names, not prose.
- **One review per step.** Every step is built in a fresh agent and reviewed once, in another fresh context, never by its builder.
- **A branch and a pull request per deliverable.** Each deliverable runs on its own branch and worktree, and ships with a gate that machines run and a merge commit.

The plugin owns the process and stays out of your stack: it never calls a build tool by name. You tell it your commands once in `slipway.config.json`, and it runs them with `slipway run <name>`. The same plugin is meant to serve a pnpm monorepo, a Python service, a Rust crate or a Rails app.

The documentation is at **[machxi-dev.github.io/slipway](https://machxi-dev.github.io/slipway/)**.

> **Status: early development.** Slipway's seven commands work today, with the `slipway` runner behind them, with GitHub as the forge or with none. Slipway's own changes are built with it. The process can still change between minor versions; [the changelog](CHANGELOG.md) says what each one added and changed.

## Commands

Every command lives in the `slipway` namespace, so none of them collides with Claude Code's own (`/ship` stays Claude's).

| Command | What it does |
| --- | --- |
| `/slipway:plan` | Turn a goal or a finding into rows in the ledger. |
| `/slipway:scope` | Ask your decisions in one batch, write a deliverable's one-page plan and records on its own branch, and open it. Given several deliverables, plan them all in one sitting and leave them closed as a queue. |
| `/slipway:build` | Build the plan's steps, each in a fresh builder agent, each reviewed once. |
| `/slipway:ship` | Close the deliverable: one stop for your decisions, the gate, the merge, the tag. A review finding that earlier deliverables had too is offered as a rule at that stop. |
| `/slipway:auto` | Work through the queue with nobody there: show what a run would take, start it on your yes, report how it ended. |
| `/slipway:adr` | Write, supersede or accept a decision record. |
| `/slipway:init` | Make a repository ready for Slipway. |

One session can run a deliverable from plan to ship: scope moves it into the deliverable's worktree, for which Claude Code may ask you once, and ship moves it back out. A session that has no `EnterWorktree` tool, such as `claude -p` or a cloud session, starts in the deliverable's checkout instead. `claude -p` also stops background agents ten minutes after the last turn, and build and ship run theirs in the background, so set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` for a headless build.

Each deliverable's plan says when CI runs for it: `on` for every step, `at-ship` for the ship alone, or `off`. Scope asks, or takes the project's default where `ci.ask` in the config is `false`. To change it for one deliverable, add `--ci on`, `--ci at-ship` or `--ci off` to `/slipway:build` or `/slipway:ship`.

Deliverables can share the services that already run on your machine, such as a database server, each with data of its own. Three commands of yours in the config see to it: `lane.setup` makes what the deliverable needs, `lane.start` makes sure that it is running, before each build and each ship, and `lane.teardown` removes it when `slipway worktree remove D<n>` removes the shipped deliverable's worktree. The [configuration page](https://machxi-dev.github.io/slipway/guide/configuration#lane) has an example.

To see where a deliverable's time went, run `slipway report D<n> --times`: how often each command ran for each step and how long it took, beside the time the step took to build. It reads a log that `slipway run` keeps in the repository's git directory, on your machine only, so it has the runs made there, and still has them after the worktree is gone.

## Working through a queue

Scope several deliverables in one sitting, `/slipway:scope D9 D10 D11`, and Slipway can deliver them one after another while you do something else. You hear of one only when it needs you.

**What each may do** is on its plan's `- Autonomy:` line, as you answered at scope:

- `off`: nothing without you.
- `to-ready`: it is built, reviewed and proved, then waits for your `/slipway:ship`.
- `to-merge`: it also ships. It is merged into the default branch, tagged and released with nobody asked, unless there is a reason to stop.

A deliverable that needs another, on its `- Needs:` line, starts once that one has merged.

**To start**, type `/slipway:auto` in a session in the main checkout. It shows the queue, in order, with what each deliverable may spend and why another waits, and starts nothing before you say yes. The run lasts as long as that session. For a run that outlives it, or from `claude -p` or a cloud session, use a terminal in the main checkout:

```sh
slipway auto --dry-run    # what a run would take; changes nothing
slipway auto              # the whole queue
slipway auto D10 --max 1  # only this one
```

`slipway` is on the `PATH` of Claude Code's own shells; in a terminal, give the path of the plugin's `bin/slipway`. A run needs Claude Code 2.1.336 or later. Stop it whenever you like: the same command goes on where it was.

**What stops a deliverable**, while the others go on: a step that is blocked; a finding of the security reviewer; a gate or CI run still red after two fixes; the plan's limits changed by a session; its spend limit; a `lane.setup` or `lane.start` that fails. Before a merge also an open decision, a changed CI workflow, hook or Slipway setting, a changed file no step named, a major release, a migration, or anything only a person can check; commits on your local default branch that are not pushed, without a forge, and a merge queue on it, with one. `slipway lane D<n> --stops` lists those of the plan and its branch that hold now. What proves a deliverable that merges by itself is `slipway run gate`, in a fresh checkout that `lane.setup` prepares, and CI where the plan has it on: no other item of its `## Done when` is run, and none stops it. Put such a check in the gate, or leave that deliverable `to-ready`. A stopped or ready deliverable gets a comment on its pull request with why, what to decide, and how to go on; `auto.notify` in the config sends you the same. CI that is not green on the default branch after a merge ends the whole run.

**What it costs.** Each step is a Claude session of its own, capped at $8, and the ship at $3, at list prices, unless the plan's `- Spend:` line says otherwise. When your plan's usage limit is reached the run waits for a session limit to reset, once for each deliverable, and otherwise ends. With usage credits on, Claude Code goes on past that limit at a real price, and Slipway cannot tell: keep usage credits off, or capped, before you start a run.

A session in a run may use a short list of commands and nobody is asked for more. That is a list and no sandbox: it runs your tests, and a test can run anything. Queue only work you would let run on your machine.

## Requirements

- Claude Code 2.1.323 or later.
- Node.js 20 or later on your `PATH`. Slipway's scripts use only Node's standard library and install nothing.
- Git.

## Install

In the repository you want to use it in, run both commands once. They write two lines to `.claude/settings.json`, which you commit:

```sh
claude plugin marketplace add machxi-dev/slipway --scope project
claude plugin install slipway@slipway --scope project
```

Then, in Claude Code, run `/slipway:init`.

Every other clone of that repository runs the second command once. The committed settings turn the plugin on but do not download it.

Each release is tagged `v<version>`, which you can pin as the marketplace's `ref`. When another plugin depends on a version range of Slipway, Claude Code looks up a second tag on the same commit, `slipway--v<version>`; the ship makes that one itself from 0.6.0 on.

## Developing Slipway

```sh
git worktree add --detach ../slipway-plugin origin/main     # once: the copy of the plugin that Claude Code loads
claude --plugin-dir ../slipway-plugin                       # load it for one session
node --test                                                 # the scripts' tests
claude plugin validate . --strict                           # the manifests and every skill's and agent's frontmatter
bin/slipway run evals                                       # before a release: what the skills make Claude do (paid)
```

`slipway run evals` runs the five cases in `evals/` with `claude plugin eval`: plan commits nothing on the default branch, scope asks its decisions in one message before it writes, build's orchestrator edits nothing itself, a reviewer changes no file, and ship stops once, at the decisions, with a rule for a finding that came back. Each case is three real sessions, so every run is paid model usage; run it by hand before a release, never in CI. Start it from a terminal in the checkout with that checkout's `bin/` first on `PATH`: the cases find `slipway` only there, since Claude Code did not add the plugin's `bin/` in an eval (2.1.358), and another `slipway` on `PATH` would be the CLI they run. It needs macOS, or Linux or WSL2 with `bubblewrap` and `socat` installed, since Claude Code runs these cases only inside its sandbox. Options go after the name, such as `--case "ship-*" --runs 1` for one case once, `--max-cost-usd 10` for a ceiling, or `--trust-plugin` where no terminal can answer the trust question. The report stays in `evals/results/`, which git ignores.

On Linux and WSL2, also move the temporary folder out of `/tmp`. Claude Code's eval sandbox refuses writes there, which reaches the case's own workspace ([anthropics/claude-code#104631](https://github.com/anthropics/claude-code/issues/104631)), so commands fail with `Read-only file system` and the scores mean nothing. Keep the checkout outside your home folder, which the sandbox cannot read:

```sh
mkdir -p ~/.cache/claude-eval-tmp
TMPDIR="$HOME/.cache/claude-eval-tmp" PATH="$PWD/bin:$PATH" bin/slipway run evals
```

Claude Code loads the plugin from a separate worktree of `main`, not from the copy you edit. It treats every file under a `--plugin-dir` path as sensitive and refuses edits to it, so a session that loaded this working copy could not change it. Every lane shares that one worktree, so refresh it only between lanes, when none is open; the next lane then runs on what the last one shipped:

```sh
git fetch origin && git -C ../slipway-plugin checkout --detach origin/main
```

Then start a new session, or run `/reload-plugins` in the one you have.

[docs/design.md](docs/design.md) is the design the first versions build to. Changes are conventional commits on short branches, and CI runs `node --test` and `claude plugin validate . --strict` on every pull request.

## License

[MIT](LICENSE)
