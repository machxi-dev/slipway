# Slipway — design

Slipway is a Claude Code plugin that gives a repository a **scope → build → ship** workflow: decisions as records with an amendment window, one-page plans whose done-whens are commands and test names, one bounded review per step, a branch and a pull request per deliverable, and a gate that machines run. This document is the design the first versions build to. It was distilled on 2026-11-27 from a review of the method as it ran for two months inside one product monorepo, with everything particular to that repository left out; what remains is the method and the plugin that carries it. Nothing here binds until a record in this repository carries it (§9 says when that starts).

## 1. Summary

The method works when the machinery stays out of the way: in its first home, steps closed in one to three hours each and the build itself was never the cost — orientation, review and the close were. What grew around it was the problem: the process stated across eleven records in a supersession chain, four skills totalling 49 KB, a 46 KB process digest, and a fixed orientation of 120–200 KB of process text before a builder read a line of code.

Slipway's answer, in one paragraph: **the process is a versioned plugin with its own namespace** (`/slipway:plan`, `/slipway:scope`, `/slipway:build`, `/slipway:ship`, `/slipway:adr`, `/slipway:init`), installable in any repository and colliding with none of Claude Code's own commands; **one `build` command** runs each step in a fresh builder agent from a flat orchestrator; **lanes are derived from branches**, with the operator deciding what opens; **`ship` is one stop, one local gate under a lock, a merge commit and a tag**; **CI is a per-lane setting** (`CI: on | at-ship | off` in the plan header); **a step's note is split** into narrative in the commit body and a small editable decisions file; **`plan`** turns findings into ledger rows for the day the planned rows run out; **rule lines live in the records** and the digests regenerate from them; and **models are routed by role** — the session's model for scoping and building, a strong model for review, a small one for running checks, scripts for everything mechanical.

Target, as estimates from file sizes rather than measured sessions: a step's fixed load under 40 KB; the process skills about 20 KB in total; zero description text carried into every session for process commands (`disable-model-invocation`). Parallel lanes stay.

## 2. The method Slipway encodes

These earned their place in two months of use and the plugin keeps them as they are:

- **Records as the source of truth**: `proposed → accepted → superseded`, delta supersessions that leave the parent standing for what they do not touch, an amendment window while a deliverable that names the record is in progress, acceptance at the head of the step that builds it.
- **Generated digests by area**, loaded by path-scoped rule files, so a session reads the rules in force for where it is and opens a record only when a line is not enough.
- **One-page plans** with done-whens that are commands and test names, no close-out step, steps cut as large as a builder can hold whole.
- **The step check against the last proved tree**, and the repository's own check command as the inner loop. A cached result is a proof; nothing bypasses the cache.
- **One bounded review per step, in a fresh context, never by the builder itself**; a reviewer per part when parts share no file.
- **A branch and a draft pull request per lane, a worktree per lane, a per-lane environment, a lock across worktrees**, and a merge commit at ship so step commits survive on the default branch.
- **Decisions asked at scope in one batch; a step never stops on an operator's decision** — it takes one provisionally and the ship ratifies or overturns it.
- **Behaviour specs** updated in the same diff as the behaviour, where a repository keeps them.
- **Byte ceilings on every file a session is told to read**, checked by the same hygiene command as the documents' shape.

And the lessons the review drew, which shape what follows:

1. Bundled Claude Code commands such as `/ship` are reserved names: a project skill of the same name is not loaded at all. A namespace is the only clean answer.
2. A process stated as a chain of deltas is read as a chain; a session wanting "the rule" should find one record and one short skill.
3. Lane machinery has two load-bearing parts on one machine — an environment per branch and a lock across worktrees — and several prose-bearing ones (lane files, a generated window paragraph, tiers, a disjointness gate) that the operator was already doing by judgement.
4. Shipping should write each fact once. The first home wrote the same close in six places.
5. Provisional decisions multiply when the operator's class is wide; the ship's ratification becomes a long batch answered "all".
6. Claude Code now has the primitives the skills emulated in prose: `context: fork` with `agent:`, `skills:` preloading into an agent, `model` and `effort` per skill and per agent, `disable-model-invocation`, plugin namespaces, `SubagentStop` and `Stop` hooks.

## 3. The plugin

### 3.1 Why a plugin, and which kind

A plugin is the one Claude Code mechanism that gives commands a namespace (`/<plugin>:<skill>`), carries agents, hooks and scripts together, and is installable into any repository with one settings line. Two ways to ship one:

- **A plugin repository that is its own marketplace** (chosen). `machxi-dev/slipway`, versioned, with `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`. Each consuming repository lists it in `.claude/settings.json` under `enabledPlugins` with `extraKnownMarketplaces`; a clone installs it with `claude plugin install slipway@slipway --scope project`. Consumers pin a version; the process evolves in one place and each takes it by bumping.
- **A skills-directory plugin inside a repository**. Loads for everyone who clones, no install step, but lives in one repository and is copied, not shared. Good for a week; wrong for "use in new repositories".

**Slipway alters nothing of Claude Code's own.** With the namespace there is no collision: `/ship` stays Claude's (commit, open a pull request, watch it — right for an ad-hoc fix branch) and `/slipway:ship` is the lane close. The plugin does not hide, override or hook the bundled skills, and a consuming repository's settings do not either; one sentence in the consumer's `CLAUDE.md` says which command closes a lane. A `/ship` typed on a lane branch by mistake commits and pushes to the lane's pull request and starts a watch, which `/ship stop` ends — annoying, not destructive.

### 3.2 What is in the plugin, what stays in a repository

