# 0009. A lane's environment, and CI by flag

- Status: accepted
- Date: 2026-12-27
- Supersedes: none

## Context

A repository can already share the operator's running services with its lanes: `lane.copy` brings an `.env`, and `lane.setup` can make a database for the lane on a server that is already up. But `lane.setup` runs once, when the worktree is made. After a restart of the machine nothing starts the services again, and when the lane has shipped nothing removes its database or stops its application.

CI is a repository's default and a line in each plan. Scope asks for it every time, also where the answer is always the same, and changing it later means editing the plan by hand.

The operator asked on 2026-12-27 for CI to be set per project or by a flag per deliverable, and for lanes to use what already runs on the machine.

## Decision

**The environment.** Two more commands beside `lane.setup`, each optional, run from the lane's checkout through the platform's shell with the same `SLIPWAY_*` variables. Amended 2026-12-28 (D14.2): that is the lane's worktree, or for `lane.start` also another checkout that has the lane's branch, such as a cloud session's clone. The operator's own commands read both from the config in that checkout, whose scripts they call; `slipway auto` reads both from the default branch's config, as it does every other ([0007](0007-the-slipway-auto-runner.md)).

- `lane.start` makes sure that what the lane needs is running. It runs before each build and each ship, by `slipway worktree start [D<n>]`, and in `slipway auto` before a lane's sessions and its gate. It must be safe to run again, and must return, leaving what it started in the background. An exit code other than zero stops the build or ship before any agent starts. Amended 2026-12-28 (D14.3): in `slipway auto` it stops the lane, and so does a `lane.start` that changes files git shows, has git look away from one, or commits, since the gate would prove another tree than the commit's. The runner runs it only once the default branch, whose config names it, is merged into the lane, since a lane scoped earlier may not have the scripts it calls. A session before that, one that resolves the merge's conflicts or goes on with what the last one left, has what its skill starts: a session of that run does as its skill says, and so runs `slipway worktree start` too, by the config in its checkout, as it may run any command there. A ship that goes on after its merge starts nothing, since its teardown may have run.
- `lane.teardown` removes what belongs to this lane alone. `slipway worktree remove D<n>` runs it after every check that would refuse the removal and before the folder goes, so that a process it stops no longer holds the folder. When it fails, nothing is removed, and the same command goes on later. Amended 2026-12-28 (D14.2): a lane counts as shipped when its plan on the default branch says so, or when `slipway auto` has seen its merge; and the teardown is refused where `lane.branch` reads another lane's number from the branch's name, since `SLIPWAY_LANE` would name that lane's data.

**What is shared.** Services may be shared between lanes: a container engine, a database server, a cache. Data is not: each lane has its own database or schema, named from `SLIPWAY_LANE`. The application under test runs from the lane's own worktree, never from the operator's checkout, whose code is another. It may stay up between steps; the gate starts its own. These are the repository's commands to keep, since the plugin knows nothing of databases or servers.

**CI.** The plan's `- CI:` line stays the one place that says a lane's value.

- `/slipway:build` and `/slipway:ship` take `--ci on|at-ship|off`, which writes that line through `slipway lane D<n> --ci <value>`, committed on the lane branch before anything else. The flag is the operator's: no session of `slipway auto` uses it, and `--prepare` refuses it.
- `ci.ask`, `true` by default. With `false`, scope takes `ci.default` without asking, and says so in its one message.

## Consequences

- A lane goes on after a restart of the machine without a step that fails first.
- A teardown can delete data. It names what to delete from `SLIPWAY_LANE`, and the documentation shows it so.
- The checkout that `slipway auto` makes for a gate on the ship commit runs `lane.setup` with the lane's own `SLIPWAY_LANE`, as before; it runs neither of the new commands, and removing it tears nothing down.
- A version before this one refuses the new keys as unknown, so a repository adds them once everyone has updated.
- `off` leaves the local gate as the lane's one proof. A forge that requires a status check still blocks such a merge.

## Alternatives

- Built-in support for Docker or for a database: declined, since the plugin runs no tool by name (design §3.3).
- Testing against the application the operator has running: declined, since a lane would then be proved on code that is not its own.
- A flag for one run that leaves the plan as it is: declined, since a resumed session and `slipway auto` would read another value.
- `lane.setup` before each build: declined, since setups that exist are written to run once.

## Rules

- **Lane environment.** `lane.start` runs before each build and ship and may run again; `lane.teardown` runs only where a shipped lane's worktree is removed, after every check that refuses the removal, and a failure there removes nothing. The plugin names no service, port or database. (areas: scripts, skills)
- **CI value.** A lane's CI value is read from its plan's `- CI:` line and nowhere else; a flag writes that line. (with: 0006)
