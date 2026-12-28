---
title: Configuration
---

# Configuration

Slipway owns the process and stays out of your stack. Everything that depends on the stack is a command you name once in `slipway.config.json` at the repository's root; the plugin runs it as `slipway run <name>` and never calls a build tool by name. `/slipway:init` writes the file after asking you for the values it could not find, and `slipway config` prints it with every default filled in.

<!-- Written by hand. site/scripts/sync.mjs fails the build when this page does not name, in backticks, every key the schema in scripts/config.mjs knows. -->

## A small repository

Slipway's own config, the simplest consumer there is:

<<< ../../../slipway.config.json

## The keys

### Top level

| Key | Default | What it is |
| --- | --- | --- |
| `$schema` | none | Allowed, for an editor's JSON schema; Slipway ignores it. |
| `version` | required | Always `1`. |
| `defaultBranch` | `main` | The branch lanes are cut from and merged into. |
| `forge` | `github` | `github` opens draft pull requests, reads CI runs, comments and merges with `gh`. `none` has no pull request: the ship merges the lane locally with `--no-ff` and pushes. |
| `tagPrefix` | required unless `release` is set | A shipped deliverable is tagged `<tagPrefix>-D<n>`. |
| `merge` | `merge-commit` | `merge-commit` keeps every step's commit on the default branch. `squash` loses them there, so a lane's story lives in its pull request comments and decisions file only. |

### `docs`

Where the process keeps its documents. The four folders must differ.

| Key | Default | What it is |
| --- | --- | --- |
| `docs.records` | `docs/adr` | The decision records, numbered, with their status lines. |
| `docs.plans` | `docs/plan` | The ledger (`README.md`, `ROADMAP.md`, `SHIPPED.md`), each deliverable's one-page plan `D<n>.md` and its decisions file `D<n>.decisions.md`. |
| `docs.digests` | `docs/rules` | The rule digests `slipway digest` generates from the accepted records' `## Rules`. |
| `docs.specs` | `docs/specs` | Behaviour specs whose `Proved by:` paths `slipway docs-check` checks exist. `null` turns them off. |

### `lane`

A lane is a branch, a worktree and a draft pull request per deliverable.

| Key | Default | What it is |
| --- | --- | --- |
| `lane.branch` | `lane/D{n}` | The lane's branch name; `{n}` is the deliverable's number, exactly once. |
| `lane.worktree` | `../{repo}-D{n}` | Where the lane's worktree goes, relative to the repository; `{repo}` is its folder name. |
| `lane.copy` | `[]` | Untracked files to copy into a new worktree, such as `.env`. A file the checkout lacks is skipped and named; contents are never printed. |
| `lane.setup` | none | A command run once when a lane's worktree is made, with `SLIPWAY_LANE` (`d45`) and `SLIPWAY_BRANCH` set: a database per lane, a compose project, or nothing. `slipway auto` runs it again, in a checkout of its own and with the same two variables, for its gate on a ship commit. |
| `lane.start` | none | A command that makes sure what the lane needs is running, with the same variables. `/slipway:build` and `/slipway:ship` run it before anything is built or proved, and `slipway auto` before a lane's sessions and again before each gate; when it fails, they stop. `slipway worktree start [D<n>]` runs it by hand, in the lane's checkout, and exits with its code. It must be safe to run again, and must return. Needs Slipway 0.10.0 or later: an earlier one refuses the key, so add it once everyone has updated. |
| `lane.teardown` | none | A command that removes what belongs to this lane alone, with the same variables. `slipway worktree remove D<n>` runs it in the lane's worktree, after every check that would refuse the removal and before the folder goes, and only for a lane whose plan on the default branch says `shipped`. When it fails, nothing is removed, and the same command goes on later. Needs Slipway 0.10.0 or later, as `lane.start` does. |

`SLIPWAY_LANE` is set where `lane.branch` matches the branch's name. On a branch with another name, which its plan's `- Branch:` line gives, only `SLIPWAY_BRANCH` is, for these commands and for `slipway run` alike. A teardown that needs `SLIPWAY_LANE` then fails, as the one below does, and one whose branch has another lane's number is not run at all, so `slipway worktree remove D<n>` does not finish. For such a lane, remove what it made by hand, then its worktree with `git worktree remove <path>`, and run `slipway worktree remove D<n>` again: with the worktree gone it runs no teardown and deletes the branch.