| In the plugin (generic) | In the consuming repository |
| --- | --- |
| Skills: `plan`, `scope`, `build`, `ship`, `auto`, `adr`, `init`. All `disable-model-invocation: true` (operator-typed only, so their descriptions leave every session's context), `user-invocable: true`. | The repository's conventions skills — one per area, which the builder reads from `.claude/skills`. |
| Agents: `step-builder`, `code-reviewer`, `adr-reviewer`, `security-reviewer`, `adr-author`, `gate-runner`. | Agents that know the product's layering, or (preferred) that knowledge folded into the conventions skills. |
| Scripts, dependency-free Node, behind one runner: `run` (commands and the lock), `docs-check` (ledger shape, plan shape, decisions file, spec shape, byte budgets), `rules-digest`, `proved-tree` (the plugin's half of the step check), `lane-worktree`, `forge` (the `gh` / `glab` / none adapter), `init`. | `slipway.config.json` (§3.3): the commands, the lane setup, the forge, the docs paths, the areas and their skills. The repository's own `step-check` and `lane.setup` commands. |
| `hooks/hooks.json`: two hooks. A `SessionStart` hook printing the current branch's lane, its next unchecked step and the count of planned rows — orientation in three lines instead of reading the ledger. A `PreToolUse` hook, the guard, refusing a force-push of a lane branch, a commit on the default branch or a push to it, a hand edit of a digest, and any command of a reviewer or the gate runner but its own, naming the rule; a guard that fails blocks the call ([0004](adr/0004-the-guard-fails-closed-and-holds-the-read-only-agents-to-the.md), §14). | `.claude/settings.json` (`enabledPlugins`, permissions), `.claude/rules/*.md` path loaders, `CLAUDE.md`. |
| Templates: the ledger, a record, a plan, the decisions file, the config, a rules loader, the settings fragment, and the process record (§5), copied by `init`. | `docs/adr/`, `docs/plan/`, `docs/rules/`, `docs/specs/` — the content. |

`init` makes a repository ready: it writes the empty ledger with its tag prefix, the records index, the digests folder, `slipway.config.json`, the settings lines and the rule loaders. A repository that is itself a published artefact — this one is the first — sets `release` in the config, and the ship bumps and tags a semver version instead of `<prefix>-D<n>` (§4.5 step 8, §9).

### 3.3 The line between plugin and repository

The plugin owns what is the same in every repository — the ledger, plans, records, digests, decisions files, branches, worktrees, pull requests, the lock, the proved-tree record — and **never runs a build tool by name**. Everything that depends on the stack is a command the repository names in `slipway.config.json`, and the plugin runs it through one runner, `slipway run <name>`: a dependency-free Node script shipped in the plugin's `bin/`, which Claude Code puts on the `PATH` of both the Bash tool and, on Windows, the PowerShell tool (`bin/slipway.cmd` runs it there; §13.1), that resolves the command, takes the lock when the command is listed under one, and spawns it through the platform's shell. The skills say `slipway run check`, `slipway run step-check`, `slipway run gate`, and never `pnpm`, `npm`, `make` or `cargo`.

A pnpm monorepo's config, as an example:

```json
{
  "version": 1,
  "defaultBranch": "main",
  "forge": "github",
  "tagPrefix": "app",
  "docs": {
    "records": "docs/adr",
    "plans": "docs/plan",
    "digests": "docs/rules",
    "specs": "docs/specs"
  },
  "lane": {
    "branch": "lane/D{n}",
    "worktree": "../{repo}-D{n}",
    "copy": [".env"],
    "setup": "pnpm db:lane"
  },
  "commands": {
    "check": "pnpm check",
    "step-check": "pnpm step:check",
    "gate": "pnpm lint && pnpm check-types && pnpm test && pnpm size && pnpm format:check",
    "format": "pnpm exec prettier --write"
  },
  "locks": { "tiers": ["step-check", "gate"] },
  "ci": { "default": "at-ship", "workflow": "gate.yml", "main": "on" },
  "release": null,
  "merge": "merge-commit",
  "areas": {
    "api-and-data": {
      "paths": ["apps/api/**", "packages/db/**"],
      "skills": ["api-conventions"]
    },
    "frontend": {
      "paths": ["apps/web/**", "packages/ui/**"],
      "skills": ["frontend-conventions"]
    }
  }
}
```

Four consequences:

- **The step check splits in two.** The plugin's half is generic: it records the tree a green run proved (a file list and a head, in the worktree's git directory), computes the changed paths since it, and hands them to the repository's `step-check` command in a file named by `SLIPWAY_CHANGED_PATHS`, with `SLIPWAY_BASE` beside it. The repository's half knows its own tools — a monorepo's task graph, a test runner's "related files" mode, a bundle budget. Another stack writes its own in twenty lines, or names its whole test command and accepts that a step runs more than it reaches. With nothing changed since that tree the step check runs nothing and says what proved it, and with only `proof.documents` changed since it, globs the config may list, it runs `slipway docs-check` in place of the command ([0008](adr/0008-what-counts-as-a-step-check-s-proof.md), §14).
- **The runner logs what each command took**, whatever the command is: one line for each `slipway run`, in the git common directory, on this machine only. `slipway report D<n> --times` totals it for each step of a lane, and `slipway run --last-green gate` finds in it the green gate that the commit checked out already has (§14).
- **The lane's environment is a command, not a mechanism.** `lane.setup` runs once when a lane's worktree is made, with `SLIPWAY_LANE` (`d45`) and `SLIPWAY_BRANCH` in its environment. One repository creates a database per lane; another starts a compose project or creates a schema; many have no setup at all.
- **The forge is an adapter.** `github` uses `gh` for the four verbs the process needs — open a draft pull request, read a workflow run, comment, merge; `gitlab` would use `glab` for the same four; `none` has no pull request: the ship merges the lane into the default branch locally with `--no-ff` and pushes, the commit bodies and the decisions file are the record, and `CI:` can only be `off`. v0.1 ships `github` and `none`.

The plugin's scripts have **no dependencies**: Node's standard library only. A generated file is written as the generator renders it and then passed to `commands.format` when the repository names one, so the byte-for-byte comparison in `docs-check` is made after the repository's own formatter has run.

## 4. The process

### 4.1 Seven commands

- **`/slipway:plan`** — turn a goal, a review or a finding into ledger rows. A conversation: what the deliverable is in one line, which track, what it needs, which records it will likely write or touch. Writes `planned` rows and nothing else; no plan file, no record numbers. It commits them on the lane branch of the first row it adds, which that row's scope takes up, and they reach the default branch with that lane. Also offered when `/slipway:ship` finds fewer than two `planned` rows.
- **`/slipway:scope [D<n> ...]`** — read the row and the code; list the decisions; ask the operator's in one batch, the lane's `CI:` value (§4.6) and how far it may go alone (§4.2) among them; cut the lane branch from the default branch; write the one-page plan, its decisions file and the `proposed` records, and commit and push them on that branch; on the operator's yes open the lane — move the row to `in progress` on the same branch, open the draft pull request through the forge adapter, make the lane's worktree, run `lane.setup` and move this session into the worktree with `EnterWorktree`, so `/slipway:build` is the next move in the same session (§4.2). A bare call scopes the first `planned` row; several numbers scope several rows in one sitting, whose lanes stay closed as a queue (§4.2).
- **`/slipway:build [D<n> | D<n>.<step>] [--ci on|at-ship|off] [--one | --fix <file>]`** — the lane is read from the current branch (`lane/D45` → D45); the argument is needed only elsewhere, where it names the lane whose worktree the session enters. Default: build every unchecked step, each in a `step-builder` agent of its own, until none remains or one is blocked. `--one` or `D<n>.<step>`: one step. `--fix <file>`: no step, one fix-forward, the one the file asks for. `--ci`: first set the lane's CI value (§4.6). §4.4.
- **`/slipway:ship [D<n>] [--ci on|at-ship|off] [--prepare]`** — close the lane; with `--ci`, first set its CI value (§4.6); with `--prepare`, make and push its ship commit and stop there, for a lane run alone. §4.5.
- **`/slipway:auto [D<n> ...] [--max <lanes>]`** — work through the queue: run `slipway auto --dry-run` and show what it prints, wait for the operator's yes to that, start `slipway auto` in the session's background, and report when it ends. A yes from before the queue was shown is none. The run ends with what started it, so where a session cannot hold it, as under `claude -p`, in a cloud session, or where the Bash tool ends a background command after a time, the skill gives the command for a terminal and starts nothing. §4.2.
- **`/slipway:adr`** — write or supersede a record, and accept a `proposed` one at a step's head. How a record is written is a file beside the skill, `skills/adr/writing-a-record.md`, which the skill, `/slipway:scope`, `/slipway:ship` and the `adr-author` agent each read through `${CLAUDE_PLUGIN_ROOT}`: Claude cannot load a skill that sets `disable-model-invocation`, so no skill or agent sends it to one.
- **`/slipway:init [--brownfield]`** — make a repository ready (§3.2, §12).

Nothing is committed on the default branch except the ship's merge ([0006](adr/0006-the-process.md)), so a repository whose default branch is protected runs every command with no special case, and a planned or open row reaches the default branch with its lane. The next number and the open lanes are read from the default branch and the lane branches on the remote together.

Seven skills at about 2–10 KB each, written as numbered checklists with the governing record's section cited once at the top, no citation chains in the body. Byte ceilings, held by the plugin's own tests, are each skill's and agent's size as measured at v0.2 rounded up to the next 512 bytes, `step-builder` 4,096 for one ([measurements](measurements.md)). A file that must grow past its ceiling raises it in the same diff, on purpose: `scope` went from 6,144 to 6,656 at D3, when it began reading rows on the lane branches, and at D8 `scope` and `ship` went to 7,168, `build` to 6,656 and `plan` from 3,072 to 3,584, when they began entering and leaving the lane's worktree and going on from their agents' notices. At D9 `scope` went to 9,728, when it began taking several deliverables, asking each lane's autonomy and needs, and running the stop check. At D10 `build` and `ship` went to 8,192, for `--fix`, the reviews owed once every step is built, the security reviewer's count and `--prepare`, and `step-builder` to 4,608, for a fix-forward that builds no step; `auto` came in at 3,584. At D12 `ship` went to 8,704, for the green gate its commit already has and the lane's times. At D13 `ship` went to 9,216, for the rule it offers when a finding came back. At D14 `build` went to 8,704 and `ship` to 9,728, for `--ci`, and `scope` to 10,240, for `ci.ask`.

### 4.2 Lanes from branches — the operator decides what opens

Keep:

- A branch, a worktree and a draft pull request per lane; git does the isolation.
- A per-lane environment made once by the repository's `lane.setup` command from the branch name, with no variable the operator has to export.
- The lock across worktrees for the commands the config lists under it.
- One rule: a record may be amended in place only while a plan that names it in its `Records:` line is `in progress`; otherwise it changes by supersession. The ledger's `in progress` rows **are** the list of open lanes.

**One session through the worktree.** A session can go from `/slipway:plan` to `/slipway:ship` without being closed. `scope` calls `EnterWorktree` with the path `slipway worktree D<n>` printed; the worktree is outside `.claude/worktrees/`, so Claude Code asks the operator once, whatever the permission rules say. `build` and `ship` take the session to be in the lane's checkout when `slipway lane` prints the branch as `(checked out)`, and otherwise enter the worktree at `lane.worktree`'s path themselves. No skill or agent tells Claude to `cd` there: an agent starts where the session is, so it is in the worktree once the session is. `ship` leaves with `ExitWorktree`, keeping the worktree, before `slipway worktree remove D<n>`, because Claude Code does not remove a worktree it entered by path, and from inside one it accepts only targets under `.claude/worktrees/`, so a session leaves one lane before it enters another, and `plan` and `scope` leave one before they switch branches. The two tools can be deferred, so a skill looks for them with ToolSearch before it calls them missing. Where a session has none (`claude -p`, the Agent SDK, a cloud session, or `permissions.blockWritesOutsideWorkingDirectories`) or the operator refuses, it starts in the lane's checkout instead and has nothing to leave.

**How far a lane goes alone.** The plan's header says it, from the operator's answers at scope ([0005](adr/0005-a-lane-runs-alone-only-as-far-as-its-plan-says.md)):

```
- Autonomy: off | to-ready | to-merge
- Needs: none | D9, D11
- Spend: $8 per step, $3 for the ship
```

- `Autonomy:` is `off` where there is no line: the operator starts every command. `to-ready` is a lane built, reviewed and proved alone that then waits for `/slipway:ship`; `to-merge` one that also ships, unless a reason to stop holds. `slipway auto` runs such lanes. What a lane run alone does differently is in the process record ([0006](adr/0006-the-process.md)): a session prepares the ship commit with `/slipway:ship D<n> --prepare` (§4.5), and a script proves and merges it; a fix-forward is made with `/slipway:build D<n> --fix <file>` and reviewed once (§4.4).
- `Needs:` names the lanes that must have merged first, separated by commas; no line is none, and a lane cannot need itself.
- `Spend:`, in US dollars at list prices, is written only where the operator changed the default, eight per step and three for the ship.

A script decides the reasons to stop, not Claude. A plan's own text can show four of them: `- Release: major`, a `- Migrations:` value other than a plain `no` or `none`, a `## Done when` item that starts with `By hand`, ticked or not, and a path in a step's `Paths:` that is a stop path. The stop paths are what proves or limits a lane: `slipway.config.json`, `slipway.budget.json`, `.github/workflows/**`, `.github/actions/**`, `hooks/**`, `.claude/hooks/**`, `.claude/settings.json` and `.claude/settings.local.json`. A repository adds its own as globs in the config's `auto.stopPaths`, a list, empty by default, and can take none of the fixed ones out. `docs-check` refuses a `to-merge` plan that shows one of the four, while the operator is still there to choose `to-ready` or change the plan (§14). A glob counts when a stop path holds all of it, as `hooks/**` holds `hooks/*.json`; a wider one that only might reach a stop path, as `.github/**`, is not refused. A path without a wildcard is a file or a folder with all it holds, braces such as `src/{api,web}/**` name each path they stand for, and letter case is no matter, since Windows and macOS open the same file by either spelling.

`slipway lane D<n> --stops` names every reason a lane has, one `stop:` line each, and Claude takes none of them away:

- the four its text shows, and a contract line that cannot be read;
- each line of the decisions file that is open or in no known shape;
- each file the lane changes, since its merge base with the default branch, that is on a stop path or that no step's `Paths:` names. What a merge of the default branch brought is not the lane's change, and a moved file counts at both its paths. The lane's own documents need no step to name them: the plans folder, the records its plan links with their index, and the digests and loaders `slipway digest` writes; on a stop path they are a reason like any other file. `Paths:` is compared letter for letter here, and prose beside a path clears nothing: where a step's value has backticks only what they hold counts, else each entry, or its first word when prose follows and that word is written as a path;
- a lane in `Needs:` that no ledger row, plan or shipped row names, and a circle of needs, since neither ever ships.

It is read on the built lane, before the ship commit: after it, the version file that commit writes is named as outside the plan's paths. A lane has merged when `SHIPPED.md` on the default branch lists it, since a ship commit writes the row and the plan's `shipped` before the merge; the checked-out copy is read only where there is no default branch to read. A needed lane that is known and has not merged is a matter of order and no reason to stop, so exit code 0 does not prove that the needs have merged.

It prints a `warning:` line for a lane it needs that is `to-ready` or `off`, or has no plan yet, since this one waits until that one has merged, and, before any step is built, for a glob in `Paths:` that only may reach a stop path. It exits 1 when the lane is `to-merge` and has a reason, or when its `Autonomy:` cannot be read, which is a reason itself, and 0 otherwise, a warning alone included. In the lane's checkout it reads the files there, uncommitted ones too; from elsewhere, the lane's branch on origin, or the local branch where origin has none. A lane whose branch or merge base cannot be found has that as a reason, because what it changes is then unknown.

**A session with nobody there** ([0007](adr/0007-the-slipway-auto-runner.md)). `scripts/session.mjs` starts `claude -p` in a folder with a prompt, a cap in US dollars and a list, and returns a verdict it reads from the `stream-json` events, not from what Claude says.

- *How it starts.* `claude` is started with no shell; on Windows an npm install is started by the file its `claude.cmd` names. The prompt goes in on standard input. The session loads the plugin the script belongs to, whose `bin` is first on its `PATH`, accepts edits, and refuses whatever would prompt. It has a temporary folder of its own (`--add-dir`), named in its system prompt, for the files the skills write outside the repository. It loads no MCP server (`--strict-mcp-config`) and never inherits the lock's token. It needs Claude Code 2.1.336 or later.
- *What it may run.* `slipway`, `git`, `node`, `npm`, the `gh` commands that read, and the config's `auto.allow`. The operator's own settings still load, because sign-in and the model may be set there, so what they allow for every session is allowed here too, and their hooks run. A denial wins over all of it: the PowerShell tool, `slipway forge merge`, `forge ready`, `tag` and `auto`, merging, marking ready and releasing with `gh` or `glab`, `git tag`, `npm version`, and the forms of these behind a command's options and through `git push`, `fetch`, `update-ref`, an alias, `node` and the forge's API that a pattern can name. Under `forge: none`, where the guard lets the ship's own merge through (§14), so are `git merge --no-ff` and every push but one of a branch by its name, the default branch excepted. `auto.allow` refuses an entry that names a shell, a command that runs any other, everything, one of the denied, or a command that opens one, as `gh pr` does.
- *What the denials miss.* They are patterns over a command's text. `git push origin v1` reads the same for a tag and a branch, so it is not denied: making the tag is. A script the session writes and runs with `node` is not read at all. And a git command with options of git's own before it is refused when the word `tag` stands anywhere after, in a commit message for one; the skills commit with `-F` and are not touched.
- *How it ended.* `done`; `sign-in`; `plan-limit`, an account out of credit included; `spend-limit`, its own cap; `crash`; or `stopped`, when the runner itself was told to end. An API error ends with `subtype: success`, so `is_error` is read beside it, and a result is one turn's, so `done` also needs exit code 0. The kind of a failure is read from what tells of the error, never from Claude's prose. The verdict also has the last text, the cost, the refused calls and the last plan limit told. A session that was cut off, or ended without a result, counts as its whole cap.
- *The plan limit.* Claude Code waits for a reset up to six hours away and fails at once on a later one. The first wait is told once, however many agents and retries report it; the lane's second ends the session, with every process it started.

`scripts/notify.mjs` hands a notice to `auto.notify` on its standard input, with `SLIPWAY_EVENT` (`ready`, `stopped`, `waiting`, `finished`), `SLIPWAY_LANE` and `SLIPWAY_URL` beside it. One that fails, or takes more than a minute, is a line in the output.

**The queue** ([0007](adr/0007-the-slipway-auto-runner.md)). `slipway auto --dry-run` prints it and changes nothing: it takes no lock and writes only the refs its fetch brings. `scripts/queue.mjs` reads the lanes on origin whose plan is `planned` or `in progress`, each from its own branch and never from the checkout, under the default branch's config, and says where each stands. Origin itself is asked which branch is the default one, since a checkout's config may name another; an origin that cannot be reached, or a config there that names another `defaultBranch`, ends the command. A lane is one of:

- *off*: the operator's, and no part of the queue. An `Autonomy:` that cannot be read is not taken for `off`; that lane is stopped.
- *stopped*: a contract line cannot be read, or, with a forge, the `CI:` line (§4.6); the plan is for another branch than the one it is on, `lane.branch`'s where it has no `- Branch:` line; two branches each hold a plan for the lane that names that same branch, whatever either says; a need is known to nothing or goes in a circle; or the log's last event for the lane is a stop on the head its branch still has. Only that last kind is over when the branch has moved, when the lane is named, or once a run that named it has gone on; a stop for a security finding holds on a branch that moved too, until the lane is named or shipped. Naming takes up a stop logged before the run, never one the run itself logged.
- *waits*: a lane it needs is not in `SHIPPED.md` on the default branch. Only the lanes that need a stopped or waiting lane wait with it.
- *ready*: a `to-ready` lane with a proof on the head its branch has. So is a lane whose branch holds a ship commit that has not merged, unless the lane is `to-merge` and the runner made it, and so goes on: the log has a merge stage on that same head, or, from a run cut off before it could log one, the lane's last session there is a ship session that began on that commit's one parent. A commit made later than that session is logged to have ended, or after a stop on an earlier commit, is the operator's. One the operator makes after a runner was killed in that very session, with no end in the log, cannot be told apart, and is checked and proved like the runner's own.
- *can start*: everything else. The lowest number is next.

The dry run numbers the lanes a run would take, as if each `to-merge` lane with no reason to stop merged and let the next start, up to `--max`; then come the others, each with why. Under a lane stand its `stop:` and `warning:` lines from `--stops`: a `to-merge` lane with one is built and stops before its merge. Lanes named on the command line are the whole run.

The log is `slipway/auto.jsonl` in the git common directory, one JSON line per event: each run's start, a session's start with its cap and the commit it started on, its end with its cost and a hash of what it left uncommitted, that its work was held to the lane's limits, what the runner itself does in the worktree, before and after, a plan judged to fit, a green gate and a proof with their head, a stop with its head and reason, that the operator was told, and each stage of a merge. A line a crash cut short is skipped, and the next event starts a line of its own. What a lane has left to spend is its plan's limit for each step and the ship, less what its sessions cost; one with no end in the log counts as its whole cap. The runner's lock, `slipway/auto.lock` beside it, is not the commands' lock, so the gate it runs can take that one; a second runner in the clone is refused at once, naming the first. It names the running session's process too, so a session that outlives a killed runner still keeps a second one out.

**A lane run alone, up to ready** ([0007](adr/0007-the-slipway-auto-runner.md)). `slipway auto [D<n> ...] [--max <lanes>]`, from the main checkout, takes the queue's next lane until none can start, reading origin, its config and the queue again before each. Where a later fetch in the lane finds that the config on the default branch is another, the lane is taken up again under the new one, which costs no session and is no stop. `scripts/auto.mjs` takes a lane through the parts below. Each first looks whether it is done, so the same command goes on after a run that was cut off anywhere.

- *The worktree*, made as `slipway worktree` makes it; one whose making was cut short, or whose `lane.setup` failed, gets its files and its setup again. Its branch and origin's are brought to one commit, never by force. Changes that are not committed are the next session's to go on with where they are what the last one left, by the hash in the log; after a session that was cut off the log has none, and what is there counts as its. Any others are the operator's, and stop the lane. A merge the runner or a session began and did not commit is taken back.
- *Opened*: the plan to `in progress`, pushed, and the draft pull request.
- *The default branch merged in.* A conflict in the ledger's table or in what `slipway digest` writes is regenerated. Any other is given back, and goes to a `--fix` session with the files' names. Where a session left changes, the merge waits until the steps are built.
- *The fit.* Where the default branch changed a file a step's `Paths:` names, or a record the plan links, since the plan was written, and a step is still to build, a session that can only read says whether the plan still fits. Its last line must be `FITS`; anything else stops the lane. A lane named again on that same commit has the operator's word, and one that fits is not read again until the default branch moves on.
- *Each step* that is not ticked, or has no `D<n>.<k> reviewed:` comment by the signed-in account, in a session of its own, `/slipway:build D<n>.<k>`. It has to leave both. A fix-forward that has no review gets one before the gate.
- *The proof*: `slipway run gate` in the worktree, with nothing there uncommitted and no file git was told not to look at (`skip-worktree`, `assume-unchanged`), under the commands' lock where the config lists it, by the default branch's config. Its output is `slipway/gate-D<n>.log` in the git common directory, and its end goes to the `--fix` session when it is red. With `CI: on` the run on the pushed head is then waited for, up to three hours; one that was cancelled, or that never starts, stops the lane. A red gate and a red run share two fixes; the third red stops the lane. With `at-ship` the notice says that the ship makes the one run.

**The ship of a `to-merge` lane** ([0007](adr/0007-the-slipway-auto-runner.md)) goes on from that proof, with no notice between. Nothing in it is fixed forward: what is red or refused stops the lane, and its notice names `/slipway:ship D<n>`.

- *Before the ship commit.* A default branch that moved while the lane was built is merged in and proved, as above. Then the reasons to stop are read as `slipway lane D<n> --stops` reads them, and with them what only a merge needs: each lane in `Needs:` merged; a `- Release:` line where the config has a `release` block; no version file on a stop path; under `forge: none`, a checkout that has the default branch, no uncommitted change and no commit that origin lacks; on a forge, a default branch without a merge queue, which would merge the lane at a time of its own, with nobody there to tag it or read its CI. Any of them ends the lane here, before its version is bumped.
- *The ship commit*, by a session that runs `/slipway:ship D<n> --prepare` under the ship's limit. That session alone may move the plan to `shipped`.
- *What it may hold.* It is the one commit on what was proved. It adds or changes the text of the ledger's three files, the lane's plan, the records' index, what `slipway digest` writes, `CHANGELOG.md`, the version files and certain records, and of no other; it deletes nothing and changes no file's mode. `SHIPPED.md`, which says what other lanes' needs have merged, must be what it was with this lane's row added. The records are those that the plan links, as it stood on the proved commit, and that were `proposed` there, with the ones they supersede: each must be what it was with its Status changed as `slipway adr accept` does. Each version file must be, byte for byte, what it was with the version bumped by the part the plan names, and the changelog must have that version's section. So a session that finds the default branch moved and merges it in itself, as step 2 of the ship has it, stops the lane.
- *Its proof*: the gate on that commit, then the CI run on it with `CI: on` or `at-ship`. The gate runs in a checkout made for it, `<the lane's worktree>-gate`, and deleted afterwards: that commit, `lane.copy`'s files and what `lane.setup` makes there, with the lane's `SLIPWAY_LANE` and `SLIPWAY_BRANCH`. So a file that an ignore rule hides in the lane's worktree does not count, nor does a green gate from there. `lane.setup` therefore runs once more for each such proof, has to make a checkout fit for the gate by itself, and stops the lane when it fails or leaves a change git shows. What a build tool keeps in a cache outside the checkout is that tool's to key by all its inputs: nothing here empties it. Of the plan's `## Done when` the script proves the gate alone; a plan with another item that must be proved before the merge has it in the gate, or stays `to-ready`. The default branch is fetched again after the proof. One that moved is merged in by the script, which regenerates a conflict in the ledger's table or a digest and stops the lane on any other, and the proof is made again on that merge. Only such merges may stand on top of the ship commit.
- *The merge.* The reasons are read once more, those for files the ship commit changed left out, and the tag's names must be free here and on origin. The evidence goes on the pull request, with what the fix-forwards' sessions said last. Then the pull request is marked ready and merged at the proved commit and no other, `gh pr merge --match-head-commit`; under `forge: none` that commit is merged locally with `--no-ff` and pushed, and the merge is taken back when origin refuses the push. It goes only onto origin's default branch as just fetched, which has to be in the proved commit; a merge of the lane that a killed run left there without its push is taken back first, and any other commit origin lacks is refused. On a forge the option pins the lane's commit and not the branch it goes onto: what is pushed to the default branch between the last fetch and the merge is not in the proof, and only CI on the default branch sees it. Under `merge: squash` the message is the commits' own, without the marks such as `[skip ci]` that would keep that CI from running. Auto-merge is turned off on the pull request before it is marked ready, and again before the lane stops for a merge that did not happen, so the forge makes none later. Whether it merged is read from the forge, or from origin's default branch, not from the command's exit code. A merge that did not happen is tried once more, from the fetch on.
- *After it*, each once: the tag, its version read from the merge commit; the GitHub Release where there is a `release` block; the worktree and the branch, as `slipway worktree remove` does it, but only while the branch is on the commit that merged, which lets a squashed one go too; then, with `ci.main` on, the CI run on the merge commit.

A merged lane is in the queue no more. Where the log shows that a run was cut off between the merge and its last stage, the next run first asks whether the lane merged and finishes what is left, also when it is named; a tag that is on the merge commit already is then that run's own and counts as made.

After each session, before anything is pushed for it, the script compares the plan's header lines, its `## Done when`, its steps and their `Paths:` and `Records:`, and the decisions file, with the commit the session started on, and the runner's log with what it was, which is put back. Any difference stops the lane; a new open decision line is none. Until the log says that the comparison was made, the next run makes it, from the same commit, so a run cut off between a session's work and the look at it lets nothing through. A review's line that has a word on security and does not end in exactly `; security: 0` stops the lane, and only the operator naming the lane releases it, for that line alone.

A session can write to the log, and one may outlive a runner that was killed. Its start in the log carries the hash of a key, and only the runner, which kept the key, can write its end; whatever else follows that start, up to the next run's, is not counted and stops the lane. What this cannot close: the log is a file the session's account owns, so once its runner is dead a session can remove lines, or write the line a run starts with and lines after it, and nothing on the same machine and account would tell.

A lane that ends gets a comment on its pull request, and `auto.notify` nearly the same text: why, what a session said last and the calls it was refused, what to decide, and the command that goes on. A ready lane's has what each fix-forward's session said last, since a decision it took is told nowhere else. What a session wrote, and the reason, which may hold file names it chose, stand in a code block, so they notify nobody on the forge. The comment says which command is red, with its exit code and where its output is; the end of the output goes to `auto.notify` and the fix session only. In both, and in the summary at the end, the value of an environment variable whose name says it is a secret, and a password in an address, are `***`; in the comment this machine's paths are a name such as `<worktree>`. A secret that is in no such variable is not known for one. A run ends when no lane can start or `--max` is reached, with exit code 0 whatever became of the lanes. It ends with 1 on an expired sign-in, a plan limit, a signal, or origin or the forge failing twice in a row, and the lane it was in is then not stopped but goes on with the next run. It also ends with 1 when a merged lane's tag or release cannot be made in two tries, which the next run finishes, and when CI on the default branch is anything but green after a merge, since the next lane would build on it. A worktree or branch that cannot be removed ends nothing: the summary says so, with the command. The summary at the end, printed and sent, has the lanes that merged, with their commit and tags, are ready, stopped, waiting and still to do, and what the run cost.

**Several deliverables in one sitting.** `/slipway:scope D10 D11` reads every row first, then asks the decisions of all of them in one message, grouped by deliverable. For each lane it asks `Autonomy:`, recommending `to-ready`, and `Needs:`, proposed from what the lanes share, and says so when a lane that others need is not `to-merge`, since they then wait for the operator. The spend limit is stated, not asked, and written only when an answer changes it. Each lane has its own branch, and all are cut before any plan is written, so no lane's branch carries another's plan. A later row of a plan batch, which is only on the first row's branch, is cut from the commit that planned it, which holds its ledger row and roadmap entry, and not from the tip, which holds the first row's plan and records once that one is scoped; with no such commit, or one that holds another lane's unshipped plan, it is cut from the default branch, since the plan gives the ledger its row. The plans are then written, checked, committed and pushed one lane at a time, a needed lane first, so the checks of a later one see it. `slipway adr new` numbers a record from the checkout alone, so scope moves a record past a number that another lane scoped in the sitting, or a lane branch on the remote, already holds. After `docs-check`, `slipway lane D<n> --stops` runs on each plan, and a reason goes to the operator with its way out before the plan is committed: a `to-merge` lane waits for the answer, and any other, which stops before its merge anyway, is only told. The lanes are left closed, and those closed lanes are the queue, which `/slipway:auto` works through; `/slipway:scope D<n>` opens one, bringing its branch up to the default branch and running the stop check and the overlap warning again, with its plan not rewritten. A session that was given one branch scopes one deliverable, and says so when asked for more.

Not carried over from the method's first home:

- Lane files, a generated window paragraph, a `- Tier:` line with tiers, a `- Schema:` line.
- The refusal of a bare build command when two lanes are open: the branch says which lane.
- Per-deliverable history files as a requirement. A lane's story is its pull request: the plan link in the body, the decisions and the gate summary as comments, the merge commit on the default branch.

Kept as a warning, not a gate: `/slipway:scope` runs `slipway lane D<n> --overlap`, which reads every other plan that is `in progress`, or `planned` with a plan written, and says when one names a record this plan names, names a path this one names, as the globs that can name one file, or would add migrations as this one does. A pair where one needs the other, itself or through a third lane, is not named, since the two never run at once; the shared paths are what scope proposes `Needs:` from. The operator decides. The plans are the checked-out tree's and, after a fetch, the plan each lane branch on the remote holds for its own lane, read with `git show`, nothing when there is no remote; a plan found in both places counts once, as its branch has it, and a lane `SHIPPED.md` lists on the default branch not at all. A lane branch is one the `lane.branch` pattern matches, or one where a plan it adds or changes since the default branch names it in `- Branch:` (§14). A lane branch's copy of another lane's plan is not read, since it is that plan as it stood when the branch was cut. `slipway ledger next` counts each lane's number and the roadmap entries on its branch, and the plans on a branch the pattern matches. The fetch never prompts and gives up after 15 seconds, when the refs already fetched are read. The ledger's window section is its four rules and the sentence "the open lanes are the `in progress` rows".

### 4.3 What a step writes down, and where

A note appended to a file per step — narrative, provisional decisions, review findings, the step check's output — is read by nobody until the ship, when the provisional lines are fished out of 30–90 KB of prose. The replacement splits the note by one question: **does this text change state later?**

**Narrative that never changes** — what was built, the step check's output, the review's findings and their fates, flakes, the time the step took — goes in **the commit body**, in a fixed template (`Built:`, `Step check:`, `Review:`, `Flakes:`, `Time:`), and `/slipway:build` posts the same text as **one pull request comment per step**. The commit carries it onto the default branch through the merge commit, so nothing is lost when the branch is deleted; the comment is where the operator reads it while the lane runs.

**State that changes** — a provisional decision until it is ratified or overturned, an owed item until it is paid — goes in **`docs/plan/<n>.decisions.md`**, one line each, small and editable: `- Provisional (D<n>.<step>): took X; declined Y; overturning costs Z.` The ship marks each `Ratified YYYY-MM-DD` or `Overturned YYYY-MM-DD, <what replaces it>`; an owed item gets `Paid D<m>.<step>` when it lands, or `Carried YYYY-MM-DD to D<m>` when the operator leaves it to a later lane, whose roadmap entry then names it. The operator's class is narrow: a schema change, a wire shape or status a client already consumes, a security behaviour, a runtime dependency, an environment variable, and anything on the repository's "ask before" list. Not: a new error code's name, a query parameter's name, a label, a test's name, which of two equivalent indexes.

Quality control under the split:

- `/slipway:build` does not tick a step whose commit body lacks the template's sections, and does not close one whose diff takes a decision of the operator's class without a line in the decisions file; the reviewer reports the omission as a finding.
- The reviewer reads the step's plan section and the decisions file.
- `docs-check` refuses a `shipped` plan while its decisions file holds an open line.
- `/slipway:ship`'s one stop takes its decisions from the decisions file, and reads from the commits only the `Review:` parts, for a finding that came back (§4.5), so the batch is short and every line in it needs an answer.
- An open line is a reason for a `to-merge` lane to stop before its merge, since a lane never marks its own (§4.2). `docs-check` does not refuse it while the lane is open: steps write such lines as they go.
- The pull request's comments and the decisions file together are the lane's record.

### 4.4 `/slipway:build` on Claude Code's own primitives

The loop is defined in frontmatter and agent bodies, not described in prose for a general-purpose subagent to follow:

- `step-builder` is an agent: `model` set explicitly (§6), `tools` without `Agent` (a builder never reviews its own diff) and without `Skill`, `maxTurns` bounded. Its brief, `slipway lane --step`, prints the `.claude/skills/<name>/SKILL.md` path of each conventions skill the config names for the paths the step touches, or that the repository does not keep it; the builder reads each with Read and names a missing one in its report. With no Skill tool, Claude Code's skill listing is not part of its load (§7), and a conventions skill kept only in a plugin or in user scope cannot reach it. The brief prints the plan's header, then its `## Constraints` section, then the step's section, so a constraint such as "no ceiling rises" reaches the builder without the rest of the plan. Its body is the build procedure: orient on **the step's section** of the plan and its constraints, not the whole plan; read the records the step names; implement; `slipway run check` as the loop; `slipway run step-check` green, and the tests the step's `Done when:` names; tick the box; commit with the note in the body; push. Its body stays under 4 KB, frontmatter aside.
- **A step is tested for what it changes; the gate runs the rest.** Beyond the step check and the tests its `Done when:` names, the builder runs a test only when it can name the changed code that test covers, and says so under `Step check:`. After findings it runs the step check again, and of the other tests only those the fixes reach. So `scope` has a step's `Done when:` name the step's own test files, never a command the gate already runs whole, such as the full browser suite.
- The `build` skill is the orchestrator and keeps the main context's tools. For each unchecked step: `Agent(step-builder)`; when its report arrives, the review — `code-reviewer`, `adr-reviewer` or `security-reviewer` by what the diff touches, one per part when the plan names parts, launched together; confirmed findings go **back to the same builder** by message, which already holds the step in context, and it re-runs the step check and pushes the step's one findings commit, `fix(<scope>): D<n>.<k> review findings`. A step is its commit plus at most that one. Then the next step.
- **Reviewers launched together do not repeat each other.** Each prompt names the others and what they cover: records, security, or correctness and tests, and their paths where the plan names parts. A reviewer leaves a finding in another's part to that one, unless it breaks something the other would not look for. All three look for a decision of the operator's class with no line, so where they run together that one is the `code-reviewer`'s. Each has five findings to give, and one spent on what another reports is lost.
- **Owed reviews come first**, also when every step is built. A ticked step with no `D<n>.<k> reviewed:` comment was interrupted after its build, and it gets its review and its comment before a new step is built or the lane is called built; otherwise an interrupted last step would reach the ship unreviewed.
- **The comment's first line** is what a later run and a script read: `D<n>.<k> reviewed: clean` or `D<n>.<k> reviewed: <m> findings, fixed in <hash>`, ending in `; security: <m>` when the security reviewer ran, `<m>` its own confirmed findings, 0 when it had none. The findings commit names each finding's reviewer, so the count survives an interruption. `slipway forge comments` prints those first lines; anyone may comment on a public repository's pull request, so `build` and `ship` read them with `--mine`, which prints only those of comments the signed-in account wrote, and nobody else can make an owed review look done. The price is that a step reviewed from another account may be reviewed again. Under `forge: none` every recorded comment is the clone's own.
- **A fix-forward with nobody there**, `--fix <file>`: the file says what to fix, a red gate's output for one, or asks for a merge of the default branch whose conflicts need reading. After the owed reviews, its text goes to a new `step-builder` that builds no step and ticks nothing, and commits `fix(<scope>): D<n> auto — <what>`, the merge itself where one was asked for. It writes no decisions line and amends no record or plan: a fix that needs either is reported, not made. It is reviewed once, as a step is, its findings fixed in `fix(<scope>): D<n> auto review findings`, and its comment begins `D<n> fix reviewed:`. A merge is reviewed by `git show --remerge-diff`, what its resolution changed, not by all it brought in. A fix with no such comment is owed its review, like a step, or only the comment when its findings commit is there.
- Agents run in the background, which is Claude Code's default and, in an interactive session with fork mode on, the only way: the orchestrator starts one, ends its turn, and the completion notice starts the next turn. No builder is started while one is running. `ship`'s gate runner and fix-forwards go the same way. Under `claude -p` Claude Code stops background work ten minutes after the last turn, so a run whose steps take longer sets `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` to `0`. Where the agent call itself returns the report (background tasks disabled, `--bare`), the skill goes on in the same turn.
- State is the plan's checkboxes and git, so an interrupted loop resumes with the same command.
- Stopping rules: one retry for a transient failure; stop on a blocker or the "ask before" list; never run checks in the orchestrator's context.
- CI follows the lane's `CI:` header (§4.6). `on`: the builder reads the last run on the branch before it builds and fixes forward. A run still going then is read once more before the step's commit, without waiting; red by then, it is fixed forward first. Either fix is a commit of its own, `fix(<scope>): D<n>.<k> CI — <what>`, and is reviewed with the step: its subject names the step, so the range of a review still owed after an interruption, which starts at the step's first such commit, holds it too. Only a fix whose builder was cut off before the step's own commit is in no step's range, since the step is then built anew on top of it. `at-ship` or `off`: the builder puts `[skip ci]` in the commit body and the step is proved by the step check alone.

### 4.5 `/slipway:ship`, nine steps

1. In the lane's checkout, entering its worktree where the session is elsewhere (§4.2), every step ticked and every step and `--fix` fix-forward reviewed (§4.4), or stop and say which is not.
2. Merge the default branch in; conflicts in generated files are resolved by regenerating.
3. **The one stop**: the open lines of the decisions file and the operator's own items (browser walks, deployments), in one batch. Overturned lines are fixed forward now; every line is marked. The same message offers a rule for a finding that came back: `git log` gives the `Review:` part of this lane's findings commits and of the last twenty on the default branch, and one of the same kind in an earlier lane, which no rule in force covers, is offered as a rule line that the operator takes, changes or declines. A rule reaches every later builder through its digest; a list of findings beside the records would be one more thing each step loads. Under `merge: squash` the default branch may not have those commits; the ship compares with what is there and says so.
4. A rule taken in step 3 is written first, as `writing-a-record.md` says (§4.1): a line in a record the lane's plan already names, whose amendment window is still open (§2), or a new record. Regenerate digests; records read `accepted`; the row moves to `SHIPPED.md` with its date (§4.7); one changelog line; `slipway docs-check`, and no other check, since step 5's gate is the ship's one proof; commit and push — without `[skip ci]` when the lane's `CI:` is `on` or `at-ship`, so this is the one run an `at-ship` lane gets.
5. The gate, on that commit. `slipway run --last-green gate` is asked first, and where that commit already has a green gate, as after a ship that was cut off, none is run again, except in a `to-merge` lane, where it never says so (§14). Otherwise `slipway run gate`, under the lock, which the gate-runner runs in the foreground with the Bash tool's longest timeout; a run the tool cuts off is `BLOCKED: timed out`, and the operator runs the gate and gives the result. Then the other machine items of the definition of done. Red in what the lane reaches: fix forward, re-run. Red only outside the lane's reach: say so and ask. With `CI:` `on` or `at-ship`, wait for the run on the same head after the gate has ended; a red run is fixed forward the same way.
6. One pull request comment: the commands, their counts and durations, what `slipway report D<n> --times` prints (§14), the machine, the run's result or that the lane ran with `CI: off`.
7. Mark the pull request ready and merge it with a merge commit through the forge adapter. Where the session's permission layer refuses, hand both commands to the operator and continue on "merged". With `forge: none`, leave the worktree first, since Claude Code refuses git on the main checkout from inside it, then merge locally with `--no-ff` and push; the merge names the lane, `slipway forge merge --branch <lane branch>`, since the main checkout is not on it.
8. Tag the merge commit with a one-line annotation pointing at the pull request; the evidence lives in the comment, not the tag. The tag's name comes from the config: `<tagPrefix>-D<n>` by default, or, where a `release` block is set, the ship first bumps the version in `release.versionFile` (and each file under `release.also`) in step 4's commit — the plan header's `- Release: patch | minor | major` line says which part, asked at scope — and tags `release.tag` with it, `v0.2.0`. A repository that is a published artefact is versioned by semver, not by deliverable number, and the two are never both tags on one commit. Where the repository is a Claude Code plugin, with a `.claude-plugin/plugin.json` at its root, a release gets a second tag on the same commit, annotated the same way: `<plugin name>--v<version>`, the name Claude Code resolves another plugin's version range against (§13.3). Both names are checked, here and on origin, before either is made. Under `forge: github` a release tag also gets its GitHub Release, marked latest, its notes the version's changelog section, so the version has a page to link to; a `<tagPrefix>-D<n>` tag and the plugin's second tag get none. The bump in step 4 renames the changelog's `## Unreleased` heading to `## <version> — <date>`, and refuses a changelog without one; `slipway release notes` then writes that section to a file and prints the release's title, `release.title` with `{version}` and `{tag}` filled — the tag itself by default. The tag and the release are on the merge commit, never on the ship commit.
9. The session leaves the worktree it entered with `ExitWorktree`, keeping it; one that started there has nothing to exit. Then `slipway worktree remove D<n>`, run from the main checkout or the lane's worktree, brings the local default branch up to origin, with a fast-forward pull where a checkout has it and a fetch into it where none does, then deletes the branch and the worktree. On Windows the shell of a ship session that started in the worktree stays inside it and keeps its emptied folder; the command leaves that folder and names `slipway worktree clean D<n>`, with the `rmdir` that deletes it after it, and the ship ends by giving the operator `slipway worktree clean D<n>` to run from the main checkout once this session is closed. The operator runs it; the ship never does. If fewer than two `planned` rows remain, offer `/slipway:plan`, else `/slipway:scope`.

**`--prepare`** is the ship of a lane run alone, as far as a session takes it: steps 1, 2 and 4, ending with the ship commit pushed. It asks nothing, offers no rule, marks no decisions line, and runs no gate, comment, merge or tag, which a script does without a model ([0006](adr/0006-the-process.md)). Whatever the operator would have been asked ends it before the ship commit, with the reason: any `stop:` line of `slipway lane D<n> --stops` (§4.2), an open decisions line among them, a definition-of-done item a machine cannot run, a step not built, a step or fix-forward with no reviewed comment by the signed-in account, a merge conflict outside the generated files, a `docs-check` failure that is not the ship's own. The stop check is read after step 2's merge, so that what the merge brought is not taken for the lane's change, and before step 4 writes the version file; its lines count and not its exit code, which is 0 for a lane that is not `to-merge`. A session that ends early leaves nothing uncommitted, and the operator finishes the lane with `/slipway:ship`.

### 4.6 CI as a per-lane setting

CI is neither always on nor always off: some projects pay for it, some lanes want it. The switch is a line in the plan header, since the plan is already the lane's own document:

```
- CI: on | at-ship | off
```

- **`on`** — steps push normally; `/slipway:build` reads the last run of `ci.workflow` before each step and fixes forward; `/slipway:ship` waits for the run on the ship commit beside the machine's gate. Needs a forge that can read runs.
- **`at-ship`** — steps push with `[skip ci]`, so no workflow starts; the ship commit goes without it, so exactly one run proves the merged tree.
- **`off`** — every commit carries `[skip ci]`; the ship comment says no run was made. The only value under `forge: none`.

`[skip ci]` is honoured by GitHub Actions, GitLab CI, Azure Pipelines, CircleCI and Buildkite; Jenkins needs a plugin for it. A CI system that ignores the marker turns `at-ship` and `off` into `on` for cost, which the operator should know when choosing the default.

The default comes from the config (`ci.default`), and `/slipway:scope` asks it in the decision batch, unless `ci.ask` is `false`: it then takes the default and names it in its one message ([0009](adr/0009-a-lane-s-environment-and-ci-by-flag.md)). The line stays the one place that says a lane's value. It may change mid-lane, since each step reads the header when it starts: `--ci <value>` on `/slipway:build` and `/slipway:ship` runs `slipway lane D<n> --ci <value>`, which writes the line in the lane's checkout and nothing else, and commits the plan, `docs(plan): D<n> CI <value>`, before anything else. That commit carries `[skip ci]` unless the new value is `on`. With the value already there nothing is written, and what a run that was cut off left uncommitted or unpushed is committed and pushed: the command prints `not committed:` with the plan while the last commit has another value. It refuses a value it does not know, a lane that has shipped, a checkout of another branch, anything but `off` under `forge: none`, and a plan with any other change that is not committed, such as the tick of a builder that was cut off, since the commit takes the whole file. The pull request's body does not state the value, since nothing would bring it up to date.

The value is the line's first word, so a note may follow it, for `docs-check`, the command and `slipway auto` alike. No default stands in for a line that is missing or has another word: `docs-check` refuses the plan, and `slipway auto` stops the lane, except under `forge: none`, where there is no run to make.

The flag is the operator's: `--prepare` refuses it, and a session of `slipway auto` that writes the line stops its lane (§4.2).

What runs on a push to the default branch is the repository's workflow to say, never a lane's value. `ci.main` says whether Slipway looks at it: with `on`, `slipway auto` waits for that run after a merge (§4.2).

A project that relies on local runs alone sets `ci.default` and `ci.main` to `off` and `ci.ask` to `false`. Its lanes' one proof is `slipway run gate` on the ship commit. `ci.main` starts and stops no run: a workflow that runs on pushes there is changed in the repository.

A forge's "required status check" protection blocks the merge of a lane that is `off`: every commit says `[skip ci]`, so the check never reports, and the ship's own gate does not stand in for it. A project whose lanes may be `off` leaves that protection off; an `at-ship` lane meets it with the run on its ship commit. A lane that must have CI enforced by the forge can use a distinct branch prefix a ruleset targets, which v0.1 does not start with.

### 4.7 The ledger, split by what reads it

The ledger is the file every process command reads first, so its size is paid on every command. In its first home it reached 70 KB, most of it not the ledger: a 300-character scope line per row, padded by the formatter, and a build plan grown into a second planning document. Slipway's ledger is three files from the start:

- **`docs/plan/README.md` — the ledger proper.** The header with the tag prefix, the four rules, the window sentence, and a table of three narrow columns: the number linking to its plan, the title, the status, for the `planned` and `in progress` rows alone. A few kilobytes; what the commands read. A `planned` row whose plan is not yet written carries its one-line scope in `ROADMAP.md`.
- **`docs/plan/ROADMAP.md` — the build plan.** Tracks, what each deliverable needs, the order, the candidates, what blocks a stage. `/slipway:plan` owns it; `/slipway:scope` reads one row's entry when it cuts a plan; nothing else reads it.
- **`docs/plan/SHIPPED.md` — the shipped rows**, with their dates, where `/slipway:ship` moves a row.

Each has its own ceiling in `docs-check`. The end state, built for v0.2: the table is **generated from the plan files' headers**, with `docs-check` refusing it stale, so each lane edits only its own plan file and the ledger stops being a merge surface — which is what makes a branch-first `scope` conflict-free. `slipway ledger generate` takes a row from its plan while the plan's `Status:` is `planned` or `in progress`, none from a `shipped` plan, and, for a `planned` row whose plan is not yet written, the row from its `### D<n> — <title>` entry under the roadmap's `## Planned`, which `/slipway:plan` writes; it replaces the table's rows and nothing else in the file. Two lanes that change adjacent rows still meet in a textual conflict when one merges the other's ship; the conflict is resolved by regenerating, never by hand, and the comparison is of rows, not bytes, so a formatter's padding is no matter. A row in the table with no plan, no roadmap entry and no shipped row is refused rather than dropped, since the table would be the only place its title is written. Structured data (a JSON or YAML ledger rendered to Markdown) was considered and declined: it buys little over a generated table for fifty rows, and the registry-less answer of spec-kit and OpenSpec — the folder listing is the ledger — only works where nothing cross-references rows.

## 5. One record for the process, one source for the digests

### 5.1 The process record

Slipway ships **one process record** as a template, about 120 lines, stating the whole method as §2 and §4 have it: lanes from branches, the step check, one review, decisions, the ship, the plugin as the carrier, byte budgets. `init` copies it into a consuming repository as its first record, so a session wanting "the rule" finds one record and one short skill. The template states the process as this repository's own process record does, [0006](adr/0006-the-process.md): a step's one findings commit, the gate on the ship commit as the merge's proof, branch-first plan and scope, and what a lane run alone does differently. The Autonomy rule, which this repository keeps in [0005](adr/0005-a-lane-runs-alone-only-as-far-as-its-plan-says.md), stands in the template's own text. A test holds the template's `## Rules` to that record's, so the two cannot drift. A repository already on the plugin takes a new version of the process by superseding its own process record at a lane boundary. A repository that already runs the method on a chain of records supersedes the chain with this record, whole, and regenerates its process digest from it — under 8 KB where the chain's digest was 46.

### 5.2 Rule lines live in the records

A record that governs code carries a `## Rules` section: one list item per rule — the topic in bold, the rule's text as a digest line prints it, then `(with: <ids>)` for any further record the line cites and `(areas: <slugs>)` for the digests it joins. The generator reads the records folder, takes the `## Rules` of every record whose status is `accepted`, writes one digest per area in record order, and refuses a line over 120 words. The records stay the source of truth; there is no second file to write. Accepting a record is one status flip, and its rules reach the digests at the next `slipway digest`.

A digest reaches Claude through a rule file in `.claude/rules/`. The general digest's loader, `slipway.md`, imports it with `@` and loads in every session. An area's loader, `slipway-<area>.md`, carries the area's `paths:` and the digest's text **inline**, written by `slipway digest` beside the digest and refused stale by `docs-check` like it; Claude Code loads it when it first works on a file in the area. An import would not do there: Claude Code reads a rule's `@` imports at session start even when the rule has `paths:` — measured at v0.2 ([measurements](measurements.md)) — so every area's digest would be in every session. A loader written by v0.1 imports its digest; the next `slipway digest` rewrites it.

## 6. Models by role

| Role | Model | Effort | Why |
| --- | --- | --- | --- |
| `plan`, `scope` (conversation, decisions) | the session's (`inherit`) | default | The highest-leverage judgement in the loop; the operator picks the session model with `/model`. |
| `build` orchestrator | the session's | the session's | A skill's `model` and `effort` hold for the turn it is typed in, and the loop runs over many turns, each started by an agent's completion notice (§4.4); a pinned model would hold only until the first builder is started. No code is in its context, so what it costs is short reports. |
| `step-builder` | `opus`, set explicitly | high | Builds code; `inherit` would take the orchestrator's model, so the agent names its own. |
| `code-reviewer`, `adr-reviewer`, `security-reviewer` | `opus` | high | Review is the one pass; strong, but a bounded diff does not need the top tier. |
| `gate-runner` | `haiku` | low | Runs commands and reports pass or fail with the failing output only. `omitClaudeMd: true`: its prompt holds all it needs, so it starts without the `CLAUDE.md` files and their rules. |
| `adr-author` | `inherit` | default | Writes records; runs inside `scope`. |
| Mechanical steps (digest, ledger row, tag) | none | — | Scripts. A skill step that is a command should be a command. |

Two cautions from the docs: a subagent on a different model does not inherit the session's effort, so each agent sets `effort`; and `CLAUDE_CODE_SUBAGENT_MODEL` does not override an agent's own `model` unless `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`, which is the knob for an all-Sonnet cheap day.

## 7. The budget

The method's first home is the baseline. The ceilings are what `docs-check` and the plugin's tests hold, set so that a step reaching one area stays under 40 KB of fixed load even with every file at its ceiling; the measured column is two lanes on the scratch repository at v0.2 ([measurements](measurements.md)). `slipway report` prints a step's fixed load, file by file, and `--check` fails it over 40 KB; v0.2's done-when is that figure under 40 KB. What a step costs in time is `slipway report D<n> --times` (§14).

| What a fresh step builder loads before reading code | Baseline | Ceiling | Measured at v0.2 |
| --- | --- | --- | --- |
| Always-on: `CLAUDE.md`, the general rule loader | 6 KB + 1–4 KB | 4 KB + 1 KB | 0.3 KB + 0.15 KB |
| The procedure | a loop prompt 1.5 KB + a step skill 13.2 KB | `step-builder` body 4 KB | 3.6 KB |
| Process rules | a 46 KB digest | ≤ 8 KB | 1.8 KB |
| Area rules | 14–62 KB per area, more when adding to a shared list | ≤ 12 KB per area the step's paths reach, a 120-word cap on new lines; inline in the loader, so no other area's (§5.2) | 0.2–0.45 KB |
| The plan | the whole file, 20–40 KB | the header and the step's section, about 4 KB | 0.9–1.2 KB |
| Conventions skills | in the step skill | about 6 KB, the repository's own, read from the paths in the brief | 0.5 KB |
| Fixed load | ≈ 120 KB, up to 200 KB | ≤ 40 KB for a step reaching one area | 7.7–8.2 KB |
| Skill descriptions every session carries for the process | 6 skills × up to 1.5k characters | 0 (`disable-model-invocation`) | 0 |

The process's prose measured about 2.5 bytes a token, not the four first assumed, so 40 KB is about 16k tokens and the measured load about 3k. Claude Code's own load for a subagent with the builder's tools — its system prompt, tool definitions and environment — came to about 12k tokens on the same runs and is not Slipway's to cut. The session's skill listing, about 21 KB on the D1 run, was part of it while the builder had the Skill tool; the builder now has none and reads its conventions skills from the paths in its brief (§4.4), so the listing is not part of its load.

The records a step names and the spec are unchanged and are the right thing to spend tokens on.

The 40 KB total is the one thing `--check` fails on. Below the total the report warns, one line each, when a part passes its share of the target: the step's text past 4 KB, the procedure past 4 KB, the process rules (the general digest, inside the always-on part) past 8 KB, and each area's rules past 12 KB, held per path-scoped rule file the step reaches, so two areas within their shares do not warn together and a folder's `CLAUDE.md` on the way to the paths is no area's rules. A warning names the part, or the rule file, its bytes and its share; it says where the budget went, not that the step failed, as D6.1's 5 KB step showed. After the total the report lists the user's own memory, `~/.claude/CLAUDE.md` with its imports, the rules in `~/.claude/rules` without `paths:` with theirs, and the imports of those with `paths:`, which load at session start, with their bytes, which every session loads but Slipway does not write, so it is shown and never counted. A last line names what the report cannot measure, Claude Code's own system prompt and tools, MCP tools, other plugins' skills and auto memory, and points to `/context all`, which shows them in a live session.

## 8. Decisions taken

Each was put with a recommendation and taken as recommended, unless noted.

1. **Name and namespace.** `slipway`: the repository, the plugin's `name` and the marketplace's. The commands are `/slipway:<skill>`, the runner `slipway run`, the environment variables `SLIPWAY_*`, the config `slipway.config.json`.
2. **Distribution.** A plugin repository that is its own marketplace, pinned by version in each consumer. Public under MIT, like spec-kit, OpenSpec and the other frameworks of this kind.
3. **CI per lane** (§4.6). A `CI: on | at-ship | off` header line, the default from the config, asked at scope.
4. **Where a step's narrative goes** (§4.3). The commit body in a fixed template, posted as one pull request comment per step; no append-only notes file.
5. **Where a step's decisions and owed items go** (§4.3). `docs/plan/<n>.decisions.md`, editable, one line each, marked at ship, checked by `docs-check`.
6. **History files.** None; the pull request is the lane's story.
7. **Default of `build`.** All remaining steps; `--one` for a single.
8. **Reviewers' model.** Opus, high effort.
9. **Product-specific builder agents.** Folded into the conventions skills the builder reads; the plugin ships one `step-builder`.
10. **Tags.** `<prefix>-D<n>` with a one-line message by default; a `release` block for a repository that is a published artefact, this one first; from v0.6 the ship also tags a plugin repository's release `<plugin name>--v<version>`.
11. **The plugin's own framework.** Plain Claude Code with the built-in `/ship` until the plugin can run itself (§9).
12. **The ledger** (§4.7). Three files from the start; generated from plan headers at v0.2.

## 9. Roadmap

The repository works in two stages, because the plugin cannot run itself before it exists.

**v0.1 — the simplified process, built from this document.** The plugin is written from the design, not extracted from another repository; the method's first home is reference reading only, for what each step does in practice and which edge cases its tests guard. It is built under plain Claude Code, because it cannot run itself before it exists: conventional commits on short branches, the built-in `/ship` to commit, open the pull request and watch it, `/code-review` on the diff. The gate is `node --test` and `claude plugin validate . --strict`, in a workflow that runs in seconds, so CI is simply on. Releases are semver tags. The content is §4 directly: the six commands — `plan`, `scope`, `build`, `ship`, `adr`, `init` — under their byte ceilings (§4.1); the agents of §3.2 with models by role (§6); lanes from branches (§4.2); the narrative in commit bodies and the decisions file (§4.3); `build` on Claude Code's primitives (§4.4); `ship` in nine steps with `release` (§4.5); `CI:` per lane (§4.6); the three-file ledger (§4.7); the scripts behind `slipway` and the config schema; the repository as its own marketplace; and the two spikes of §11 first. Done when `claude plugin validate . --strict` and `node --test` are green; when one throwaway deliverable in a scratch repository is taken through `/slipway:init`, `plan`, `scope`, `build` and `ship` end to end, once with `forge: none` and once with `forge: github` on a private scratch repository; and when `/slipway:init --brownfield` has run on this repository with the config below in place. Tag `v0.1.0`.

**v0.2 — measured, developed with the plugin itself.** From the end of v0.1 every change to this repository is a lane run on the plugin, loaded with `claude --plugin-dir ../slipway-plugin` from a separate worktree of `main` (`git worktree add --detach ../slipway-plugin origin/main`) and refreshed between lanes, not from the working copy: Claude Code treats every file under a plugin dir as sensitive and refuses edits to it (§13.2). Two changes make v0.2. The ledger table is **generated from the plan files' headers**, with `docs-check` refusing it stale (§4.7's end state), so the ledger stops being a merge surface and a branch-first `scope` is conflict-free. And the ceilings come down to measured figures: the first lanes on v0.1 record their steps' wall time, the builder's token use and `slipway report`'s fixed load; the numbers go in the changelog and [measurements](measurements.md), and the ceilings of §4.1 and §7 are lowered to what was measured. Done when a deliverable of this repository is scoped, built and shipped with the generated table and `slipway report` prints a step's fixed load under 40 KB; tag `v0.2.0`.

