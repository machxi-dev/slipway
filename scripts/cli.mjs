// The `slipway` command line: the runner and the plugin's verbs (docs/design.md §3.2, §3.3).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ConfigError, loadConfig } from './config.mjs';
import { mainRoot, repoRoot } from './git.mjs';
import { runCommand } from './run.mjs';
import { init, parseInitArgs } from './init.mjs';
import { acceptRecord, newRecord } from './records.mjs';
import { addRow, findLane, generateLedger, laneStops, nextDeliverable, overlapWarnings, parseLaneArg, setCi, setStatus, shipRow, stepBrief } from './lane.mjs';
import { digest } from './digest.mjs';
import { docsCheck } from './docs-check.mjs';
import { cleanOutside, cleanWorktrees, makeWorktree, removeWorktree, startLane } from './worktree.mjs';
import { forge } from './forge.mjs';
import { CHANGELOG, bump, notes, tag } from './release.mjs';
import { runAuto } from './auto.mjs';
import { dryRun } from './queue.mjs';
import { TARGET, fixedLoad, formatReport } from './report.mjs';
import { duration, formatTimes, laneTimes, lastGreen } from './times.mjs';

const USAGE = `usage: slipway <verb> [args]

  run <name> [args...]   run a command named in slipway.config.json, from the repository root
  run                    list the command names
  run step-check [--base <ref>]
                         the step check, handed the paths changed since the tree last proved green here; with none
                         changed it runs nothing and says what proved the tree, and with only proof.documents
                         changed since that tree it runs docs-check instead. With no tree proved here, --base, or
                         an argument for the command, the command always runs; with the last two it proves
                         nothing for the next. So do check and gate, though a green check without arguments
                         counts where both names have one command
  run --last-green gate  runs nothing: print when the gate was green on the commit checked out, with nothing changed
                         beside it, and exit 0; with no such run in this machine's log, exit 1, and so in a lane
                         that is to-merge, or on a branch that is no lane's
  init [options]         make this repository ready (see /slipway:init)
      --check <cmd>      required for a new config: the command that proves the tree
      --step-check <cmd>, --gate <cmd>   default to --check
      --tag-prefix <p>, --forge github|none, --records|--plans|--digests <dir>, --specs <dir>|none
      --default-branch <b>   default: the remote's HEAD, or the only local branch
      --brownfield       adopt an existing records folder, and split a ledger in another shape (§12, §13.5)
  adr new <title> [--supersedes <n>[,<n>...]]
                         write the next record from the template, proposed, and add it to the index
  adr accept <n>         mark a proposed record accepted and the records it supersedes superseded by it
  lane [D<n>] [--step <k>|next] [--overlap] [--stops]
                         the lane of this branch (or D<n>): its plan, decisions, worktree and next step;
                         --step prints the plan header and that step's section, with its conventions skills;
                         --overlap warns of open and scoped lanes naming the same records or paths, unless one
                         needs the other;
                         --stops prints each reason the lane must stop before its merge, and exits 1 when it
                         is to-merge and has one
  lane [D<n>] --ci on|at-ship|off
                         write the plan's CI line, in the lane's checkout, and print the file and whether it is
                         still to be committed; commits nothing, and refuses a plan with another change that
                         is not committed.
                         For the operator, and /slipway:build and /slipway:ship with --ci
  auto [D<n> ...] [--max <lanes>] [--dry-run]
                         work through the lanes on origin that are to-ready or to-merge (or those named), one
                         at a time, from the main checkout: build each step in a Claude session of its own, run
                         the gate, merge and tag a to-merge lane that has no reason to stop, and tell of each that
                         is ready or stopped. Run again, it goes on where it was. Exits 1 when something outside
                         the lanes, or CI on the default branch after a merge, ended the run.
                         --dry-run prints the order a run would take them in, what each has left to spend, and
                         why another waits or is stopped; changes nothing
  ledger next | add <title> [--scope <line>] | set D<n> "planned"|"in progress" | ship D<n> [--pr <url>]
                         the ledger's rows: the next number, a planned row, a status, a shipped row
  ledger generate [--check]
                         write the ledger's table from the plans' headers and the roadmap's planned
                         entries (or say it is stale); a merge conflict in the table is resolved by this
  report [D<n>[.<k>]] [--step <k>] [--check]
                         a step builder's fixed load, in bytes by part (default: the lane's next step);
                         --check exits 1 when it is over the 40 KB target
  report [D<n>] --times  how often each command ran for each step of the lane and how long it took, as this
                         machine's log of runs has it, with the building time the steps' commits give
  digest [--check]       write the digests from the accepted records' rules (or say which are stale)
  docs-check             the ledger, plans, decisions, records, digests, specs and byte budgets
  worktree [D<n>]        make the lane's worktree on its plan's branch (here, or on a branch here or on
                         origin), copy lane.copy into it and run lane.setup
  worktree start [D<n>]  run lane.start in the lane's checkout, or its worktree, and exit with its code; makes
                         no worktree, and does nothing where the config names no lane.start
  worktree remove D<n>   remove a shipped lane's worktree and branch, running lane.teardown first, once nothing
                         refuses the removal; when it fails nothing is removed. A folder a shell still holds
                         is left, with worktree clean (and an rmdir) to run once that shell is closed
  worktree clean [D<n>]  the operator's command, run by no skill: delete the empty folders shipped
                         lanes' worktrees left (or D<n>'s); a folder not empty, held or still a
                         worktree is left and said so; run from inside such a folder, it names the
                         main checkout to run it from, and deletes nothing
  forge pr-open --plan <plan> [--title <t>] | pr | comment --body-file <f> | comments [--mine] | ready
  forge merge [--sha <sha>]
  forge run [--sha <sha>] [--wait] [--log]
                         the forge's pull request and CI run for this branch (github through gh; none locally);
                         pr-open's body is the plan's goal, step titles and path, its title "D<n> — <title>";
                         comments prints the first line of each comment (under none, the ones recorded locally),
                         --mine only of those the signed-in account wrote;
                         merge --sha merges that commit of the branch and no later one;
                         --branch <b> acts on another branch's, from a checkout where it is not checked out
  release bump patch|minor|major [--date <YYYY-MM-DD>]
                         bump the version in release.versionFile and release.also, and rename
                         CHANGELOG.md's "## Unreleased" heading to the version and date
  release notes [--out <file>]
                         print the release title; write the version's CHANGELOG.md section to the file
  tag D<n> --head <sha> [--commit <sha>] [--pr <url>] [--title <t>]
                         tag the merge commit of a shipped lane; never moves a tag. With a release block and a
                         .claude-plugin/plugin.json, also tag it <plugin name>--v<version>
  config                 check slipway.config.json and print it with its defaults filled in
  version                print the plugin's version

Commands run through the platform's shell with SLIPWAY_ROOT, SLIPWAY_COMMAND, SLIPWAY_BRANCH,
SLIPWAY_LANE (on a lane branch) and SLIPWAY_PLUGIN_ROOT set. A command listed under locks.tiers
waits for the lock across worktrees; SLIPWAY_LOCK_TIMEOUT (seconds) bounds the wait.`;

