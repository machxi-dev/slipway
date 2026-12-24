# 0004. The guard fails closed, and holds the read-only agents to their commands

- Status: accepted
- Date: 2026-12-24
- Supersedes: [0003](0003-hooks-enforce-the-process-s-never-rules.md)

## Context

[0003](0003-hooks-enforce-the-process-s-never-rules.md) put the process's never rules in a `PreToolUse` hook and let the hook fail open: on any error of its own it prints nothing and the call goes on. A review of v0.5.0 against Claude Code's docs (2026-12-23) found that this works against rules that allow no exception. The docs say a policy hook with a wrong path or a crashing script lets everything through, and that a timed-out one does too, unless the hook sets `onFailure: "block"`.

The review also ran the guard against ordinary commands that break the same rules. A `git cherry-pick`, `git revert` or `git merge` on the default branch went through, and so did `git push origin <lane>:<default>` and a `sed -i` on a digest. And the reviewers and the gate runner keep Bash while only prose tells them to change nothing, although a plugin's hooks run inside its subagents and are told which agent is calling.

## Decision

- **The guard fails closed.** Its handler sets `onFailure: "block"` and a timeout of ten seconds. A guard that cannot start, crashes or hangs blocks the call with a visible error. Outside a Slipway repository, and where the config cannot be read, the script itself still prints nothing and exits 0; an error after it knows the repository is Slipway's exits non-zero.
- **That reaches every repository where the plugin is enabled.** With `node` missing, nothing can tell a Slipway repository from another, so the call is blocked in both. The operator accepted this on 2026-12-24.
- **It refuses the plain commands that break a rule it already holds**, from the Bash and PowerShell tools:
  - on the default branch, a `cherry-pick`, `revert`, `am`, `merge` or `pull` that can create a commit. One with `--ff-only` goes through, and so does one that only ends an operation, such as `--abort`. Amended 2026-12-24 (D8.2): so does one that creates no commit, as `cherry-pick --no-commit` or `merge --squash`, since the commit after it is refused;
  - a `push` whose destination is the default branch, from any checkout. Amended 2026-12-24 (D8.2): `--all`, `--mirror`, a wildcard, a deletion, and a push with no refspec that reaches it are such pushes; a tag and a `--dry-run` are not.
  Under `forge: none` the ship's own local merge, `git merge --no-ff` of a lane branch, and its push of the default branch go through.
- **It holds the read-only agents to their commands**, by the hook input's `agent_type`. `slipway:code-reviewer`, `slipway:adr-reviewer` and `slipway:security-reviewer` run `git show`, `git diff`, `git log` and `git status`, and nothing else. `slipway:gate-runner` runs `slipway run <name>` and `git status`, and nothing else. A redirection to a file is refused for all four. Amended 2026-12-24 (D8.2): so are a command substitution, a git option that writes a file (`--output`) and one that sets configuration (`-c`), which would each pass under a listed command's name; the null device is not a file.
- **`init` writes a deny rule for the digests**, `Edit(/<digests>/**)`, in the settings fragment. Claude Code applies it to Edit and Write, and to the redirections and file commands it can read in a shell command. `slipway digest` still writes the files, since it is a process of its own. Amended 2026-12-24 (D8.2): not in Claude Code's sandbox, which applies an `Edit` deny rule to every sandboxed command; a repository that turns the sandbox on lists `slipway digest *` in `sandbox.excludedCommands`. `init` writes no rule, and says so, where the digests' folder also holds the records, the plans or the specs. The guard keeps its own check, so a repository set up earlier stays covered.
- **One handler, with no `if` filter.** The agents' limits need the guard to see each shell call.

What stands as written in 0003: the hook refuses and never asks; no config key turns it off; it refuses a force-push of a lane branch, a commit on the default branch and an Edit or Write to a digest; and it changes nothing of Claude Code's own.

## Consequences

- A broken guard is noticed on the first call instead of never. Until it is fixed, Claude can run no shell command and edit no file there; the operator's own terminal is not affected.
- A reviewer cannot change the tree it reviews through a command the guard reads.
- The guard still reads shell text. `bash -c "…"` and a flag held in a variable go through for the main session, and the rule line covers them. For the four read-only agents they are refused, because only the listed commands pass.
- A repository whose operator lets Claude push the default branch by hand can no longer do so under Slipway.

## Alternatives

- Stay fail open and only widen the refusals: declined, since a guard that stops silently is the gap itself.
- Block only on the script's own errors, not on a missing `node` or a timeout: declined, since it leaves those two open.
- `if` filters, so that `node` starts only for git commands: declined, since the agents' limits need every call.
- Deny rules for the git cases: declined, as in 0003. They cannot tell a lane branch from another, nor which branch is checked out.

## Rules

- **Guard.** A lane branch is never force-pushed, nothing reaches the default branch but the ship's merge, a digest is never edited by hand, and a reviewer or the gate runner runs only its listed commands; a refusal from Slipway's hook names one of these: take the way it gives instead of reaching the same result another way. A hook that fails blocks the call: report it, and do not work around it. (with: 0003)