Three kinds of consumer prove §12's claims: this repository, from the end of v0.1; the method's first home, the first brownfield consumer, when it adopts Slipway by §13.5; and a new repository of the operator's own, the second greenfield case.

This repository's own config, the simplest consumer there is and the reference example in the README:

```json
{
  "version": 1,
  "defaultBranch": "main",
  "forge": "github",
  "docs": {
    "records": "docs/adr",
    "plans": "docs/plan",
    "digests": "docs/rules",
    "specs": null
  },
  "lane": { "branch": "lane/D{n}", "worktree": "../{repo}-D{n}" },
  "commands": {
    "check": "node --test",
    "step-check": "node --test",
    "gate": "node --test && claude plugin validate . --strict"
  },
  "ci": { "default": "on", "workflow": "test.yml", "main": "on" },
  "merge": "merge-commit",
  "release": {
    "tag": "v{version}",
    "versionFile": ".claude-plugin/plugin.json"
  },
  "areas": {
    "skills": { "paths": ["skills/**"] },
    "agents": { "paths": ["agents/**"] },
    "scripts": { "paths": ["scripts/**", "bin/**"] }
  }
}
```

No lane setup, no lock (one worktree at a time is enough here), `CI: on` because a run costs seconds, and a `release` block so that a shipped deliverable is a plugin version. Its records are few — the process record as the first, then one per decision that would be expensive to reverse: the config schema, the forge adapter's four verbs, the commit-body template.

