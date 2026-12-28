// How long each command takes: the log of every `slipway run`, the last green gate it holds, and what a lane's runs come
// to (docs/design.md §3.3, §14).
import { execFileSync } from 'node:child_process';
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeSync } from 'node:fs';
import path from 'node:path';
import { NAME, laneFromBranch } from './config.mjs';
import { commonDir, currentBranch, defaultRef, unwatchedFiles } from './git.mjs';
import { branchOf, contractOf, listPlans } from './plan.mjs';
import { maskedArgs } from './secrets.mjs';

/** One JSON line per run, in the git common directory: it is there after the lane's worktree is removed, and never leaves this machine. */
export const runsPath = (cwd) => path.join(commonDir(cwd), 'slipway', 'runs.jsonl');

export const duration = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/**
 * The commit checked out and whether git sees no change beside it: { commit, clean }. Untracked files are changes,
 * ignored ones are not. With a file git was told not to look at, nothing is clean, since a change to it would not show.
 * `commit` is null where there is none, or where git cannot say.
 */
function commitState(root) {
  let out;
  let unwatched;
  try {
    unwatched = unwatchedFiles(root).length > 0;
    out = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal', '--ignore-submodules=none'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1 << 28,
    });
  } catch {
    return { commit: null, clean: false };
  }
  const commit = /^# branch\.oid ([0-9a-f]+)$/m.exec(out)?.[1] ?? null;
  return { commit, clean: commit !== null && !unwatched && out.split('\n').every((l) => l === '' || l.startsWith('# ')) };
}

// ---- the log -----------------------------------------------------------------------------------------------

function append(file, entry) {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, 'a+', 0o600); // the owner's alone: arguments may hold what no mask knows
  try {
    // A line a crash cut short has no end, and would take this one with it.
    const last = Buffer.alloc(1, '\n');
    const { size } = fstatSync(fd);
    if (size) readSync(fd, last, 0, 1, size - 1);
    writeSync(fd, `${last.toString() === '\n' ? '' : '\n'}${JSON.stringify(entry)}\n`);
  } finally {
    closeSync(fd);
  }
}

/**
 * Time one run of command `name`, and log it with `write`:
 * { at, lane, branch, name, args, commit, clean, cleanAfter, waited, ms, code, skipped, within }.
 * - `at` is when `slipway run` was started; `waited` and `ms` are how long it waited for the lock and how long the
 *   command ran, in milliseconds;
 * - `lane` is the number lane.branch reads from `branch`, or null;
 * - `args` are as they were given, but for the secrets maskedArgs knows;
 * - `commit` is the one checked out when the command started, or when the wait for the lock was given up, `clean` that nothing was changed beside it then, and
 *   `cleanAfter` that the same held at the end, on the same commit;
 * - `code` is null where the command did not run to an end, as when the lock was not had in time;
 * - `within` is there for a run another one started, and names that one: its time is in the other's.
 * A log that cannot be written is told to `warn` and fails nothing.
 */
