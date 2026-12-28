# Changelog

All notable changes to Slipway are recorded here. Versions follow [semver](https://semver.org); the version in `.claude-plugin/plugin.json` is what consumers pin.

## Unreleased

### Added

- `--ci on|at-ship|off` on `/slipway:build` and `/slipway:ship` sets when CI runs for one lane: it writes the plan's `- CI:` line and commits the plan before anything else. `slipway lane D<n> --ci <value>` is the command behind it, which writes the line in the lane's checkout and commits nothing; it refuses a plan with another change that is not committed. `--prepare` refuses the flag (record 0009, §4.6).
- `ci.ask` in `slipway.config.json`, `true` by default. With `false`, `/slipway:scope` takes `ci.default` for each lane without asking, and names it in its one message. A config that sets it needs this version: 0.9 refuses the key as unknown (record 0009, §4.6).
- `lane.start` in `slipway.config.json`, a command that makes sure what a lane needs is running, and `slipway worktree start [D<n>]`, which runs it in the lane's checkout and exits with its code. It makes no worktree, and does nothing where the config names no such command (record 0009, §3.3, §14).
- `lane.teardown` in `slipway.config.json`, a command that removes what belongs to one lane, such as its database. `slipway worktree remove D<n>` runs it in the worktree once nothing refuses the removal and before the folder goes; when it fails, nothing is removed and the same command goes on later. A config that sets either key needs this version: 0.9 refuses them as unknown (record 0009, §3.3, §14).
- `/slipway:build` and `/slipway:ship` run `slipway worktree start` once they are in the lane's checkout and before any agent; when `lane.start` fails they report the command and its exit code, and stop. A ship resumed after its merge does not run it. `slipway auto` runs it, by the default branch's config, once that branch is merged into the lane and again before each gate, and stops the lane when it fails, commits or changes a file git shows. A `lane.teardown` that fails after a merge leaves the worktree and the branch, and the run's summary says so (record 0009, §4.2, §4.4, §4.5).
- The site's configuration page shows lanes that share a running database server, each with a database of its own.

### Changed

- `slipway worktree remove D<n>` looks for everything that refuses the removal before it removes anything. It now also refuses a lane with a commit, here or on origin, that did not merge, where a pushed branch went whether it had merged or not; for a squash it asks the forge which commit it merged. And it refuses a worktree on another branch or on none, and a lane whose copy on origin cannot be read. With a `lane.teardown` the lane's plan on the default branch also has to say `shipped` (§14).
- The pull request that `slipway forge pr-open` opens no longer states the lane's CI value, which can now change after it; the plan it names has it (§4.6).

### Fixed

- `slipway auto` reads a plan's `- CI:` line as `docs-check` does, by its first word: `- CI: at-ship (a note)` ran with `ci.default`. A lane whose line is missing or has another word is now stopped with that reason, not run with the default (record 0009, §4.6).
- `slipway worktree remove D<n>` finishes for a worktree whose folder was deleted by hand, which git still listed and so kept the branch (§14).

## 0.9.1 — 2026-12-28

### Changed

- A step's builder runs the step check and the tests the step's `Done when:` names. It runs another test only when it can name the changed code that test covers, and says so under `Step check:`; after findings, of those other tests, only the ones the fixes reach. `/slipway:scope` keeps a command the gate runs whole, such as the full browser suite, out of a step's done-when (§4.4).
- With `CI: on`, a builder that started while the last CI run was still going reads that run once more before it commits, without waiting, and fixes a red one forward first. The subject of a CI fix names the step, `fix(<scope>): D<n>.<k> CI — <what>`, so a review still owed after an interruption covers it (§4.4).
- Reviewers that `/slipway:build` launches together are told which others run and what they cover: records, security, or correctness and tests. Each leaves a finding in another's part to that one, unless it breaks something the other would not look for, so three reviewers no longer spend their five findings on the same thing (§4.4).
- `/slipway:ship` offers a rule for a finding that came back. When a review of this lane confirmed a finding of the same kind as one in an earlier lane, and no rule covers it, the one message with your decisions also holds a rule line, which you take, change or decline. One you take is written into a record in the ship commit, so its digest gives it to every later builder. `--prepare` offers none (record 0006, §4.5).

## 0.9.0 — 2026-12-28

### Added

- `proof.documents` in `slipway.config.json`: globs for files the step check does not read, none by default. When every path changed since the tree last proved green in the worktree matches one, `slipway run step-check` runs `slipway docs-check` in place of the command; with no such tree the command runs. A config that sets it needs this version: 0.8 refuses the key as unknown (record 0008, §14).
- Every `slipway run` is logged on this machine, in the git common directory: the command, the commit, how long it waited for the lock, how long it ran and how it ended. `slipway report D<n> --times` totals it for each step of a lane, beside the building time the steps' commits give, also after the lane's worktree is removed. The command's arguments are kept, without the secrets that can be told by name (§14).
- `slipway run --last-green gate` runs nothing: it prints when the gate was green on the commit checked out, with a clean tree, and exits 0, or exits 1 where there is no such run. In a `to-merge` lane it always exits 1, since a session nobody watched makes that lane's ship commit and could write to the log (§14).

### Changed

- `/slipway:ship` asks for that green gate before it runs one, so a ship that was cut off does not prove the same commit twice, and its comment holds the lane's times (§4.5).
- `slipway run step-check` runs nothing when no path has changed since the tree was proved green, and says which run proved it and when. A green `slipway run check` without arguments counts too, where `check` and `step-check` are the same command. When either then fails on that same tree, or on one that differs from it only in `proof.documents`, the next step check runs the command. `check`, `gate` and `step-check --base <ref>` always run (record 0008, §14).
- Slipway's own test suite takes less time: the tests of `slipway auto` are split by subject into files that run side by side, with no test dropped or changed in what it asserts.

### Fixed

- A step check with an extra argument or `--base` no longer records the whole tree as proved. It did, so the next one was told that nothing had changed. A record an earlier version wrote is ignored, so the first step check after the update runs against the merge base (record 0008, §14).
- A step check that waited for the lock gets the paths changed until it holds the lock, and records that tree. It used the tree from before the wait (§14).
- The tests of `slipway auto` that kill a runner wait, within a bound, until its session has ended too, so the next run no longer finds the runner's lock held for a moment.

## 0.8.0 — 2026-12-27

### Added

- `/slipway:build D<n> --fix <file>` makes one fix-forward from the file's text and builds no step: one commit, `fix(<scope>): D<n> auto — <what>`, one review, and one comment that begins `D<n> fix reviewed:`. The file may also ask for a merge of the default branch whose conflicts need reading (record 0006, §4.4).
- `/slipway:ship D<n> --prepare` makes and pushes the ship commit and stops there: it asks nothing and runs no gate, merge or tag. A reason `slipway lane D<n> --stops` names, a step not built or not reviewed, or anything else it would ask ends it before that commit, with the reason (record 0006, §4.5).
- `slipway forge comments --mine` prints only the comments the signed-in account wrote. `/slipway:build` and `/slipway:ship` read the reviews with it, so nobody else's comment can make an owed review look done; a step reviewed from another account may be reviewed again (§4.4).
- `auto.allow` in `slipway.config.json`: commands, such as `pnpm` or `gh api`, that a session started by `slipway auto` may run with any arguments. An entry that names a shell, everything, a merge, a tag or marking ready, or that opens those as `gh pr` does, is refused. `auto.notify`: one command that gets a notice's text on standard input, with `SLIPWAY_EVENT`, `SLIPWAY_LANE` and `SLIPWAY_URL` in its environment. A config that sets either needs this version: 0.7 refuses the keys as unknown (record 0007, §4.2).
- `slipway auto [D<n> ...] [--max <lanes>] --dry-run` prints the queue, the lanes on origin that are `to-ready` or `to-merge`: the order a run would take them in, what each has left to spend, and why another waits or is stopped. It changes nothing (record 0007, §4.2).
- `slipway auto [D<n> ...] [--max <lanes>]` works through that queue: it makes a lane's worktree and opens it, merges the default branch in, builds each step in a headless Claude session of its own, runs the gate, waits for CI where the lane has it on, and comments on the pull request when the lane is ready or stopped, with why and the command that goes on. A step that is blocked or not reviewed, a finding of the security reviewer, a change to the plan's contract or a closed decision line, a gate or CI run still red after two fixes, and the spend limit each stop a lane; the next one goes on. A lane stopped for a security finding goes on only when it is named. The same command goes on after a run that was cut off (record 0007, §4.2).
- `slipway auto` ships a `to-merge` lane that has no reason to stop: a session makes the ship commit, and the script checks that it holds the ship's files and nothing else, proves it with CI and the gate, run in a fresh checkout of that commit with `lane.copy` and `lane.setup`, merges that exact commit, tags it, publishes its GitHub Release, removes the worktree and the branch, and reads CI on the default branch. A default branch that moved is merged in and the gate runs again. Whatever is red or refused stops the lane; CI not green after a merge ends the run. A run cut off after a merge is finished by the next (record 0007, §4.2).
- `/slipway:auto [D<n> ...] [--max <lanes>]` shows the queue and starts `slipway auto` in the session's background once the operator says yes, then reports how it ended. Where a session cannot hold the run it gives the command for a terminal (§4.1).
- `slipway forge merge --sha <sha>` merges that commit of the branch and no later one; under `forge: none` it refuses a default branch with commits that are not on origin, or that is not in that commit (§4.2).

### Changed

- The process template says what a lane run alone does differently: how far its plan lets it go, that its fix-forwards are reviewed once, and that a script, not a Claude session, proves and merges it. A repository already on the plugin takes this by superseding its own process record at a lane boundary (record 0006, §5.1).
- The first line of a step's review comment ends in `; security: <m>`, the security reviewer's confirmed findings, when that reviewer ran, and the findings commit names each finding's reviewer (§4.4).

### Fixed

- Under `merge: squash`, `slipway forge merge` leaves `[skip ci]` and marks like it out of the message. The squash carried them from the lane's commits, so no CI ran on the default branch (§4.2).
- Under `forge: none`, `slipway forge merge` takes its merge back when origin refuses the push. The merge stayed on the local default branch, which then could not be brought up to origin (§4.5).
- `/slipway:build` runs a review that is still owed when every step is built. It stopped first, so a last step interrupted before its review was never reviewed (§4.4).

## 0.7.0 — 2026-12-26

### Added

- A plan's header says how far its lane may go without the operator, `- Autonomy: off | to-ready | to-merge`, which lanes must have merged first, `- Needs: none | D9, D11`, and, where the default of $8 per step and $3 for the ship was changed, `- Spend:`. A plan without the lines is `off` and needs nothing. `slipway docs-check` refuses a value it does not know, one of the lines standing twice, a lane that needs itself, and a `to-merge` plan that is bound to stop: a major release, a `Migrations:` line that does not say `no`, a `By hand` item, or a step's path that is a stop path. Nothing runs a lane alone yet (record 0005, §4.2, §14).
- `auto.stopPaths` in `slipway.config.json`: globs a repository adds to the fixed stop paths, which are the Slipway config and budgets, the CI workflows and actions, hooks and Claude Code's settings. A config that sets it needs this version: 0.6 refuses the key as unknown (§4.2).
- `slipway lane D<n> --stops` names each reason a lane must stop before its merge: what its plan's text shows, an open decision line, a changed file on a stop path or that no step's `Paths:` names, and a lane in `Needs:` that nothing names or that needs this one back. It exits 1 when the lane is `to-merge`, or its `Autonomy:` cannot be read, and it has a reason; what cannot be read is one. It is read before the ship commit, and 0 does not prove that the needed lanes have merged. It warns of a needed lane that waits for the operator and, before anything is built, of a glob that may reach a stop path (§4.2).

- `/slipway:scope D10 D11` scopes several deliverables in one sitting: it asks the decisions of all of them in one message, cuts every lane's branch before it writes a plan, and leaves the lanes closed as a queue, which nothing works through alone yet; `/slipway:scope D<n>` opens one. A session that was given one branch scopes one deliverable (§4.2).

### Changed

- `/slipway:scope` asks two more questions for each lane, `Autonomy:`, recommending `to-ready`, and `Needs:`, and states the spend limit. It runs `slipway lane D<n> --stops` on each plan and puts every reason to the operator, with its way out, before it commits (§4.2).
- `/slipway:scope` cuts the branch of a later row of a plan batch from the commit that planned it, not from the tip of the first row's branch, which may hold that lane's plan, and gives a new record a number that no lane branch on the remote holds (§4.2).
- `slipway lane D<n> --overlap` also compares with lanes that are scoped and not yet open, and by path: it names the globs two plans share. A pair where one needs the other is not reported. A `Migrations:` value other than a plain `no` or `none` counts as adding migrations, where only `yes` did (§4.2).

## 0.6.0 — 2026-12-25

### Added

- `slipway tag`, and so `/slipway:ship`, tags a plugin repository's release a second time on the same commit, `<plugin name>--v<version>`, the name Claude Code resolves a plugin dependency's version range against. It applies where there is a `release` block and a `.claude-plugin/plugin.json`, unless that file holds another version than the released one; both names are checked, here and on origin, before either is made, origin takes both or neither, a refused push leaves no tag behind, and the command prints one line per tag, the release tag first. The `release.tag` tag and its GitHub Release stay as they are. A tag ruleset on the forge must cover the new name too (§4.5 step 8, §13.3).
- An eval suite for Slipway itself, `evals/`, run with `slipway run evals`: five cases for `claude plugin eval` on what the plan, scope, build and ship skills and a reviewer make Claude do. Each run is paid model usage, so it is run by hand before a release, never in the gate or CI (§13.2).

### Changed

- One session goes from `/slipway:plan` to `/slipway:ship`: `/slipway:scope` moves it into the lane's worktree with `EnterWorktree`, `/slipway:build` and `/slipway:ship` enter it when run from elsewhere with `D<n>`, and `/slipway:ship` leaves it with `ExitWorktree` before removing it, or before the local merge under `forge: none`, which it runs as `slipway forge merge --branch <lane branch>`; `/slipway:plan` leaves a lane's worktree before it cuts a branch. Claude Code may ask once when entering. Without the tool, or on a refusal, the operator starts a session in the worktree, as before; no skill or agent tells Claude to `cd` there any more (§4.2, §4.5).
- `/slipway:build` starts each agent, ends its turn and goes on from the completion notice, never starting a builder while one is running, and `/slipway:ship` does the same for its gate runner and fix-forwards. The build orchestrator runs on the session's model and effort, not on `sonnet` at medium, since a skill's own setting holds for one turn only. Under `claude -p`, set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` to `0` for steps longer than ten minutes (§4.4, §6).
- A guard that cannot run now blocks: when the `PreToolUse` hook cannot start, crashes or takes more than ten seconds, the tool call is refused with a visible error, where it used to go through. This holds in every repository where the plugin is enabled, so `node` must be on the `PATH` Claude Code starts with. Outside a Slipway repository a guard that runs still does nothing (record 0004, §14).
- The guard also refuses a push that reaches the default branch, in any form, from any checkout, and, on the default branch, a `cherry-pick`, `revert`, `am`, `merge` or `pull` that can create a commit; `--ff-only` from the default branch as a remote has it and `--abort` go through, and so do the ship's local merge and push under `forge: none`. The three reviewers can run only `git show`, `git diff`, `git log` and `git status`, and the gate runner only `slipway run <name>` and `git status`, none of them with a redirection to a file or text the shell fills in (record 0004, §14).
- `slipway init` adds `Edit(/<digests>/**)` to `permissions.deny` in `.claude/settings.json`. A repository set up earlier gains it by running `init` again, or stays covered by the guard for Edit and Write. With Claude Code's sandbox on, list `slipway digest *` in `sandbox.excludedCommands` (§14).
- The gate runner starts without the `CLAUDE.md` files (`omitClaudeMd: true`), since its prompt holds all it needs (§6).
- Slipway's version is in `.claude-plugin/plugin.json` alone; its marketplace entry no longer repeats it (§13.3).

### Fixed

- `/slipway:scope` and the `adr-author` agent read how a record is written from `skills/adr/writing-a-record.md`, instead of being sent to `/slipway:adr`, a skill Claude cannot load itself (§4.1).

## 0.5.0 — 2026-12-21

### Added

- A `PreToolUse` hook, the guard, that refuses in a Slipway repository a force-push of a lane branch, a `git commit` on the default branch, from the Bash or PowerShell tool, and an Edit or Write to a file `slipway digest` writes, with a reason naming the rule and the way that is allowed. It never asks, has no switch, and outside a Slipway repository or on an error of its own lets the call through. Record 0002's rule lines drop the clauses the guard now enforces (record 0003, §14).
- `slipway report` warns, one line per part, when the step's text, the procedure or the process rules pass their share of the 40 KB target (4, 4 and 8 KB), and one line per path-scoped rule file past an area's 12 KB, naming the part or file, its bytes and its share; `--check` still fails only past 40 KB. After the total it lists the user's own `~/.claude/CLAUDE.md` with its imports, the `~/.claude/rules` without `paths:` with theirs and the imports of those with `paths:`, with their bytes and outside the total, and names what it cannot measure, Claude Code's own prompt and tools, MCP tools, other plugins' skills and auto memory, with `/context all` to see them (§7).

## 0.4.1 — 2026-12-07

### Fixed

- `slipway worktree D<n>` run from a checkout without the lane's plan, as the main checkout on the default branch, takes the lane's branch from the plan that names it in `- Branch:`, on a local branch or on origin, and checks that branch out, instead of cutting `lane.branch` from the default branch beside it. Plans naming different branches, a named branch neither here nor on origin, and a local branch whose plan does not name it where origin's copy does are refused, the branches named; `lane.branch` is cut only when no plan on any branch names a branch for the lane (§14).
- `slipway worktree clean [D<n>]` run from inside a shipped lane's emptied folder, which the shell it runs in holds, names the main checkout beside it to run it from after leaving the folder, deletes nothing and exits non-zero, instead of failing with `not inside a git repository` (§14).

## 0.4.0 — 2026-12-01

### Added

- `slipway worktree clean [D<n>]`, the operator's command, which no skill, agent, template or hook runs: it deletes, with one `rmdir` each, the empty folders that shipped lanes' worktrees left, or `D<n>`'s alone, refusing a lane not shipped. A lane is shipped by its row in `SHIPPED.md` or its plan's status, in the checkout it runs from or on the default branch. A folder with anything in it, one a shell still holds, and one git still lists as a worktree are left, each said so; it changes nothing in git and fetches nothing (§14).

### Changed

- `slipway worktree remove D<n>` names `slipway worktree clean D<n>` for a folder a shell holds, to run from the main checkout once that shell is closed, with the `rmdir` after it for a terminal without `slipway`; `/slipway:ship` ends by giving the operator that command instead of the `rmdir`, and never runs it (§4.5 step 9, §14).

## 0.3.1 — 2026-11-29

### Fixed

- `slipway worktree remove D<n>` no longer leaves the empty `<repo>-D<n>` folder behind on Windows unexplained, where the ship session's shell is inside it: the folder is left, and its line says something such as a shell is inside it and prints the `rmdir` that deletes it once that shell is closed. A folder left with files in it is said to be not empty, with no command. `/slipway:ship` runs it from the worktree, without the `cd` the session was not allowed, and passes the command on, to run after closing the session's shell (§4.5 step 9, §14).

## 0.3.0 — 2026-11-28

### Added

- `release.title` in `slipway.config.json`: the GitHub Release's title, with `{version}` and `{tag}` filled, the tag itself by default; `"`, backtick, `$`, `\` and line breaks are refused, since the ship quotes it on a command line. A config that sets it needs this version: 0.2 refuses the key as unknown. `slipway release notes [--out <file>]` prints the title and writes the current version's changelog section, and `/slipway:ship` gives both to `gh release create` (§4.5 step 8).
- `slipway forge pr-open --plan <plan>` builds the lane's pull request from its plan: the title `D<n> — <title>` unless `--title` says otherwise, and a body of the plan's goal, its step titles, its path and its `CI:` line. It replaces `pr-open --body-file`, which is refused, with `--plan` or without; a plan outside the repository is refused; `/slipway:scope` and `/slipway:build` use it (§4.2, §4.4).

### Changed

- The process record is [0002](docs/adr/0002-the-process.md), superseding 0001, and the process template `init` writes says the same; a test holds the template's `## Rules` to the record's. A step is its commit plus at most one `fix(<scope>): D<n>.<k> review findings` commit. `/slipway:ship` runs `slipway docs-check` before its commit and no check: the gate on that commit is its one proof. `/slipway:scope` cuts the lane branch before it writes and commits the plan, its decisions file and its records there, and `/slipway:plan` commits its rows on the lane branch of the first row it adds; nothing is committed on the default branch but the ship's merge, so a protected default branch needs no special case. A repository on 0.2 takes the change by superseding its own process record at a lane boundary (§4.1, §4.5, §5.1).

### Fixed

- `slipway ledger next` and `slipway lane --overlap` read the lane branches on the remote, after a fetch, as well as the checked-out tree, so a row planned or a lane opened on its branch is counted before it reaches the default branch; and `slipway lane --step` prints the plan's `## Constraints` before the step's section, so the step builder reads them (§4.2, §4.4).
- `slipway release bump` renames a root `CHANGELOG.md`'s `## Unreleased` heading to `## <version> — <date>`, or Keep a Changelog's `## [Unreleased]` to `## [<version>] - <date>`, and lists the changelog among the files it wrote, instead of leaving the heading for the ship to fix by hand; it refuses a changelog with no `## Unreleased` and then writes nothing. `/slipway:ship` says it tags the merge commit, not the ship commit (§4.5 step 8).
- `slipway worktree remove D<n>` brings the local default branch up to origin before it removes anything, with `git pull --ff-only` where a checkout has it and `git fetch origin <default>:<default>` where none does, so a main checkout on another branch gets the merge too; it removes nothing when that fails. `/slipway:ship` runs it from the main checkout, since on Windows a shell inside the worktree keeps the folder, and no longer pulls separately (§4.5 step 9, §14).

## 0.2.1 — 2026-11-27

### Fixed

- Every command the skills, the agents and the plan template give is one plain command per Bash call, which the permission layer allows: `/slipway:ship` reads `git rev-parse origin/<default>` as its own call after a squash merge and passes the hash to `slipway tag`, instead of substituting it, each agent that runs commands is told to write with Write, change with Edit and search with Grep, and a done-when is a plain command or a test name. A test refuses substitution, expansion, pipes, `&&`, `||`, `;`, redirects, negation, grouping and in-place `sed` in their code spans.

### Changed

- The step builder has no Skill tool, so Claude Code's skill listing (about 21 KB on the D1 run) is no longer in its load: `slipway lane --step` prints each conventions skill's `.claude/skills/<name>/SKILL.md` path, or that it is not found there, and the builder reads each with Read and names a missing one in its report. A conventions skill kept only in a plugin or in user scope no longer reaches the builder. The gate-runner always runs in the foreground with the Bash tool's longest timeout and never polls; a run it cuts off is `BLOCKED: timed out`, and `/slipway:ship` then gives the operator `slipway run gate` to run and takes their result into the evidence comment (§4.4, §4.5, §7).

## 0.2.0 — 2026-11-27

### Added

- A docs site at [machxi-dev.github.io/slipway](https://machxi-dev.github.io/slipway/), built with VitePress in `site/` from the README, the design, the skills, the process record and this changelog, and deployed to GitHub Pages by `.github/workflows/docs.yml`. Its dependencies stay in `site/`; the plugin keeps none (§13.1).
- `slipway report [D<n>[.<k>]] [--check]`: a step builder's fixed load, file by file — the always-on memory and the rules it imports, the `step-builder` body, what `slipway lane --step` prints, the area rules the step's paths reach and its conventions skills — against the 40 KB target; `--check` exits 1 over it (§7).
- `bin/slipway.cmd`: the runner for cmd.exe and the Windows PowerShell tool, which Claude Code gives the plugin's `bin/` too but which cannot run the extensionless `bin/slipway`. It runs that same file with `node`; there is no `.ps1`, which PowerShell would pick first and execution policy can refuse. `*.cmd` files are checked out CRLF (§13.1).
- [docs/measurements.md](docs/measurements.md): the fixed load measured on two lanes in the scratch repository, and how to measure it again. A step's fixed load measured 7.7–8.2 KB (about 3k tokens); the steps' builders took 36–37 s and peaked at 24k tokens of context, of which about 12k is Claude Code's own (§9).

### Changed

- An area's rules now load only for a step that works in the area. `slipway digest` writes each area's loader, `.claude/rules/slipway-<area>.md`, with the digest inline instead of an `@` import, because Claude Code reads a rule's imports at session start even when the rule has `paths:`. A repository on 0.1 runs `slipway digest` once; `docs-check` names the loaders until it does (§5.2).
- The default ceilings in `slipway.budget.json` come down to what keeps a step reaching one area under 40 KB: the general digest 12 KB → 8 KB, an area digest 32 KB → 12 KB; `.claude/rules/*.md` is split into `.claude/rules/slipway.md` (1 KB) and `.claude/rules/slipway-*.md` (13 KB, an area's digest inline). A repository on 0.1 makes the same split in its budget file, since a 1 KB ceiling would refuse an inline loader (§7).
- Every skill and agent has its own byte ceiling, its size measured at this release rounded up to 512 bytes; `build` comes down to 5,632 and the agents to 1.5–2.5 KB (§4.1).

- The ledger's table is generated from the plans' headers and the roadmap's planned entries: `slipway ledger generate [--check]`; `docs-check` refuses it stale and refuses a row with no source rather than drop it; `ledger add`, `set` and `ship` regenerate it, and a merge conflict in it is resolved by regenerating (§4.7).
- `/slipway:ship` publishes a GitHub Release for a release tag under `forge: github`, its notes the version's changelog section (§4.5 step 8).
- The development loop loads the plugin from a separate worktree of `main` (`git worktree add --detach ../slipway-plugin origin/main`), refreshed between lanes, instead of from the working copy: Claude Code 2.1.332 treats every file under a `--plugin-dir` path as sensitive and refuses edits to it (§13.2).
- The README's status line says what works today instead of "the v0.1 skeleton".

### Fixed

- `slipway digest` accepts a successor's carried rule line that cites the parent it supersedes, `(with: <parent>)`, as §14 tells a delta supersession to write it; the chain is read from the successor's `- Supersedes:` line or the parent's `superseded by` status, and a superseded record cited by any other record is still refused (§14).
- `docs-check` reads nothing inside a fenced block of a spec as a requirement, so a specs README can show the shape in an example (§14).
- The lock tests wait, within a bound, until their dead holder's pid is reported gone before they use it, so they no longer flake on Windows, which can report a pid alive for a moment after its process exits.
- `slipway init` gives a file a budget glob reaches, and that is over the glob's ceiling today, its own entry at its size, so a brownfield repository's long shipped plans pass `docs-check` on day one (§12).

## 0.1.0 — 2026-11-27

### Added

- The repository skeleton (docs/design.md §13.1): plugin and marketplace manifests, the component folders, this changelog, LF normalisation, and a CI workflow running `node --test` and `claude plugin validate . --strict`.
- `bin/slipway` and `slipway run <name>`: the repository's commands from `slipway.config.json`, the lock across worktrees (§3.3).
- `slipway init`: the config, the three-file ledger, the records index, the digests and their rule loaders, the settings lines, the `CLAUDE.md` sentence and the README setup line (§3.2, §13.4).
- `slipway init` also writes the process record (§5.1) and `slipway.budget.json` (§7), and with `--brownfield` splits a ledger in another shape into the three files (§13.5).
- `slipway adr new` and `slipway adr accept`: record numbering, the status line, supersession and the index (§2, §5).
- The skills `/slipway:init` and `/slipway:adr` (§4.1).
- The step check's plugin half: `slipway run step-check` hands the repository's command the paths changed since the tree last proved green in that worktree (§3.3).
- `slipway digest`, `slipway docs-check`, `slipway lane`, `slipway ledger`, `slipway worktree`, `slipway forge` (github and none), `slipway release bump` and `slipway tag` (§3.2, §4.5, §14).
- The `SessionStart` hook: the lane, its next step and the planned rows, in three lines.
- The lock takes over a dead holder under a claim, and stays held while the command's shell runs (§14).
- The skill `/slipway:scope`: the decisions asked in one batch, the plan and its decisions file, the overlap warning, and on the operator's yes the lane opened (§4.1, §4.2, §4.6).
- The skill `/slipway:build`: a step-builder agent per step, the bounded review, findings back to the same builder, and a comment per step that a resumed run reads; `slipway forge comments`, with forge none keeping its comments in the repository's git dir (§4.3, §4.4).
- The skill `/slipway:ship`: the one stop on the decisions file, the ship commit, the gate and the lane's CI, the merge, the tag and the clean-up (§4.5, §4.6).
- The skill `/slipway:plan`: planned rows and their roadmap entries from a goal, a review or a finding (§4.1, §4.7).

### Fixed

- A lane with no commit of its own gets its draft pull request from `/slipway:build`'s first step, not a refused one at scope; `slipway forge --branch` acts on a branch the checkout does not have checked out (§4.2, §4.3).
- A digest checked out with CRLF line ends (Git for Windows' default) is not stale (§3.2).
- `slipway worktree remove` finishes when Windows holds the emptied worktree folder open, and takes the lane's local comments with it (§4.5).
- `slipway init` runs `claude --version` on Windows without Node's DEP0190 warning.