Two things to know about dogfooding. The plugin a session runs is the one in the worktree of `main` (§13.2), so a skill or agent definition a lane edits keeps its old text until the lane ships and that worktree is refreshed — a nuisance, not a hazard, and also how a skill that reads badly in practice gets caught. And a lane here may touch the very skill that is running it. Every lane shares that one worktree, so it is refreshed only when no lane is open; that is what makes a lane run every step, in whatever session, under the skills it started with, and the next lane take the new ones.

## 10. Risks

- **A plugin is one more repository to version.** Mitigated by pinning: a consumer takes a new process version on purpose, at a lane boundary.
- **Fewer machine checks on lanes.** Two lanes amending one record is a warning the operator can ignore. Accepted knowingly: lanes are chosen by the operator from the roadmap, and record disjointness has never been the thing that failed.
- **Narrative in commit bodies cannot be corrected.** A wrong sentence in a commit stays; a correction is one more commit or a pull request comment. Only text that never changes state goes there; everything that does lives in the editable decisions file.
- **A pull request comment is the forge's, not git's.** The step comments go if the repository moves hosts. The commit bodies and the decisions file carry the same facts in the tree, so nothing load-bearing depends on the comments.
- **`CI: off` lanes merge without a remote proof.** Accepted knowingly; the ship comment says so in so many words, and a workflow that runs on pushes to the default branch still proves those where the repository pays for it.
- **`context: fork` and `skills:` preloading are recent features.** Declare the minimum in `plugin.json`'s `engines.claude-code` and have `init` check `claude --version`, since enforcement of `engines` is not documented.
- **Each clone installs the plugin by hand once.** A committed `enabledPlugins` entry does not download anything; a collaborator who skips the README's setup line sees the process commands missing. Accepted: it is one command, and `init` writes it into the README.
- **The plugin's cache path changes per version.** Nothing in a consumer may hard-code it; the skills use `${CLAUDE_PLUGIN_ROOT}` and the Bash and PowerShell tools use `slipway` from `bin/` on `PATH`.