export function timeRun({ root, config, branch, name, args, warn }) {
  const entry = {
    at: new Date().toISOString(),
    lane: laneFromBranch(config, branch)?.n ?? null,
    branch,
    name,
    args: maskedArgs(args, process.env),
    commit: null,
    clean: false,
    cleanAfter: false,
    waited: 0,
    ms: 0,
    code: null,
    skipped: false,
  };
  const { SLIPWAY_ROOT, SLIPWAY_COMMAND } = process.env;
  if (SLIPWAY_ROOT === root && Object.hasOwn(config.commands, SLIPWAY_COMMAND)) entry.within = SLIPWAY_COMMAND;
  const since = (from) => Math.round(performance.now() - from);
  return {
    /** Wait for the promise of a lock. */
    async lock(held) {
      const from = performance.now();
      try {
        return await held;
      } catch (err) {
        Object.assign(entry, commitState(root)); // the wait counts for the step it was in
        throw err;
      } finally {
        entry.waited = since(from);
      }
    },
    /** Run the command: `run` resolves to its exit code. */
    async command(run) {
      Object.assign(entry, commitState(root));
      const from = performance.now();
      const code = await run();
      Object.assign(entry, { ms: since(from), code });
      const after = commitState(root);
      entry.cleanAfter = after.clean && after.commit === entry.commit;
      return code;
    },
    /** Nothing had to run. */
    skip() {
      const state = commitState(root);
      Object.assign(entry, state, { cleanAfter: state.clean, code: 0, skipped: true });
    },
    write() {
      try {
        append(runsPath(root), entry);
      } catch (err) {
        warn(`warning: this run is not in the log of runs: ${err.message}`);
      }
    },
  };
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const took = (x) => Number.isFinite(x) && x >= 0;
/** Whether a line is a run timeRun can have written. What is printed of one may be posted, so no other text gets through. */
const isRun = (e) =>
  typeof e?.name === 'string' && NAME.test(e.name) && typeof e.at === 'string' && TIME.test(e.at) && Array.isArray(e.args) && took(e.ms) && took(e.waited) && (e.code === null || Number.isInteger(e.code));

/** Every run the log holds, in the order they ended. A line that is no run, as one cut short by a crash, is skipped. */
export function readRuns(cwd) {
  let text;
  try {
    text = readFileSync(runsPath(cwd), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return text.split('\n').flatMap((line) => {
    try {
      const e = JSON.parse(line);
      return isRun(e) ? [e] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Why no logged run may stand as proof on the branch checked out, or null. In a `to-merge` lane a session nobody watches
 * makes the ship commit, so it knows the hash to write a line for. It could lower the plan's `Autonomy:` in that commit
 * too, so a plan that ever said `to-merge` counts. The plan is found whatever its status: a ship commit marks it shipped.
 */
function unwatchedShip(root, config) {
  const branch = currentBranch(root);
  if (!branch) return 'no branch is checked out, so no plan says how far its lane may go alone';
  const n = laneFromBranch(config, branch)?.n;
  const plans = listPlans(path.join(root, config.docs.plans)).filter((p) => p.n === n || branchOf(p.plan) === branch);
  if (!plans.length) return `no plan is of the branch ${branch}, so none says how far its lane may go alone`;
  for (const { n, file, plan } of plans) {
    const { autonomy, problems } = contractOf(plan);
    if (problems.some((p) => p.key === 'Autonomy')) return `the Autonomy: line of D${n}'s plan cannot be read`;
    let once = '';
    if (autonomy !== 'to-merge') {
      const args = ['log', '-1', '--no-show-signature', '--format=%H', '-G^- Autonomy:[ `]*to-merge', 'HEAD', '--', path.posix.join(config.docs.plans, file)];
      once = execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    }
    if (autonomy === 'to-merge' || once) return `D${n}'s plan ${once ? 'was' : 'is'} to-merge, so a session nobody watched may have made this commit and written to the log`;
  }
  return null;
}

/**
 * The green run of command `name` that the commit checked out already has: { run }, or { why } there is none. Only a run
 * of the whole command counts, on this commit, with nothing changed beside it before, after and now. One that was red
 * later on the same files takes the green one's word away, as it does a step check's record (record 0008).
 *
 * Whatever runs in the repository can write to the log, so it proves nothing against a session that means to deceive. It
 * answers only in a lane whose ship commit the operator's own session makes. `slipway auto` keeps a log of its own and
 * never asks this one.
 */
export function lastGreen(root, config, name) {
  const refused = unwatchedShip(root, config);
  if (refused) return { why: refused };
  const { commit, clean } = commitState(root);
  if (!commit) return { why: 'no commit is checked out' };
  const on = commit.slice(0, 12);
  if (!clean) return { why: `the tree holds changes that are not in ${on}, or files git was told not to look at` };
  const run = readRuns(root).findLast(
    (e) => e.name === name && !e.args.length && !e.skipped && e.code !== null && e.commit === commit && e.clean && (e.code !== 0 || e.cleanAfter),
  );
  if (!run) return { why: `no whole run of ${name} on ${on} with a clean tree is logged here` };
  if (run.code !== 0) return { why: `the last ${name} on ${on}, at ${run.at}, ended with exit code ${run.code}` };
  return { run };
}

// ---- a lane's times ----------------------------------------------------------------------------------------

/** The minutes a commit body's `Time: <start>–<end> UTC` line gives, or null where it has none. */
function builtIn(body) {
  const m = /^Time:\s*(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})/m.exec(body);
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number);
  return (h2 * 60 + m2 - (h1 * 60 + m1) + 24 * 60) % (24 * 60); // past midnight too
}

/** The commits of lane n's steps, oldest first, a step's findings commit among them: [{ hash, parent, title, built }]. */
function stepCommits(root, config, { n, branch }) {
  const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`, defaultRef(root, config.defaultBranch), 'HEAD'].filter(Boolean);
  let out;
  try {
    // A shipped lane's branch is gone, and its commits are on the default branch.
    const args = ['log', '-z', '--no-show-signature', '--topo-order', '--reverse', '-E', `--grep=D${n}\\.[0-9]+ `, '--format=%H%n%P%n%s%n%b', '--ignore-missing', ...refs, '--'];
    out = execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
  } catch {
    return []; // no commit yet
  }
  const subjectOf = new RegExp(`^\\w+(?:\\([^)]*\\))?!?: (D${n}\\.\\d+ .*)$`);
  return out.split('\0').flatMap((record) => {
    const [hash, parents = '', subject = '', ...body] = record.split('\n');
    const m = subjectOf.exec(subject);
    return m ? [{ hash, parent: parents.split(' ')[0], title: m[1], built: builtIn(body.join('\n')) }] : [];
  });
}

/** Runs by command name, in the order each was first run: [{ name, runs, skipped, ms, waited }]. */
function byCommand(runs) {
  const all = new Map();
  for (const e of runs) {
    const c = all.get(e.name) ?? { name: e.name, runs: 0, skipped: 0, ms: 0, waited: 0 };
    c.runs++;
    if (e.skipped) c.skipped++;
    c.ms += e.ms;
    c.waited += e.waited;
    all.set(e.name, c);
  }
  return [...all.values()];
}

/**
 * What a lane's commands took: { steps: [{ hash, title, built, commands }], others, total }. A step's commit, and its
 * findings commit, has the runs since the commit before it, which are those that ran on that commit. `others` are the
 * runs of the lane's other commits, as a ship's gate, and of what is not committed yet. A run another run started is
 * left out, since its time is in that one's.
 */
export function laneTimes(root, config, lane) {
  const runs = readRuns(root).filter((e) => !e.within && (e.branch === lane.branch || e.lane === lane.n));
  const left = new Set(runs);
  const steps = stepCommits(root, config, lane).map(({ hash, parent, title, built }) => {
    const own = [...left].filter((e) => e.commit === parent);
    for (const e of own) left.delete(e);
    return { hash, title, built, commands: byCommand(own) };
  });
  const sum = (key) => runs.reduce((s, e) => s + e[key], 0);
  return { steps, others: byCommand(left), total: { runs: runs.length, ms: sum('ms'), waited: sum('waited') } };
}

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const waitedFor = (ms) => (Math.round(ms / 1000) ? `, and waited ${duration(ms)} for the lock` : '');

/** A lane's times as lines of text. */
export function formatTimes(n, { steps, others, total }) {
  const width = Math.max(0, ...[...steps.flatMap((s) => s.commands), ...others].map((c) => c.name.length));
  const commandLines = (commands) =>
    commands.map((c) => `  ${c.name.padEnd(width)}  ${count(c.runs, 'run')}${c.skipped ? ` (${c.skipped} skipped)` : ''}, ${duration(c.ms)}${waitedFor(c.waited)}`);
  const lines = [`D${n} — what its commands took, as logged on this machine`];
  for (const s of steps) {
    lines.push('', `${s.title} (${s.hash.slice(0, 12)})${s.built === null ? '' : `, built in ${s.built} min`}`);
    lines.push(...(s.commands.length ? commandLines(s.commands) : ['  no run logged']));
  }
  if (others.length) lines.push('', 'other commits, and what is not committed yet', ...commandLines(others));
  const timed = steps.filter((s) => s.built !== null);
  const building = timed.length ? `${timed.reduce((s, c) => s + c.built, 0)} min, by the Time: lines of ${count(timed.length, 'commit')}` : 'no commit of a step has a Time: line';
  lines.push('', `total: ${count(total.runs, 'run')}, ${duration(total.ms)}${waitedFor(total.waited)}`, `building time: ${building}`);
  return lines;
}
