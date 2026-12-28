# 0008. What counts as a step check's proof

- Status: accepted
- Date: 2026-12-27
- Supersedes: none

## Context

The plugin's half of the step check records the tree a green run proved and hands the next run the paths changed since (design §3.3, §14). Two real lanes were read on 2026-12-27, and building took most of their time. The record is used less than it could be, and in one case it is wrong:

- With no path changed, the whole command still runs.
- A repository may name one command for both `check` and `step-check`, as `init` does by default. A builder then ends a green `check` by running the same command on the same files.
- `slipway run step-check one.test` hands the command an argument, so the command may prove less than the tree. The runner records the whole tree all the same, and the next step check is told that nothing changed.

A record that lets a run be skipped has to be right about what was proved. The operator agreed to the changes, and to the documents setting as an opt-in, on 2026-12-27.

## Decision

- **What records.** A green `step-check` run with no extra argument records its tree. So does a green `check` with no extra argument, when `commands.check` and `commands.step-check` are the same text. A run with an extra argument, or with `--base`, records nothing. As before, the tree is the one from before the run, and a red run records nothing. Amended 2026-12-27 (D12.2). Where the command waits for the lock, that tree is read once the lock is held.
- **What takes a record away.** Amended 2026-12-27 (D12.2). A red run on the recorded tree, of `step-check`, with `--base` too, or of a `check` with the same command text: what failed is not proved, so the next step check runs. A red run with another argument leaves the record, and so does a red one on another tree. Amended 2026-12-27 (D12). Save where every path that differs between that tree and the recorded one matches `proof.documents`: the command does not read those, so it failed on what the record calls proved, and the record goes. A red `docs-check` run in the command's place leaves the record.
- **What is skipped.** `slipway run step-check`, with no argument and no path changed since a usable record, runs nothing, says which run proved the tree and when, and exits 0.
- **What always runs.** `check`, `gate`, and `step-check --base <ref>`. They are the way to run again after a change the tree does not show, such as an ignored `.env` or an installed package. There is no flag that forces a run.
- **Documents.** `proof.documents` in `slipway.config.json` is a list of globs, empty by default. When every changed path matches one, `step-check` runs `slipway docs-check` in the place of the command, and a green one records the tree. By listing a path the repository says that its step check does not read it. Amended 2026-12-27 (D12). This needs a usable record: docs-check proves the change to the documents, and the rest of the tree only where the command has proved it here. With no usable record, or after a red run dropped it, the command itself runs.

## Consequences

- A builder that ends on a green `check` pays nothing for the step check where the two are one command.
- A command that behaves differently by `SLIPWAY_COMMAND` must not be given to both names as the same text.
- A repository whose tests read its documents lists only the folders they do not read, or none.
- A version before this one refuses the `proof` key as unknown, so a repository adds it once everyone has updated.
- The gate is not skipped by this record: the ship's proof stays a run of the whole gate on the ship commit.

## Alternatives

- A `--force` flag: declined, since "nothing bypasses the cache" would then need an exception, and `check` already runs every time.
- The documents setting on by default: declined, since some repositories test their documents, this one among them.
- Recording a run that had arguments for the paths they name: declined, since the plugin cannot know what an argument means to the command.

## Rules

- **Proof.** Only a green `step-check` without arguments, or a green `check` of the same command text without arguments, records a tree as proved; a red run of either command on that tree, or on one that differs from it only in `proof.documents`, takes the record away. When every path changed since such a record matches `proof.documents`, a green `slipway docs-check` stands in for the `step-check` command and records the tree; with no usable record the command runs. A step check is skipped only when no path changed since such a record. Nothing skips `check` or `gate`. (with: 0006) (areas: scripts)