## 11. Stack-agnostic

The test applied to every mechanism: **would a Python service with pytest and GitLab, a Rust crate with cargo and no forge, or a Rails app on GitHub adopt it without editing the plugin?** Each row is an assumption the method carried in its first home and what Slipway does about it.

| Assumption | Slipway's answer |
| --- | --- |
| One package manager as the way to run anything | **Config.** Commands come from `slipway.config.json`; skills say `slipway run <name>`; the plugin's own verbs are `slipway <verb>`. |
| A build system's cache as the proof, and its graph to find what a change reaches | **Split.** The plugin computes changed paths from the proved tree; the repository's `step-check` command decides what they reach. The rule becomes "a cached result is a proof; nothing bypasses the cache", true of any cached runner or of none. |
| A test runner's "related files" mode | **The repository's.** A stack without one names its whole test command and runs more than it reaches. |
| A database per lane, created by a repository script | **`lane.setup`**, a repository command run once per lane worktree with `SLIPWAY_LANE` and `SLIPWAY_BRANCH`; the plugin knows nothing about databases. |
| A lock around the heavy commands across worktrees | **Config.** A file lock in the git common directory, cross-platform; which commands take it is `locks`. A repository with one worktree lists none. |
| A formatter run over generated files before a byte-for-byte comparison | **`commands.format`**, optional, run after generation and before the comparison. No formatter: the generator's own output is compared. |
| `gh` for pull requests and runs; one CI workflow by name | **The forge adapter** with four verbs; `ci.workflow` names the workflow; `none` ships without a pull request. GitLab is a later adapter. |
| `[skip ci]` to spend no CI minutes | **Neutral with a caveat.** Honoured by GitHub Actions, GitLab CI, Azure Pipelines, CircleCI, Buildkite; not by Jenkins without a plugin. |
| `main` as the default branch | **`defaultBranch`.** |
| `docs/adr`, `docs/plan`, `docs/rules`, `docs/specs` | **`docs` paths**, with those as defaults; `specs` may be `null`. |
| The record format: status and date lines, Context, Decision, Consequences, Alternatives, Rules | **The plugin's convention, deliberately.** It is the method, not the stack. A brownfield corpus in another format (MADR, Nygard) is read as records without rules until a lane touches one and adds `## Rules`. |
| Bundle size budgets | **The repository's gate.** The plugin never names them. |
| Monorepo areas and a digest per area | **Optional.** `areas` absent means one digest and one rule loader. |
| Conventional commits with a templated body; a merge commit at ship, never squash | **The plugin's convention.** `merge: merge-commit \| squash` is configurable; with `squash` the step commits vanish from the default branch, so the narrative then lives in the pull request comments and the decisions file only, and the skill says so. |
| Node to run the scripts | **The one runtime requirement.** Node 20 or later, no packages. Claude Code's native installer does not need Node, so a machine may lack it; `slipway` says so plainly and `init` checks. No fallback: the ledger and digests are not maintained by hand. |
| Windows: line endings, process trees, shells | **Exec-form hooks** (`node` with `args`, no shell); the runner spawns through the platform shell; no `sh -c` in any skill. LF normalisation is the repository's `.gitattributes`. |
| Byte budgets for governed files | **Defaults for the plugin's own files and the ledger**; a repository adds its own entries. |
| Behaviour specs with `Proved by:` test paths | **Optional.** The check is file existence; off when `docs.specs` is `null`. |
| Agents that know one product's layering | **The repository's.** `step-builder` reads whatever skills the area names. |