In your own sessions both commands come from the config in the lane's checkout. `slipway auto` takes them from the config on the default branch, as it does everything else, and runs `lane.start` once that branch is merged into the lane. The build and ship sessions it starts run `lane.start` too, by the config in the lane's worktree. It also stops a lane whose `lane.start` changes a file git shows, since its gate would then prove more than the commit, and stops it again until you have taken that change out. When `lane.teardown` fails after a merge, the lane stays merged and the run goes on: the worktree and the branch are left, and the summary says why, with the command to run once that is settled.

#### Lanes that share a database server

Lanes can use the services that already run on your machine. Share the server, never the data: each lane gets a database of its own, named from `SLIPWAY_LANE`. With a PostgreSQL server that is already up:

```json
"lane": {
  "copy": [".env"],
  "setup": "node --env-file=.env scripts/lane-db.mjs create",
  "start": "node --env-file=.env scripts/lane-db.mjs check",
  "teardown": "node --env-file=.env scripts/lane-db.mjs drop"
}
```

`scripts/lane-db.mjs` is yours, in your repository. `.env` has the server's `PGHOST`, `PGUSER` and `PGPASSWORD`:

```js
import { spawnSync } from 'node:child_process';

// Without a lane there is no name to make or drop.
const lane = process.env.SLIPWAY_LANE ?? '';
if (!/^d\d+$/.test(lane)) throw new Error('SLIPWAY_LANE names no lane');
const db = `app_${lane}`;

const run = (command, ...args) => spawnSync(command, args, { stdio: 'inherit' }).status ?? 1;
const check = () => run('psql', '--dbname', db, '--command', 'select 1');
const steps = {
  create: () => check() && run('createdb', db), // only where it is not there yet
  check,
  drop: () => run('dropdb', '--if-exists', db),
};
process.exitCode = steps[process.argv[2]]();
```

- **`lane.setup`** makes the database, and has to accept one that is there already, since `slipway auto` runs it again for its gate.
- **`lane.start`** checks that the server answers. It may also start it, with your container engine's own command, where a restart of the machine stopped it.
- **`lane.teardown`** drops the lane's database and leaves the server running for the other lanes. What it deletes does not come back, so name it from `SLIPWAY_LANE` and nothing else, and stop where that is not set, as the script does. It may run twice, so it has to accept that the database is gone, and it must leave no change in the worktree that git shows, since git then keeps the worktree. A worktree whose folder you deleted by hand is not torn down, and the command says so.

The commands under `commands` get `SLIPWAY_LANE` too, so your tests can find the same database by the same name.

`lane.start` may start your application as well, from the lane's own worktree and on a port of its own, so that it stays up between steps. Never point a lane at the application that runs from your main checkout: that is other code. Four things to get right:

- `lane.start` has to return. Start the application in the background, detached, with its output in a file git ignores: a process that keeps the command's own output open can keep whatever waits for the command waiting.
- A second run finds the application running and leaves it, or restarts it when it does not load changed code by itself.
- `lane.teardown` stops it. On Windows, a process that still runs in the worktree keeps the folder from being deleted.
- The gate starts its own, since it proves a commit and not what happens to be running.

`lane.copy` puts the same `.env` into every lane, where Claude and the commands it runs can read it. Keep development credentials in it only, never those of a production system.

### `commands`

Required. Each entry is a name — lower-case letters, digits and hyphens — and the shell line it runs, as the repository already writes it. Three names are required:

