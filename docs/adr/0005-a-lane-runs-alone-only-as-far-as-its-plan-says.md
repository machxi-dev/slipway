# 0005. A lane runs alone only as far as its plan says

- Status: accepted
- Date: 2026-12-26
- Supersedes: none

## Context

The operator wants Slipway to deliver several scoped deliverables one after another and to be told only when a lane needs them (design agreed 2026-12-25). Today nothing in a plan says whether a lane may go on without the operator, how far, or after which other lanes. A runner would have to guess, or Claude would have to judge its own work.

The lanes shipped so far show where that goes wrong: in D3 and D4 the operator overturned choices a lane had left open for the ship. Amended 2026-12-26 (D9.1): this said every one was overturned; one of D3's was ratified.

## Decision

- **The plan carries the contract**, in its header, written at scope from the operator's answers:

  ```
  - Autonomy: off | to-ready | to-merge
  - Needs: none | D9, D11
  - Spend: $8 per step, $3 for the ship
  ```

  - `off`: the operator starts every command, as before. A plan with no `Autonomy:` line is `off`.
  - `to-ready`: the lane is built, reviewed and proved alone, then waits for `/slipway:ship`. It stops before the ship commit, so it takes no version number. Scope recommends this one.
  - `to-merge`: the same, then ships, unless a reason to stop holds.
  - `Needs:` names the lanes that must have merged first. No line means none.
  - `Spend:` is written only where the operator changed the default, eight US dollars per step and three for the ship, at list prices. Amended 2026-12-26 (D9 ship): eight per step, not three, since finishing one step of D9 and building another cost more than seven dollars.
- **A script decides the reasons to stop, not Claude.** For a `to-merge` lane any of these stops it before the merge:
  - a decision line is open, since a lane never ratifies its own;
  - the plan's `## Done when` has an item only a person can do, which starts with `By hand`;
  - `- Release: major`, or `- Migrations: yes`. Amended 2026-12-26 (D9.1): any `Migrations:` value but a plain `no` or `none` is read as a yes;
  - a changed file lies outside the paths its plan names, the lane's own documents aside;
  - a changed file is one that proves or limits the lane: the Slipway config and byte budgets, the CI workflows, hooks, and Claude Code's settings;
  - a changed file matches one of the repository's own `auto.stopPaths`;
  - a lane in `Needs:` that no ledger row, plan or shipped row names, or needs that go in a circle, since neither ever merges. Amended 2026-12-26 (D9.2): this list said nothing of needs;
  - what the script cannot read: a contract line, a decision line, or the files the lane changes. An `Autonomy:` that cannot be read may have been meant as `to-merge`, so its lane is refused as a `to-merge` one is. Amended 2026-12-26 (D9.2): this list did not say so.

  A `to-ready` lane stops before its merge anyway, so there the same reasons are reported.
- **The check is read on the built lane, before the ship commit.** What the ship commit itself writes, such as the version file, is not judged by it: read after that commit, the check names those files as outside the plan's paths. Amended 2026-12-26 (D9.2): this record did not say when.
- **A needed lane that is known and has not merged is a matter of order, not a reason to stop.** The runner checks for itself that every lane in `Needs:` has merged, which is when `SHIPPED.md` on the default branch lists it. The stop check only warns of one that waits for the operator, so its exit code 0 does not prove that the needs have merged. Amended 2026-12-26 (D9.2): this record did not say so.
- **What only a run can show is the runner's to stop on**: a blocked step, a finding of the security reviewer, a failure that survives two fixes, red CI, a spend or plan limit. This record names them; the runner's own record settles how.
- **A lane bound to stop is refused at scope.** `slipway docs-check` refuses an open plan that is `to-merge` while its own text already holds a reason to stop.
- **`auto.stopPaths` adds and never removes.** It is a list of globs in `slipway.config.json`. The fixed paths cannot be taken out by it.
- **The queue is the scoped lanes left closed.** Each is a plan on its own pushed lane branch. There is no queue file.

The process a lane follows is [0006](0006-the-process.md)'s, which says what a lane run alone does differently; the runner is [0007](0007-the-slipway-auto-runner.md)'s. A lane that is `off` is still built and shipped by the operator, with the one stop at its ship. Amended 2026-12-26 (D10.1): this said that 0002 stands as written, and that the operator ships every lane until a runner exists.

## Consequences

- Several deliverables can be scoped in one sitting, and what depends on what is written down, before a runner exists.
- Scope asks two more questions for each lane, `Autonomy:` and `Needs:`. Amended 2026-12-26 (D9.3): this said one.
- A repository that sets `auto` needs the version that knows the key, since an older one refuses an unknown key.
- `By hand` at the start of a definition-of-done item now has a meaning a script reads.
- The runner and the record that supersedes 0002 are 0007 and 0006. Amended 2026-12-26 (D10.1): this named both as owed.

## Alternatives

- One setting for the whole repository: declined, since the operator chooses for each lane at scope.
- Claude judges whether a lane may merge: declined, since the operator has overturned such picks.
- Letting a repository remove a fixed stop path: declined, since a lane could then change what proves it.
- A queue file: declined, since it would repeat what the plans say and be a file every lane edits.

## Rules

- **Autonomy.** A lane goes on without the operator only as far as its plan's `- Autonomy:` line says, `off` where there is none. Only the operator raises it, and no lane marks its own open decision lines. `slipway lane D<n> --stops` names the reasons a lane must stop before its merge; take none of them away to get past it.