What remains opinionated, and should: the method itself. Records with an amendment window, one-page plans whose done-whens are commands, one bounded review per step, decisions asked at scope and provisional in a step, a branch and a pull request per deliverable. A team that does not want those does not want this plugin; a team that does can run it on any stack that can name one command that proves its tree.

Two things only a live run settles, and v0.1 spikes first: whether a `bin/slipway` shim without a file extension runs on Windows under the Bash tool's Git Bash (the docs say `.cmd` and `.bat` shims cannot be spawned in exec form, which is a different path), and how `${CLAUDE_PLUGIN_ROOT}` behaves in a skill that is forked into a subagent. Both held (docs/spikes/). The Windows PowerShell tool gets the same `bin/` on its `PATH` but cannot run an extensionless file, so v0.2 adds `bin/slipway.cmd` beside it (§13.1).

## 12. Greenfield or brownfield?

**Greenfield gets the whole method on day one; brownfield gets the loop on day one and grows the records by touch.** Both work; the difference is where the value shows up.

| Dimension | Greenfield | Brownfield |
| --- | --- | --- |
| The record corpus | Starts with the process record and grows one decision at a time, each accepted at the step that builds it. Digests are small and complete. | Decisions exist, unrecorded. `init --brownfield` writes the process record and an empty ledger, adopts an existing ADR folder if one exists (read as records without `## Rules`), and `scope` writes an **as-built record** for a decision in force only when a lane touches its area. Digests start thin and fill where work happens. |
| The gate | Named at `init`; the first deliverable is the walking skeleton that makes `check` and `gate` mean something. | Often no single command proves the tree. `init` requires `check` and accepts a `gate` equal to it; the first deliverable is usually "the gate" itself. |
| Branching and merging | Lanes and draft pull requests from the first commit. | Most teams already branch and open pull requests, so the lane shape fits. Two frictions: a **squash-merge policy** (set `merge: squash`, lose step commits on the default branch, rely on the decisions file and comments) and a **required-check protection**, which blocks the merge of a lane with `CI: off` (§4.6). |
| Conventions the builder reads | Written as the stack is chosen; one skill per area. | None exist. The builder works from the code. A conventions skill is cut from the first review findings that repeat — "we keep telling it X" is the signal to write one. |
| Context budgets | Enforced from the start. | Existing documentation may be far over any ceiling. `init` records current sizes as the ceilings ("no worse than today") and the first process lane lowers them. A file a glob's ceiling reaches that is over it today, such as a long shipped plan under `D*.md`, gets its own entry at its size, since a path entry wins over a glob (§14). |
| Behaviour specs | Written with each capability. | Optional (`docs.specs: null`), or written for a capability when a lane changes its behaviour. Retrofitting specs for everything is not a deliverable worth having. |
| Risk | Over-recording: a young project writing records for choices it will reverse in a week. The amendment window and ~80-line records are the mitigation. | Under-recording: lanes that ship without a record because "it was already like that". The as-built record on touch is the mitigation; the reviewer's finding for an unrecorded operator-class decision is the backstop. |

Where each is the better fit: a **new repository of the operator's own** is the ideal case and the one the plugin is tuned for first. A **brownfield repository the operator controls** works with `init --brownfield` and the record-on-touch rule, and gains most from `build` and `ship` before it gains from records. A **brownfield repository the operator does not control** — a squash-only policy nobody will change, Jenkins ignoring `[skip ci]`, no permission to add `docs/` — is the case to decline: the loop runs, but half the method is switched off and the plugin's value is mostly the build loop, which Claude Code's own primitives give nearly for free.

## 13. The repository, the development loop, publishing

Everything below is from the Claude Code plugin documentation as read on 2026-11-26; the items a live run must still verify are marked. The machine this starts on runs Claude Code 2.1.318.

### 13.1 Layout

```
slipway/                             the repository; also its own marketplace
  .claude-plugin/
    plugin.json                      { "name": "slipway", "version": "0.1.0", "description": …,
                                       "engines": { "claude-code": ">=2.1.323" } }
    marketplace.json                 { "name": "slipway", "owner": { "name": "machxi-dev" },
                                       "plugins": [ { "name": "slipway", "source": "./" } ] }
  skills/{plan,scope,build,ship,auto,adr,init}/SKILL.md
  skills/adr/writing-a-record.md     how a record is written, read by adr, scope and adr-author
  agents/{step-builder,code-reviewer,adr-reviewer,security-reviewer,adr-author,gate-runner}.md
  hooks/hooks.json                   SessionStart → node ${CLAUDE_PLUGIN_ROOT}/scripts/orient.mjs (exec form)
                                     PreToolUse (Bash|PowerShell|Edit|Write) → node …/scripts/guard.mjs
  bin/slipway                        the command runner and the plugin's verbs, on the Bash tool's PATH
  bin/slipway.cmd                    the same runner for cmd.exe and the PowerShell tool
  scripts/*.mjs, scripts/*.test.mjs  dependency-free Node 20; `node --test`
  evals/<case>/                      prompt.md, case.yaml, setup.sh, graders/*.md: what the skills make Claude do,
                                     run by `slipway run evals` before a release (§13.2)
  templates/                         ledger.md, roadmap.md, shipped.md, record.md, process-record.md, plan.md,
                                     decisions.md, slipway.config.json, rules-loader.md, settings-fragment.json
  docs/design.md                     this document; docs/spikes/ the two spikes' outcomes;
                                     docs/measurements.md the fixed load measured on real lanes
  README.md  CHANGELOG.md  LICENSE
  .github/workflows/test.yml         node --test, `claude plugin validate .` --strict
  .github/workflows/docs.yml         builds site/ and deploys it to GitHub Pages
  site/                              the docs site: VitePress, its pages generated from the files above;
                                     its dependencies stay in the folder, the plugin keeps none
```