| Name | What it proves |
| --- | --- |
| `check` | The fast inner loop a builder runs while working. |
| `step-check` | What proves a step before its commit. It receives the paths changed since the tree last proved green in that worktree, in the file `SLIPWAY_CHANGED_PATHS` names, with `SLIPWAY_BASE` beside it. It may simply equal `check`; a green `check` then counts for it. See [`proof`](#proof) for when it runs nothing. |
| `gate` | The whole tree, before a ship. Often the CI job's commands joined with `&&`. |

Two more are read when present: `format`, run over every generated file before it is compared byte for byte, and any name you list under `locks`. Any other name is yours to run with `slipway run <name>`.

### `locks`

| Key | Default | What it is |
| --- | --- | --- |
| `locks.tiers` | `[]` | Commands that take one lock across every worktree of the clone, so two lanes never run the heavy ones at once. Each must be a name under `commands`. |

### `proof`

Optional. A green `slipway run step-check` records the tree it proved, in the worktree's git directory. So does a green `slipway run check` where `check` and `step-check` are the same text, so do not give both names one command that behaves differently by `SLIPWAY_COMMAND`. While no path has changed since, `slipway run step-check` runs nothing, says which run proved the tree and when, and exits 0. When either command then fails on that same tree, or on one that differs from it only in `proof.documents`, the record is dropped and the next step check runs your command.

A run with an extra argument, or with `--base <ref>`, may prove less than the tree: it always runs and records nothing. `check` and `gate` always run too. Use one of these to run again after a change git does not show, such as an ignored `.env` or an installed package; `slipway run step-check --base <ref>` hands the command the paths changed since that ref.

| Key | Default | What it is |
| --- | --- | --- |
| `proof.documents` | `[]` | Globs relative to the repository, with forward slashes, such as `"docs/**"`, for files your step check does not read. When every path changed since the recorded tree matches one, `slipway run step-check` runs `slipway docs-check` in place of your command, and a green one records the tree. With no tree recorded in this worktree, or after its record was dropped, your command runs. If your tests read some of your documents, list only the folders they do not read. Only `**`, `*` and `?` are wildcards; braces are refused. An entry without a wildcard is a file, or a folder with all it holds. Letter case counts. Needs Slipway 0.9.0 or later: an earlier one refuses the key, so add it once everyone has updated. |

### `ci`

CI is a per-lane setting: each plan's header carries `- CI: on | at-ship | off`, and these are the defaults. To change it for one lane, type `/slipway:build D<n> --ci <value>` or `/slipway:ship D<n> --ci <value>`, which writes that line and commits the plan before anything else.

| Key | Default | What it is |
| --- | --- | --- |
| `ci.default` | `on`, or `off` with `forge: none` | `on`: every step pushes and the next reads the run. `at-ship`: steps push with `[skip ci]` and the ship commit gets the one run. `off`: no run at all, the only value under `forge: none`. |
| `ci.ask` | `true` | Whether `/slipway:scope` asks for each lane's value, recommending `ci.default`. `false`: it takes `ci.default` without asking, and names it in its message. Needs Slipway 0.10.0 or later: an earlier one refuses the key, so add it once everyone has updated. |
| `ci.workflow` | none | The workflow file whose runs a lane reads, such as `test.yml`. None: every workflow on the commit counts. |
| `ci.main` | `on` | Whether Slipway looks at CI on the default branch, whatever a lane's value: with `on`, `slipway auto` waits for the run on each merge, and ends when it is not green. Your workflow, not this key, decides whether a push there starts one. |

To rely on local runs alone, set all three:

```json
"ci": { "default": "off", "ask": false, "main": "off" }
```

Each lane's one proof is then `slipway run gate` on the ship commit, on the machine that ships it. `ci.main` tells Slipway not to wait for a run on the default branch; it stops none, so a workflow that starts on pushes there has to be changed in the repository.

A required status check on the default branch, in a branch protection rule or a ruleset, blocks the merge of a lane that is `off`: its commits say `[skip ci]`, so the check never reports. Remove the requirement before you use `off`. A single lane that must merge under one takes `--ci on` or `--ci at-ship`.

### `release`

For a repository that is itself a published artefact. With `release` set, a ship bumps a semver version and tags it, instead of tagging `<tagPrefix>-D<n>`; the bump renames a root `CHANGELOG.md`'s `## Unreleased` heading to the version and date (Keep a Changelog's `## [Unreleased]` to `## [<version>] - <date>`), and refuses a changelog without one. Under `forge: github` the ship also publishes a GitHub Release, its notes the version's changelog section, which `slipway release notes` writes. A repository that is a Claude Code plugin, with the released version in a `.claude-plugin/plugin.json` at its root, also gets the tag `<plugin name>--v<version>` on the same commit, the name Claude Code resolves a plugin dependency's version range against; a tag ruleset must cover it too. `null` or absent turns `release` off.

| Key | Default | What it is |
| --- | --- | --- |
| `release.tag` | `v{version}` | The tag's name; must contain `{version}`. |
| `release.title` | `{tag}` | The GitHub Release's title, with `{version}` and `{tag}` filled, such as `"Slipway v{version}"`. No `"`, backtick, `$`, `\` or line break: the ship quotes it on a command line. Needs Slipway 0.3.0 or later: an earlier one refuses the key. |
| `release.versionFile` | required | The file whose version the ship bumps: a JSON `"version"` (`package.json`, `plugin.json`), a `version = "…"` line (`Cargo.toml`, `pyproject.toml`), or a file holding the version alone. |
| `release.also` | `[]` | Other files that carry the same version, bumped with it. |

### `auto`

