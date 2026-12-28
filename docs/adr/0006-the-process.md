# 0006. The process

- Status: accepted
- Date: 2026-12-26
- Supersedes: [0002](0002-the-process.md)

## Context

[0002](0002-the-process.md) has the operator type every command and stops the ship once for them. [0005](0005-a-lane-runs-alone-only-as-far-as-its-plan-says.md) lets a plan say how far its lane may go without the operator, and left the process as it was until something runs such a lane. [0007](0007-the-slipway-auto-runner.md) is that runner, `slipway auto`, so the process has to say what a lane run alone does differently. The operator agreed to the runner, and to the script being what merges, on 2026-12-26.

## Decision

**What changes.**

- **A seventh command.** `/slipway:auto` shows the queue, the order it would run in and what would stop each lane, and starts `slipway auto` on the operator's yes. The other six are still the operator's to type; for a lane whose plan is `to-ready` or `to-merge`, the runner may type `/slipway:build` and `/slipway:ship` instead.
- **Who opens a lane.** The operator, or the runner for a lane whose `- Autonomy:` line allows it. That line is the operator's yes, given at scope.
- **The ship's one stop.** A ship the operator runs stops once, as in 0002. A ship the runner makes has nothing to stop for: it starts only when `slipway lane D<n> --stops` names no reason, and any reason ends the lane before its ship commit, for the operator to finish with `/slipway:ship`.
- **Who merges.** In a lane run alone, a Claude session prepares the ship commit and ends. The script checks that commit, runs the gate on it, reads CI, and then merges, tags and publishes. No Claude session merges a lane nobody is watching.
- **Two proofs in a lane run alone.** The script runs the gate on the built lane, where a red one can still be fixed forward, and again on the ship commit, whose proof is the one the merge needs. Both run without a model.
- **A fix-forward made with nobody there is reviewed once**, as a step is, since no operator reads it before the merge. One made in a ship the operator runs is not, as in 0002. The one made with nobody there is one commit of its own, plus at most one findings commit for its review, and belongs to no step. Nobody can answer a decision it raises, so it writes no decisions line and reports the decision instead. Amended 2026-12-26 (D10.1): this did not say which commits it makes, or what becomes of a decision.
- **A rule for a finding that came back.** A ship the operator runs may also offer, in its one stop, a rule for a review finding that an earlier lane had too. One the operator takes is written into a record, and accepted, in the ship commit. A ship commit made with `--prepare` offers none. Amended 2026-12-28 (D13.2): this record did not say so, and through 0001 it had records written at scope and accepted at a step's head only.

**What stands as written in 0002**, and through it in 0001: a step's commits; branch-first; one gate at a ship the operator runs; the process template following this record; a lane as a branch, a worktree and a draft pull request; records and where their rules live; plans; how a step is built and proved; one review per step, never by its builder; the narrative in commits and the state in the decisions file; whose a decision is; CI per lane; budgets; the evidence comment, the merge commit, the tag, and removing the branch and the worktree. The rule lines still leave what the guard enforces to [0004](0004-the-guard-fails-closed-and-holds-the-read-only-agents-to-the.md)'s Guard line.

## Consequences

- A lane without an `Autonomy:` line runs exactly as before.
- The process template that `init` writes gains the Autonomy rule in its own text, since a new repository has no record 0005. A repository already on the plugin takes this record by superseding its own process record at a lane boundary.
- What merges alone has been read by one reviewer in a fresh context and by scripts, not by a person. The operator chooses that for each lane, and `to-ready` is what scope recommends.
- A lane run alone waits for the gate twice.

## Alternatives

- The ship session merges, as it does with the operator present: declined by the operator, since then nothing independent checks what it did.
- One gate, on the ship commit only: declined, since a failure there would have to be fixed after the version is taken.
- No review for a fix-forward, as today: declined for a lane run alone, since the fix would merge unread.

## Rules

- **Commands.** Run the repository's commands as `slipway run <name>` with the names in `slipway.config.json`, never by their tool's own name; a cached result is a proof, and nothing bypasses the cache. (with: 0002)
- **Records.** Amend a record in place only while a plan naming it in `- Records:` is `in progress`; otherwise supersede it, and carry the parent's surviving rule lines into the successor's `## Rules`. (with: 0002)
- **Digests.** A digest is generated: change the record's `## Rules` and run `slipway digest`. (with: 0002)
- **Decisions.** A decision is the operator's when overturning it later would take a migration, a change a client already consumes, a weaker security behaviour or a new runtime dependency. Scope asks them in one batch; a step takes one the plan did not settle provisionally, writes its line in the decisions file, and goes on. (with: 0002)
- **Review.** A step is reviewed once, in a fresh context, by a reviewer that did not build it; confirmed findings go back to the builder, and there is no second round. In a lane `slipway auto` runs, so is a fix-forward. (with: 0002)
- **Commits.** A step is one commit on the lane branch whose body has `Built:`, `Step check:`, `Review:`, `Flakes:` and `Time:`, plus at most one `fix(<scope>): D<n>.<k> review findings` commit for its review's confirmed findings. (with: 0002)
- **Branch-first.** Plan and scope commit on a lane branch; only the ship's merge reaches the default branch. (with: 0002)
- **Ship.** A lane closes with `/slipway:ship`, not with Claude Code's own `/ship`; nothing merges to the default branch before it. Its proof is `slipway run gate` on the ship commit, with CI where the lane's `CI:` asks. In a lane `slipway auto` runs, the session only prepares the ship commit, and the script proves and merges it. (with: 0002)