Facts that shaped it: `plugin.json`'s `name` namespaces every component (`/slipway:scope`). A marketplace entry's `source: "./"` points at the repository root, so one repository is plugin and marketplace at once. `engines.claude-code` exists from v2.1.323 as a declared minimum; enforcement is not documented, so `init` also checks `claude --version` itself. A `CLAUDE.md` at the plugin root is **not** loaded as context, so the one always-on sentence lives in the consuming repository's `CLAUDE.md`, written by `init`. `${CLAUDE_PLUGIN_ROOT}` is substituted inline in skill, agent and hook text but is **not** in the Bash or PowerShell tool's environment, which is why the runner is a `bin/` executable rather than a path the skill asks Claude to type. Claude Code (from v2.1.323) puts each enabled plugin's `bin/` on the PowerShell tool's `PATH` as well as the Bash tool's. Git Bash runs the extensionless `bin/slipway` by its shebang; PowerShell cannot, and finds `bin/slipway.cmd` through `PATHEXT` instead, which runs the same file with `node`. There is deliberately no `slipway.ps1`: PowerShell would pick it ahead of the `.cmd`, and a `.ps1` is refused when a Group Policy or `CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY` overrides the tool's `-ExecutionPolicy Bypass`, while a `.cmd` is not subject to execution policy. The `.cmd` is CRLF (`.gitattributes`), since cmd's `call :label` misreads LF-only files. Hooks in exec form (`"command": "node", "args": […]`) spawn without a shell and behave the same on Windows and Unix.

The repository stays the plugin root, so an install copies `docs/`, `site/` and the tests too. Moving the plugin into a folder of its own would leave them out, but it changes the marketplace source every install points at, and would save disk space only: none of those files is loaded into a session.

### 13.2 Local development loop

```powershell
git worktree add --detach ..\slipway-plugin origin/main
claude --plugin-dir ..\slipway-plugin
```

run from the repository, loads the plugin for one session without installing, from a separate worktree of `main` rather than the working copy. Claude Code treats every file under a `--plugin-dir` path as sensitive and refuses edits to it, so a session that loaded the working copy could not edit it (found on 2.1.332). Every lane shares that worktree, so it is refreshed only when no lane is open, `git fetch origin` then `git -C ..\slipway-plugin checkout --detach origin/main`, and a new session or `/reload-plugins` takes the new text; a lane thus runs on what the last one shipped, never on its own edits. `claude plugin validate . --strict` checks the manifest and every skill's and agent's frontmatter, and runs in CI. The scripts are tested with `node --test` against temporary git repositories.

None of that says what a skill makes Claude do. `evals/` does, for five rules, each a case of `claude plugin eval` on a scratch repository its `setup.sh` makes: plan commits nothing on the default branch; scope asks its decisions in one message and writes nothing first; build's orchestrator edits nothing itself, here where its builder is blocked and the temptation is greatest; a reviewer changes no file; ship stops once, with every open line, every item done by hand and the rule for a finding an earlier lane had too in one message. The graders read tool calls, files, the branches' logs and the last message; one, on scope's message, is a rubric a second model judges. Each case is one turn with nobody to answer, no remote, no `gh` and no `EnterWorktree`, so what follows an answer, a worktree or a pull request is not covered. The builder's and the reviewers' tool calls may stand in the same transcript as the orchestrator's, which is why the build case gives its builder nothing to write.

`slipway run evals` runs the suite by hand before a release, never in the gate or in CI: every case is three real sessions, paid model usage, and their scores vary. It runs no baseline without the plugin, where the commands the cases type do not exist; the report stays local and `evals/results/` out of git. Claude Code runs a case that may use Bash only inside its sandbox, so the suite needs macOS, or Linux or WSL2 with `bubblewrap` and `socat`, not native Windows; the README says how to start it there. `scripts/evals.test.mjs` runs with the other tests and calls no model: it checks the cases' format, runs each `setup.sh`, and tries each grader but the rubric on the wanted behaviour and on one it must fail.

### 13.3 Publishing

1. The version is written once, in `plugin.json`. The marketplace entry carries none: Claude Code reads `plugin.json` first, so a second copy could only drift from it. The version string is what pins consumers: they stay on it until the author changes it. From the end of v0.1 the ship bumps it and tags the release, through the `release` block.
2. A release is tagged on its merge commit. `v<version>` has the GitHub Release, and is what a consumer pins the marketplace's `ref` to. `slipway--v<version>`, on the same commit, is the only form Claude Code looks up when another plugin's `dependencies` names a version range, as `claude plugin tag` makes it. The ship makes this second tag itself from v0.6.0 on, with the first, through `slipway tag` (§4.5 step 8). A tag is never moved, so a forge ruleset that protects the release tags covers both patterns, `v*` and `slipway--v*`.
3. Consumers' `git` credentials are what clone the marketplace; a public repository needs none. SSH is tried first for the `owner/repo` form and HTTPS otherwise.
4. Releases are commits that bump `version` and the changelog; a consumer moves by `claude plugin update slipway@slipway`. Auto-update is **off by default** for a third-party marketplace, which is what a process plugin wants: a repository takes a new process version at a lane boundary, on purpose.

### 13.4 Consuming repository setup, what `init` does and what each clone does

Once per repository (the operator, or `/slipway:init` in a repository that already has the plugin loaded with `--plugin-dir`):

```powershell
claude plugin marketplace add machxi-dev/slipway --scope project
```

```powershell
claude plugin install slipway@slipway --scope project
```

The first writes `extraKnownMarketplaces.slipway` into `.claude/settings.json`; the second writes `enabledPlugins["slipway@slipway"]: true` beside it. Both are committed. To pin the marketplace itself to a tag or commit, add `ref` (or a full `sha`, v2.1.324+) under the marketplace's `source`. Then `/slipway:init` writes `slipway.config.json`, the ledger's three files with the tag prefix, the docs folders, the `.claude/rules/` loaders, the digests' deny rule in `.claude/settings.json` (§14), the `CLAUDE.md` sentence and the budget file; `init --brownfield` additionally adopts an existing records folder and sets the ceilings at current sizes (§12).

Once per clone (every collaborator, every new machine): project-level `enabledPlugins` turns the plugin on but **does not download it** — the person runs the install command once, and until then `/plugin`'s Errors tab says "isn't installed here". `init` writes this into the repository's README under "Setup". Marketplaces declared in project settings are cloned at session start only after the folder is trusted.

### 13.5 Adopting Slipway in a repository that already runs the method

A repository that already runs the method on its own skills, agents and scripts takes the brownfield path of §12, as one lane with no behaviour change:

1. The two install commands of §13.4, the committed settings, the `CLAUDE.md` sentence and the README's setup line.
2. `slipway.config.json` with today's commands verbatim. The repository's own step check and lane setup become its `step-check` and `lane.setup` commands, and the team's usual commands still work.
3. The rule lines move into each record's `## Rules` section (§5.2) as a data step: each line of the hand-kept digests goes to the record it cites, and the repository proves the move with its own word tie — the words of every rule line before the move are the words after it.
4. `slipway digest` generates the digests from those sections, and the generated files replace the hand-kept ones.
5. `/slipway:init --brownfield` writes the three-file ledger from the existing one: the `planned` and `in progress` rows to `README.md`, the shipped rows to `SHIPPED.md`, the build plan to `ROADMAP.md`.
6. The consolidated process record (§5.1) supersedes the repository's chain of process records, whole.
7. The old process skills, agents and scripts are deleted; the repository's `.claude/README.md` shrinks to what is repository-specific; its budget file loses the entries for files that left.
8. Done when the seven commands run there beside Claude's own `/ship`, which is untouched, and that lane is the first shipped with `/slipway:ship`.

## 14. Cases the first home's scripts guard

Reading the method's first home for v0.1 turned up cases its scripts and tests guard that the sections above do not mention. Each is listed with what Slipway does about it, so that none is dropped silently. "Kept" means the named script guards it and a test proves it; "declined" says why not.

**The lock** (`run`, §3.3):

- Two waiters that read the same dead holder must not both take over: the slower one would remove the faster one's live lock. Kept: a waiter takes over only under a claim it creates atomically beside the lock, re-reads the holder under the claim, and clears a claim left by a waiter that died holding it after a grace period.
- A runner killed by a signal it cannot catch (`SIGKILL`; on Windows nearly every stop) leaves its command running outside the lock, and the next waiter sees a dead holder. Kept, more simply than a watching process: the lock names the shell's process as well as the runner's, and is stale only when both are gone.
- A command that calls `slipway run` for a lock its own tree holds, the bounded wait read from the environment and refused when it is not a number, a held lock never deleted by a session: kept, as built.
- Windows reuses process ids, so a dead holder's id may name a live stranger. Declined: the lock then reads as live and the wait times out naming the holder; the operator removes it. Rare, and visible.

**The proved tree** (`proved-tree`, §3.3):

- The record is the worktree's own, in its git directory, never in the repository or the common directory; another worktree's proof is not this one's.
- Untracked files count as changed; ignored files do not.
- A record whose head is no longer an ancestor of `HEAD`, or whose tree git no longer has, is ignored rather than trusted: rewritten history proves nothing.
- With no usable record, the base is the merge base of `HEAD` with the remote's default branch where it exists, else the local one. `--base <ref>` overrides both. The first line of the output names the base and why.
- What moves the record is a green `step-check` without arguments, or a green `check` without arguments where both names have the same command text ([0008](adr/0008-what-counts-as-a-step-check-s-proof.md)). A run with an extra argument or `--base` records nothing, since it may prove less than the tree, and neither does a red one. A red `step-check`, with `--base` too, or a red `check` of the same command text, takes the record away when it ran on the recorded tree, or on one that differs from it only in `proof.documents`, so the next step check runs the command. A red docs-check in the command's place leaves the record, and so does a red run where any other path differs. The tree, the changed paths and the base are read again once the lock is held, since files may change during the wait. The record names the command that ran; one that does not is from a version before 0.9, which recorded runs with arguments too, and is ignored.
- With a usable record and no path changed since, `step-check` without arguments runs nothing: its one line names the run, its time and its head, and it exits 0. `check`, `gate` and `step-check --base <ref>` always run, and are the way to run again after a change git does not show, as an ignored `.env` or an installed package. No flag forces a run.
- `proof.documents` is empty by default, and its globs are refused by the rules of `auto.stopPaths`. With a usable record and every path changed since matching one, letter case included, `step-check` without arguments runs `slipway docs-check` in place of the command, without the command's lock, and a green one records the tree. With no usable record, or after a red run dropped it, the command runs, whatever changed: docs-check says nothing of the rest of the tree.

**The log of runs** (`times`, §3.3), which is Slipway's own:

- `slipway/runs.jsonl` in the git common directory has one line of JSON for each `slipway run`, written when it ends: the lane and its branch, the command's name and arguments, the commit checked out when the command started, whether the tree was clean then and at the end, on the same commit, when the run was started, how long it waited for the lock and how long the command ran, in milliseconds, its exit code, and whether nothing had to run. Clean is what git sees: untracked files count, ignored ones do not, and with a file git was told not to look at (`assume-unchanged`, `skip-worktree`) no tree is clean, since an edit of it would not show. It is in the common directory because a lane's worktree is removed at its ship. Nothing sends it anywhere, and nothing shortens it.
- The arguments are kept as they were given and for good, in a file only its owner can read (on Windows, whoever can read the folder). Left out of them are the value of an option whose own name says it is a secret, as `--token=…`, the value of an environment variable whose name says so, and a password in an address. That does not catch every secret: one that must not be kept belongs in the environment, not in an argument.
- A line that no run can have written, by its name, its time or its numbers, is not read, so the report, which the ship posts, prints no other text of the log.
- A run that never had the lock is logged with no exit code, on the commit it waited on. One whose runner was killed by a signal it cannot catch is not logged, and neither is a name the config does not have. A run that another one started, as a gate that calls `slipway run check`, is logged with that one's name. A log that cannot be written is a warning: the command's exit code stands.
- `slipway report D<n> --times` gives each step's commit, and its findings commit, the runs that ran on the commit before it, which are those since that commit. The lane's other runs, as the ship's gate, are listed together after them. A run another one started is left out, since its time is in that one's. The total stands beside the building time, the sum of the commits' `Time:` lines. It finds the commits on the lane's branch or, once that is deleted, on the default branch, by their subjects, so after `merge: squash` it has the total alone.
- `slipway run --last-green gate` takes only a run of `gate` without arguments, on the commit checked out, with a clean tree before it, after it and now. A red run of the whole gate on that commit, later than the green one, takes it away, as with the step check's record.
- It exits 1, whatever the log holds, in a lane whose plan is `to-merge`, or was in any commit, or has an `Autonomy:` line it cannot read; and where no branch is checked out or no plan is of that branch. Anything that runs in the repository can write to the log. In a `to-merge` lane the ship commit is made by a session nobody watches, which knows its hash, and the operator may be given that ship to finish: the gate then runs. In every other lane the operator's own session makes the ship commit, after the sessions that built the lane have ended, and the log is trusted there. `slipway auto` keeps a log of its own (§4.2) and never asks this one.

**Digests** (`rules-digest`, §5.2):

- A rule's `(with: …)` naming a record that does not exist or is not `accepted` is refused, except a `superseded` record cited by a record that supersedes it, directly or down the chain, read from either the successor's `- Supersedes:` line or the parent's `superseded by` status; and so is an `(areas: …)` naming an area the config does not have. A line with no `(areas: …)` joins the general digest; a line may join several.
- Supersession by a delta. The first home kept a delta-superseded parent's rule lines in force "as carried by" the successor, which took a parser for which references in a status line are successors and which are prose. Declined: in Slipway only `accepted` records contribute lines, and a successor that leaves some of a parent's rules standing carries those lines in its own `## Rules` with `(with: <parent>)`. The parent's body stays untouched; the generator reads one status.
- An accepted record with no rule line was refused there. Declined as a refusal, since not every record governs code; the `adr-reviewer` reports an accepted record that governs code and has no `## Rules`.
- The 120-word cap was grandfathered for older records by number. Kept by diff instead of by number or date: `docs-check` refuses an over-long line only in a record the current branch adds or changes against the default branch, so a brownfield move (§13.5 step 3) carries old lines as they are.
- Committed digests that differ from the generator's output, after `commands.format`, are refused: kept, as §3.3 says.