Optional. Each plan's header says how far its lane may go without you, `- Autonomy: off | to-ready | to-merge`, `off` where there is no line, and which lanes must have merged first, `- Needs: none | D9, D11`. `slipway docs-check` refuses a `to-merge` plan that is bound to stop: a major release, a `Migrations:` line that does not say `no`, a `By hand` item in its definition of done, or a step whose `Paths:` names a stop path. `/slipway:auto` works through such lanes: see [Working through a queue](/guide/queue).

Some paths are always stop paths, because they prove or limit the lane: `slipway.config.json`, `slipway.budget.json`, `.github/workflows/**`, `.github/actions/**`, `hooks/**`, `.claude/hooks/**`, `.claude/settings.json` and `.claude/settings.local.json`. `auto` adds your own and cannot remove one of these.

| Key | Default | What it is |
| --- | --- | --- |
| `auto.stopPaths` | `[]` | Globs relative to the repository, with forward slashes, such as `"db/**"`: a lane that changes a file one of them matches does not merge without you. Only `**`, `*` and `?` are wildcards; braces are refused. An entry without a wildcard is a file, or a folder with all it holds. Letter case is ignored. Needs Slipway 0.7.0 or later: an earlier one refuses the key. |
| `auto.allow` | `[]` | Commands a session that `slipway auto` starts may run beside `slipway`, `git`, `node`, `npm` and the `gh` commands that only read, such as `"pnpm"` or `"gh api"`: a command's first words, each allowed with any arguments. Nobody is there to ask, so any other command that would need a yes is refused. An entry that names a shell, a command that runs any other, such as `sudo` or `xargs`, everything (`*`), or a merge, a tag or marking ready is refused here, and so is one that opens those, such as `"gh"` or `"gh pr"`: name the command itself, `"gh pr checkout"`. Think before you allow `"gh api"`: merges, tags, releases, marking ready and writing files through it are denied by pattern, but it still reaches the rest of what your token may do, such as starting workflows, setting commit statuses, and changing issues, labels or the repository's settings. What your own Claude Code settings allow is allowed in these sessions too. This is a list, not a sandbox: `node` alone can run any code. Needs Slipway 0.8.0 or later: an earlier one refuses the key. |
| `auto.notify` | none | One command, run from the repository's root through the platform's shell, that gets a notice's text on its standard input: a webhook call or a desktop notice, for instance. `SLIPWAY_EVENT` is `ready` or `stopped` for a lane, `waiting` when a wait for your plan limit starts, or `finished` at the end of the run; `SLIPWAY_LANE` (`d45`) and `SLIPWAY_URL`, the pull request, are set where there is one. The text may hold what Claude wrote, so do not put it on a command line. A command that fails or takes more than a minute is a line in the output and stops nothing. Needs Slipway 0.8.0 or later. |

### `areas`

Optional. An area is a part of the repository with its own conventions and its own rule digest, loaded only when a session works on a file in it. Each key is the area's slug: lower-case letters, digits and hyphens, and not `general`, which is the digest for the whole repository.

| Key | Default | What it is |
| --- | --- | --- |
| `areas.<slug>.paths` | required | Globs for the area's files. |
| `areas.<slug>.skills` | `[]` | The repository's conventions skills a step builder reads, from `.claude/skills/<name>/SKILL.md`, when the step's paths reach the area; a skill kept elsewhere, in a plugin or in user scope, is reported not found. |

## A monorepo

The design's example for a pnpm monorepo with a database per lane, a lock on the heavy commands and two areas:

```json
{
  "version": 1,
  "defaultBranch": "main",
  "forge": "github",
  "tagPrefix": "app",
  "docs": { "records": "docs/adr", "plans": "docs/plan", "digests": "docs/rules", "specs": "docs/specs" },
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
    "api-and-data": { "paths": ["apps/api/**", "packages/db/**"], "skills": ["api-conventions"] },
    "frontend": { "paths": ["apps/web/**", "packages/ui/**"], "skills": ["frontend-conventions"] }
  }
}
```

## Budgets

Beside the config, `slipway.budget.json` maps a path or a glob to a ceiling in bytes for every file a session is told to read: the ledger, the plans, the digests, the rule loaders. `slipway docs-check` refuses a file over its ceiling. A path entry wins over a glob, and where two globs match the lower ceiling holds. `init` writes the defaults; on a brownfield repository it records today's sizes as the ceilings, so the first check passes and later lanes lower them. [The design's §7](/reference/design#s7) says how the defaults were set.