class UsageError extends Error {}

function needRepo(cwd) {
  const root = repoRoot(cwd);
  if (!root) throw new UsageError('not inside a git repository');
  return root;
}

/** Split args into options and the rest. `values` take one argument; `flags` take none. */
function options(args, { values = [], flags = [], many = [] } = {}) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf('=');
    const name = a.startsWith('--') ? (eq > 0 ? a.slice(2, eq) : a.slice(2)) : null;
    if (name !== null && (values.includes(name) || many.includes(name))) {
      let v;
      if (eq > 0) v = a.slice(eq + 1);
      else if (i + 1 < args.length) v = args[++i];
      else throw new UsageError(`--${name} needs a value`);
      if (many.includes(name)) (opts[name] ??= []).push(v);
      else if (name in opts) throw new UsageError(`--${name} is given twice`);
      else opts[name] = v;
    } else if (name !== null && flags.includes(name)) opts[name] = true;
    else if (name !== null) throw new UsageError(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

const setup = (cwd) => {
  const root = needRepo(cwd);
  return { root, config: loadConfig(root) };
};

const verbs = {
  async run(args, { cwd, pluginRoot, out, err }) {
    const { root, config } = setup(cwd);
    const [name, ...rest] = args;
    if (name === '--last-green') {
      // The gate alone: another command's run may have been of less than the tree, or of nothing (record 0008).
      if (rest.length !== 1 || rest[0] !== 'gate') throw new UsageError('usage: slipway run --last-green gate');
      const { run, why } = lastGreen(root, config, 'gate');
      if (run) out(`slipway run gate was green on ${run.commit}, started at ${run.at}, in ${duration(run.ms)}`);
      else err(`slipway: no green gate to go by: ${why}`);
      return run ? 0 : 1;
    }
    if (!name) {
      for (const [n, c] of Object.entries(config.commands)) {
        out(`${n}${config.locks.tiers.includes(n) ? ' (locked)' : ''}: ${c}`);
      }
      return 0;
    }
    const t = (process.env.SLIPWAY_LOCK_TIMEOUT ?? '').trim();
    const lockTimeoutMs = t === '' ? undefined : Number(t) * 1000;
    if (lockTimeoutMs !== undefined && !(Number.isFinite(lockTimeoutMs) && lockTimeoutMs >= 0)) {
      throw new UsageError('SLIPWAY_LOCK_TIMEOUT must be a number of seconds, 0 or more');
    }
    return runCommand({ root, config, name, args: rest, pluginRoot, log: err, lockTimeoutMs });
  },
  async init(args, { cwd, pluginRoot, out, err }) {
    const root = needRepo(cwd);
    const { actions, warnings } = init(root, pluginRoot, parseInitArgs(args));
    for (const a of actions) out(`${a.action.padEnd(7)} ${a.path}${a.note ? ` (${a.note})` : ''}`);
    for (const w of warnings) err(`slipway init: warning: ${w}`);
    return 0;
  },
  async adr(args, { cwd, pluginRoot, out }) {
    const { root, config } = setup(cwd);
    const dir = path.join(root, config.docs.records);
    const rel = (f) => path.posix.join(config.docs.records, f);
    const [sub, ...more] = args;
    if (sub === 'new') {
      const { opts, rest } = options(more, { many: ['supersedes'] });
      const template = readFileSync(path.join(pluginRoot, 'templates', 'record.md'), 'utf8');
      const supersedes = (opts.supersedes ?? []).flatMap((s) => s.split(',')).filter(Boolean);
      const r = newRecord(dir, template, { title: rest.join(' '), supersedes });
      out(rel(r.file));
      return 0;
    }
    if (sub === 'accept' && more.length === 1) {
      for (const f of acceptRecord(dir, more[0])) out(rel(f));
      return 0;
    }
    throw new UsageError('usage: slipway adr new <title> [--supersedes <n>,...] | slipway adr accept <n>');
  },
  async lane(args, { cwd, out, err }) {
    const { root, config } = setup(cwd);
    const { opts, rest } = options(args, { values: ['step', 'ci'], flags: ['overlap', 'stops'] });
    if (opts.ci !== undefined && (opts.stops || opts.overlap || opts.step !== undefined)) throw new UsageError('--ci goes with no other option');
    // A caller reads --stops's exit code, so another option must not answer in its place.
    if (opts.stops && (opts.overlap || opts.step !== undefined)) throw new UsageError('--stops goes with neither --overlap nor --step');
    const lane = findLane(root, config, rest[0]);
    if (opts.ci !== undefined) {
      if (lane.k !== null) throw new UsageError(`--ci is of a whole lane; name it as D${lane.n}`);
      const { file, written, uncommitted } = setCi(root, config, lane, opts.ci);
      out(written ? `wrote ${file}` : `unchanged ${file}: CI is ${opts.ci} already`);
      if (uncommitted) out(`not committed: ${file}`);
      return 0;
    }
    if (opts.overlap) {
      for (const w of overlapWarnings(root, config, lane.n)) out(`warning: ${w}`);
      return 0;
    }
    const noPlan = () => new UsageError(`D${lane.n} has no plan at ${lane.planFile}; /slipway:scope writes it`);
    if (opts.stops) {
      const found = laneStops(root, config, lane);
      if (!found) throw noPlan();
      for (const s of found.stops) out(`stop: ${s}`);
      for (const w of found.warnings) out(`warning: ${w}`);
      return found.refused ? 1 : 0;
    }
    if (!lane.plan) throw noPlan();
    const next = lane.plan.steps.find((s) => !s.built);
    const want = opts.step ?? (lane.k !== null ? String(lane.k) : undefined);
    if (want !== undefined) {
      const k = want === 'next' ? next?.k : Number(want);
      const brief = k === undefined ? null : stepBrief(config, lane, k);
      if (!brief) throw new UsageError(want === 'next' ? `every step of D${lane.n} is built` : `D${lane.n} has no step ${want}`);
      out(brief.text);
      return 0;
    }
    const open = lane.decisions.filter((d) => d.open).length;
    const built = lane.plan.steps.filter((s) => s.built).length;
    out(`D${lane.n}. ${lane.plan.title}`);
    out(`status: ${lane.plan.header.Status ?? '?'}; CI: ${lane.plan.header.CI ?? '?'}${lane.plan.header.Release ? `; release: ${lane.plan.header.Release}` : ''}`);
    out(`branch: ${lane.branch}${lane.current === lane.branch ? ' (checked out)' : ''}`);
    out(`plan: ${lane.planFile}`);
    out(`decisions: ${lane.decisionsFile} (${open} open)`);
    out(`worktree: ${lane.worktree}`);
    out(`steps: ${built} of ${lane.plan.steps.length} built${next ? `; next: ${next.k}. ${next.title}` : ''}`);
    return 0;
  },
  async auto(args, { cwd, pluginRoot, out }) {
    // Not the checkout's config: the runner obeys the default branch's.
    const root = needRepo(cwd);
    const { opts, rest } = options(args, { values: ['max'], flags: ['dry-run'] });
    const named = rest.map((arg) => {
      const { n, k } = parseLaneArg(arg);
      if (k !== null) throw new UsageError(`"${arg}" is a step; name the lane as D<n>`);
      return n;
    });
    if (opts.max !== undefined && !/^[1-9]\d*$/.test(opts.max)) throw new UsageError('--max must be a number of lanes, 1 or more');
    if (opts['dry-run']) {
      for (const line of dryRun(root, { named, max: opts.max && Number(opts.max) })) out(line);
      return 0;
    }
    if (path.resolve(mainRoot(root)) !== path.resolve(root)) throw new UsageError(`run it from the main checkout, ${mainRoot(root)}`);
    return runAuto(root, { named, max: opts.max && Number(opts.max), pluginRoot, out });
  },
  async report(args, { cwd, pluginRoot, out }) {
    const { root, config } = setup(cwd);
    const { opts, rest } = options(args, { values: ['step'], flags: ['check', 'times'] });
    const lane = findLane(root, config, rest[0]);
    if (opts.times) {
      if (opts.check || opts.step !== undefined || lane.k !== null) throw new UsageError('--times is of a whole lane: it goes with neither a step nor --check');
      for (const line of formatTimes(lane.n, laneTimes(root, config, lane))) out(line);
      return 0;
    }
    if (!lane.plan) throw new UsageError(`D${lane.n} has no plan at ${lane.planFile}; /slipway:scope writes it`);
    const want = opts.step ?? (lane.k !== null ? String(lane.k) : 'next');
    const k = want === 'next' ? lane.plan.steps.find((s) => !s.built)?.k : Number(want);
    const load = k === undefined ? null : fixedLoad(root, config, lane, k, pluginRoot);
    if (!load) throw new UsageError(want === 'next' ? `every step of D${lane.n} is built; name one as D${lane.n}.<k>` : `D${lane.n} has no step ${want}`);
    for (const line of formatReport(lane, load)) out(line);
    return opts.check && load.total > TARGET ? 1 : 0;
  },
  async ledger(args, { cwd, out, err }) {
    const { root, config } = setup(cwd);
    const [sub, ...more] = args;
    if (sub === 'generate') {
      const { opts, rest } = options(more, { flags: ['check'] });
      if (rest.length) throw new UsageError('ledger generate takes only --check');
      const r = generateLedger(root, config, { check: opts.check });
      for (const p of r.problems) err(p);
      if (r.problems.length) return 1;
      if (r.stale) out(`stale ${config.docs.plans}/README.md`);
      for (const f of r.written) out(`wrote ${f}`);
      return r.stale ? 1 : 0;
    }
    if (sub === 'next' && !more.length) {
      out(`D${nextDeliverable(root, config)}`);
      return 0;
    }
    if (sub === 'add') {
      const { opts, rest } = options(more, { values: ['scope'] });
      if (!rest.length) throw new UsageError('ledger add needs a title');
      out(`D${addRow(root, config, rest.join(' '), opts.scope)}`);
      return 0;
    }
    if (sub === 'set' && more.length === 2) {
      for (const f of setStatus(root, config, parseLaneArg(more[0]).n, more[1])) out(`wrote ${f}`);
      return 0;
    }
    if (sub === 'ship') {
      const { opts, rest } = options(more, { values: ['pr', 'date'] });
      if (rest.length !== 1) throw new UsageError('ledger ship needs D<n>');
      for (const f of shipRow(root, config, parseLaneArg(rest[0]).n, { pr: opts.pr, date: opts.date })) out(`wrote ${f}`);
      return 0;
    }
    throw new UsageError('usage: slipway ledger next | add <title> [--scope <line>] | set D<n> <status> | ship D<n> [--pr <url>] | generate [--check]');
  },
  async digest(args, { cwd, pluginRoot, out, err }) {
    const { root, config } = setup(cwd);
    const { opts } = options(args, { flags: ['check'] });
    const template = readFileSync(path.join(pluginRoot, 'templates', 'digest.md'), 'utf8');
    const r = digest(root, config, template, { check: opts.check });
    for (const p of r.problems) err(p);
    if (r.problems.length) return 1;
    for (const f of r.stale) out(`stale ${f}`);
    for (const f of r.written) out(`wrote ${f}`);
    return r.stale.length ? 1 : 0;
  },
  async 'docs-check'(args, { cwd, pluginRoot, out, err }) {
    const { root, config } = setup(cwd);
    if (args.length) throw new UsageError('docs-check takes no arguments');
    const { problems, files } = docsCheck(root, config, pluginRoot);
    for (const p of problems) err(p);
    if (problems.length) {
      err(`docs-check: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
      return 1;
    }
    out(`docs-check: ok (${files} files)`);
    return 0;
  },
  async worktree(args, { cwd, pluginRoot, out }) {
    // From inside a shipped lane's emptied folder, which the shell running this holds: where to run it from instead.
    if (args[0] === 'clean' && args.length <= 2 && !repoRoot(cwd)) throw new UsageError(cleanOutside(cwd, args[1]));
    const { root, config } = setup(cwd);
    if (args[0] === 'remove') {
      if (args.length !== 2) throw new UsageError('usage: slipway worktree remove D<n>');
      removeWorktree(root, config, args[1], { pluginRoot, log: out });
      return 0;
    }
    if (args[0] === 'start') {
      if (args.length > 2) throw new UsageError('usage: slipway worktree start [D<n>]');
      const code = startLane(root, config, args[1], { pluginRoot, log: out });
      if (code) out(`lane.start exited ${code}`);
      return code ?? 0;
    }
    if (args[0] === 'clean') {
      if (args.length > 2) throw new UsageError('usage: slipway worktree clean [D<n>]');
      cleanWorktrees(root, config, args[1], { log: out });
      return 0;
    }
    if (args.length > 1) throw new UsageError('usage: slipway worktree [D<n>]');
    const w = makeWorktree(root, config, args[0], { pluginRoot, log: out });
    out(w.path);
    if (w.setup !== null && w.setup !== 0) {
      out(`lane.setup exited ${w.setup}`);
      return w.setup;
    }
    return 0;
  },
  async forge(args, { cwd, out }) {
    const { root, config } = setup(cwd);
    const [verb, ...more] = args;
    const { opts } = options(more, { values: ['plan', 'title', 'body-file', 'sha', 'branch'], flags: ['wait', 'log', 'mine'] });
    const bodyFile = opts['body-file'] && path.resolve(cwd, opts['body-file']);
    const plan = opts.plan && path.resolve(cwd, opts.plan);
    const r = await forge(root, config, verb, { plan, title: opts.title, bodyFile, sha: opts.sha, wait: opts.wait, log: opts.log, mine: opts.mine, branch: opts.branch });
    for (const l of r.lines) out(l);
    return r.code;
  },
  async release(args, { cwd, out }) {
    const { root, config } = setup(cwd);
    const [sub, ...more] = args;
    if (sub === 'bump') {
      const { opts, rest } = options(more, { values: ['date'] });
      if (rest.length === 1) {
        const r = bump(root, config, rest[0], { date: opts.date });
        out(`${r.from} -> ${r.to}; tag ${r.tag}`);
        for (const f of r.files) out(`updated ${f}`);
        return 0;
      }
    }
    if (sub === 'notes') {
      const { opts, rest } = options(more, { values: ['out'] });
      if (!rest.length) {
        const file = opts.out && path.resolve(cwd, opts.out);
        const r = notes(root, config, { out: file });
        out(r.title);
        if (r.notes === null) out(`no ${CHANGELOG}: the release takes generated notes`);
        else if (file) out(`wrote ${file}`);
        else out(`\n${r.notes.trimEnd()}`);
        return 0;
      }
    }
    throw new UsageError('usage: slipway release bump patch|minor|major | slipway release notes [--out <file>]');
  },
  async tag(args, { cwd, out }) {
    const { root, config } = setup(cwd);
    const { opts, rest } = options(args, { values: ['head', 'commit', 'pr', 'title'] });
    if (rest.length !== 1) throw new UsageError('usage: slipway tag D<n> --head <sha> [--commit <sha>] [--pr <url>] [--title <t>]');
    const n = parseLaneArg(rest[0]).n;
    const t = tag(root, config, n, { head: opts.head, commit: opts.commit, pr: opts.pr, title: opts.title });
    for (const name of t.names) out(`${name} ${t.sha}`);
    if (t.skipped) out(t.skipped);
    return 0;
  },
  async config(args, { cwd, out }) {
    out(JSON.stringify(loadConfig(needRepo(cwd)), null, 2));
    return 0;
  },
  async version(args, { pluginRoot, out }) {
    out(JSON.parse(readFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version);
    return 0;
  },
};

/** Entry point for bin/slipway. Resolves to the process exit code. */
export async function main(argv, { pluginRoot, cwd = process.cwd(), out = console.log, err = console.error } = {}) {
  const [verb, ...args] = argv;
  if (!verb || verb === 'help' || verb === '--help' || verb === '-h') {
    (verb ? out : err)(USAGE);
    return verb ? 0 : 2;
  }
  if (verb === '--version') return main(['version', ...args], { pluginRoot, cwd, out, err });
  const fn = Object.hasOwn(verbs, verb) ? verbs[verb] : undefined;
  if (!fn) {
    err(`slipway: unknown verb "${verb}"\n\n${USAGE}`);
    return 2;
  }
  try {
    return await fn(args, { cwd, pluginRoot, out, err });
  } catch (e) {
    err(`slipway ${verb}: ${e.message}`);
    if (e instanceof UsageError || e instanceof ConfigError || ['EUSAGE', 'ENOENT'].includes(e.code)) return 2;
    return 1;
  }
}