**The ledger, plans and decisions** (`docs-check`, §4.3, §4.7):

- A ledger without its tag line, a row whose plan link does not resolve, a plan without the header lines `scope` writes: refused.
- A ledger table that differs from what the plans' headers and the roadmap's planned entries generate: refused as stale. A row with no source: refused, never dropped by the generator.
- A step titled as a close-out, or one whose done-when is the definition of done: refused in plans that are not `shipped`, so a brownfield corpus's history is read as it is.
- An `Autonomy:`, `Needs:` or `Spend:` value in no known shape, a lane that needs itself, one of those lines, `Release:` or `Migrations:` standing twice, and a `to-merge` plan whose text already shows a reason to stop (§4.2): refused in plans that are not `shipped`, the line named, and for the last the way out, `to-ready` or a changed plan. A plan without the lines is `off` and needs nothing, and what an HTML comment in a plan holds is not read.
- Decisions-file lines are read by shape: `Provisional (D<n>.<step>):` and `Owed (D<n>.<step>):` open, closed by `Ratified YYYY-MM-DD`, `Overturned YYYY-MM-DD, …` `Paid D<m>.<step>` or `Carried YYYY-MM-DD to D<m>`. A `shipped` plan with an open line is refused naming the file and line; a line in no known shape is refused rather than read as closed.
- Relative links: the first home checked every relative link in every Markdown file, with care for code fences, angle-bracket targets and percent escapes. Declined beyond the links `docs-check` already parses (ledger rows, `Records:` lines, digest citations, `Proved by:` paths); a general link checker is the repository's own.
- Files are listed with `git ls-files`, so a lane worktree inside the repository, or anything untracked or ignored, is never walked.
- Line endings stay the repository's `.gitattributes` (§11); `docs-check` reads CRLF and LF alike and does not police them.
- Specs: a `## Requirement:` has at least one `### Scenario:` with a WHEN and a THEN line and a `Proved by:` line whose backticked paths exist. A fenced block is an example, as a specs README shows the shape, and nothing in it is read as a requirement. Off when `docs.specs` is `null`.

**Budgets** (`docs-check`, §7): the budget file is `slipway.budget.json` beside the config, an object from a path or a glob to a ceiling in bytes. A path entry wins over a glob; where two globs match, the lower ceiling holds; an entry that matches no file, and an entry that is not a positive whole number, are refused, so a ceiling cannot outlive the file it guarded.

**Lane worktrees** (`lane-worktree`, §4.2): a file the `lane.copy` list names and the checkout lacks is skipped and named; one the worktree already has is left alone; contents are never printed. A worktree already at the path on the lane's branch is reused; one on another branch is refused. The lane's branch is its plan's `- Branch:` in the checkout `worktree D<n>` runs from; where that checkout has no plan for the lane, as the main checkout on the default branch, it is the branch the lane's plan names on the local branches and origin's, fetched within the fetch's timeout and read as they are here when it fails. It refuses, naming the branches, when plans name different branches, when the branch they name is neither here nor on origin, and when the branch here has no plan naming it while `origin/<branch>` has, since that local tip is stale. The branch is checked out where it exists here, from `origin/<branch>` where only origin has it, and `lane.branch` is cut from the default branch, origin's where there is one, only when no plan on any branch names a branch for the lane. Removing a shipped lane's worktree first brings the local default branch up to origin: `git pull --ff-only` in the checkout that has it, `git fetch origin <default>:<default>` when none does, so a main checkout on another branch still gets the merge; when either fails, as on a default branch that has diverged, nothing is removed. The branch it deletes is the plan's `- Branch:`, read in the lane's worktree, else in the checkout it runs from, else on the default branch just brought up to date, since a main checkout on another branch has the plan in none of its own files. A folder that cannot be deleted at once because something holds it, as one a Windows shell is inside, is left, and nothing deletes it later: the line that says so names what holds it, a shell for instance, and `slipway worktree clean D<n>` to run from the main checkout once that shell is closed, then the `rmdir` that deletes it, quoted for the platform, for a terminal without `slipway` on its `PATH`. A folder that goes at once is simply removed, on every platform. A folder that is not empty, with files git no longer tracks, is left and said to be, with no command, since `rmdir` could not delete it; nothing recurses or deletes a file. `slipway worktree clean [D<n>]` is the operator's command, and no skill, agent, template or hook runs it, which a test holds, following a hook's scripts through their imports. It looks at every shipped lane, or at `D<n>` alone, refusing one not shipped; a lane is shipped when its row is in `SHIPPED.md` or its plan says `shipped`, in the checkout it runs from or on the local default branch, so a main checkout on another branch finds it. For each lane whose `lane.worktree` path exists it prints one line: an empty folder git does not list is deleted with one `rmdir`; one with anything in it is left, said to be not empty; one something holds is left, to run again once that is closed; a path git still lists as a worktree is left, with `slipway worktree remove D<n>` to run; a file, a symlink or a Windows junction at the path is left, said to be not a folder, and neither it nor what it points to is touched. With no such folder it says there is nothing to clean. It changes nothing in git, fetches nothing, and exits 0 unless its argument is wrong. Run from inside a shipped lane's emptied folder, which no git repository holds, it deletes nothing, since the shell it runs in is what holds the folder: it looks at the folders beside it for a main checkout whose `lane.worktree` gives this folder for some `D<n>`, prints `run slipway worktree clean D<n> from <main>, after leaving this folder`, or the same line without `from <main>` when none does, and exits non-zero; every other verb run there says it is not inside a git repository. The tests run `bin/slipway` from the main checkout and from inside the folder, and hold the folder as the shell does on Windows, with a process inside it, and on Linux and macOS with a parent folder no one may write to.

**The guard** (`guard`, §3.2, [0004](adr/0004-the-guard-fails-closed-and-holds-the-read-only-agents-to-the.md)): the `PreToolUse` hook reads each tool call Claude makes and refuses the ones below, with `permissionDecision: "deny"` and a reason naming the rule and the way that is allowed; it never asks, and no config key turns it off.

- How a command is read. From the Bash or PowerShell tool, each `git` call in the command is read, as each shell quotes and escapes, through `;`, `|`, `&&`, `||` and line breaks, past a wrapper such as `timeout 60` or `env -u NAME`, its options' values included, and a keyword such as `then`, with `-C <dir>`, `--git-dir` and a `cd`, `cd -`, `pushd` or `popd`, or PowerShell's own, before it giving the checkout; one inside Bash's `( … )` or `$( … )` ends there. The commands inside a substitution are read too, in double quotes as well. A comment, a heredoc's body and a PowerShell here-string are text, not commands. A lone CR is part of a word in Bash and a line break in PowerShell, where typographic quotes are quotes and `--%` leaves the rest of the line as it stands. A long option may be shortened as git allows. The checked-out branch is the one a `git switch` or `git checkout` earlier in the same command leaves, a new branch from `-c` or `-b` included; one it cannot name, as `git switch -`, refuses nothing.
- A force-push of a lane branch. A `push` forces with `-f` in any cluster, `--force`, `--force-with-lease` or `--mirror`, or for one refspec with a `+`; its targets are the refspecs' destinations, `HEAD` meaning the checked-out branch, every local branch with `--all`, `--mirror` or `:`, for a wildcard refspec each destination its source pattern reaches among the refs here, and with no refspec what `push.default` and the branch's upstream say, else the checked-out branch. A target is a lane branch when `lane.branch` matches it or a plan names it in `- Branch:`, in the checkout or on the branch itself, local or `origin/`'s, read without a fetch. Let through: `--force-if-includes` alone, and a forced push of any branch neither a lane's nor the default.
- A push that reaches `defaultBranch`, from any checkout: its targets are read as above, and a deletion counts. Let through: a tag, `--tags` alone, `--dry-run`, and every other branch, one whose name only contains the default's included.
- A `git commit` in a checkout on `defaultBranch`, read the same way, so `git switch -c <lane> && git commit` goes through and `git switch main && git commit` does not; and a `cherry-pick`, `revert`, `am`, `merge` or `pull` there that can create a commit, `--continue` and `--skip` included. Let through: `merge` and `pull` with `--ff-only` from the default branch as a remote has it (`<remote>/<default>`, the upstream, or no named head), since any other fast-forward takes unshipped commits there; `--abort` and `--quit`; one that leaves the branch where it is (`cherry-pick --no-commit`, `merge --squash`, `merge --no-commit --no-ff`); any of them on another branch or a detached `HEAD`; and every other git command, `rebase`, `reset` and `branch -f` included.
- Under `forge: none`, where the ship merges locally, `git merge --no-ff` of one lane branch on the default branch goes through, and so does a push of the default branch itself, neither forced nor a deletion.
- An Edit or Write to a file `slipway digest` writes: the general digest, each area's, each area's loader in `.claude/rules`, in the file's own repository, its path read with links resolved as git reads the root. Let through: every other file, the records index and `.claude/rules/slipway.md` included.
- Any command of a read-only agent but its own, by the input's `agent_type`: the three reviewers run `git show`, `git diff`, `git log` and `git status`, with `-C <dir>` or `--no-pager` before them; the gate runner runs `slipway run <name>`, with `SLIPWAY_LOCK_TIMEOUT` set before it when told to, and `git status`. Each command of a compound one must be listed, and spelled plainly: no wrapper, no other variable, no `-c`. Refused with them: a redirection to a file, `2>&1` and the null device not being one, a heredoc, `--output`, `--ext-diff`, `--textconv`, `--show-signature` and a `%G` format, and whatever the shell fills in after the guard has judged the word: a `$` or a backtick outside single quotes, and braces other than those of `HEAD@{1}` and `HEAD^{tree}`; also a control character and, in PowerShell, `--%` and typographic quotes.

It acts only where the checkout the call runs in has a `slipway.config.json` that loads: outside one, and on a tool it does not read, it prints nothing and exits 0, so the call goes on. Inside one, an error of its own exits non-zero, input it cannot parse included (the folder the hook runs in then says which repository it is), and `hooks.json` sets `onFailure: "block"` and a `timeout` of ten seconds, so a guard that crashes, hangs or cannot start blocks the call with a visible error; without `node` nothing can tell a Slipway repository from another, and the call is blocked in both. A command shaped in a way it does not read, as a `git` call built from a variable, an alias or one inside `bash -c`, goes through for the main session; 0004's Guard line, and in a repository `init` sets up the process record's text, state the rules for what it misses. The operator's own terminal is not a tool call and is never stopped.

`init` also adds `Edit(/<digests>/**)` to `permissions.deny` in `.claude/settings.json`, after what the list holds and never twice; `/` is the project there. Claude Code applies it to Edit and Write and to the redirections and file commands it can read in a shell command, such as `sed` or `tee`. A sandboxed command gets it too, `slipway digest` included, so a repository that turns Claude Code's sandbox on lists `slipway digest *` in `sandbox.excludedCommands`. Where the digests' folder holds another docs folder, or lies outside the repository, `init` writes no rule and says so.

**Build and ship** (§4.4, §4.5):

- A lane on a branch the `lane.branch` pattern does not match, as a cloud session's given branch: the plan's `- Branch:` line names it, and `build` and `ship` find the lane from that line when the pattern finds none.
- A session that may not push to the default branch: the scoping commit rides as the lane branch's first commit and reaches the default branch with the pull request, which `scope` says, and which is safe only while no other lane is open.
- Reading the last run before a step (`CI: on`): a run cancelled by a later push is superseded, not failed; a run still going is read once more before the step's commit (§4.4) and, when it has not ended by then, left to the next step; no run because the pull request conflicts means merging the default branch in first; a run that cannot be read is said in the commit body and caught at the ship.
- A flake is the repository's step check's word, not the plugin's: what it calls one goes in `Flakes:` and is not a failure.
- `ship`: a tag that already exists, under either name of a plugin's release, here or on origin, stops the ship before one is made (a tag is never moved, nothing is ever forced); a `plugin.json` that holds another version than the released one gets no plugin tag, and the command says so: Claude Code checks a version range against the tag's version, not the one in `plugin.json`, so the tag would pass the plugin off as a release it says it is not, and `claude plugin tag` refuses it too; one that holds no version gets the tag, since its version is then the marketplace entry's; where the second tag cannot be made, the first is deleted before anything is pushed; the two are pushed with `--atomic`, so origin takes both or neither, and a refused push deletes them here, so that the ship can run `slipway tag` again; with a forge the merge commit is fetched and its second parent checked against the lane's head before it is tagged; the annotation is written from a file, verbatim; the gate-runner runs the gate in the foreground with the Bash tool's longest timeout, a run the tool cuts off is `BLOCKED: timed out`, and the operator then runs `slipway run gate` themselves; the cut-off run's command may still hold the lock (its own process group on POSIX), and theirs waits for it.

## Sources

- The review of the method's first two months (2026-11-26, three rounds), from which this document was distilled on 2026-11-27.
- Claude Code documentation on skills, sub-agents, plugins (create, loading, install, manifest reference, marketplace reference, CLI reference, components), hooks, model configuration and the `/ship` command, fetched 2026-11-26.
- spec-kit and OpenSpec, for the namespace and the registry-less ledger they chose.
