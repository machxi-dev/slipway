// The queue of `slipway auto`: which lane is next, why another is not, and the runner's log (record 0007).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, ConfigError, normalize } from './config.mjs';
import { commonDir, remoteBranches, remoteHead, showFile } from './git.mjs';
import { laneStops, openLanes } from './lane.mjs';
import { RUNNER_LOCK, acquire } from './lock.mjs';
import { CI_VALUES, ciOf, contractOf } from './plan.mjs';
import { needStops } from './stops.mjs';

const usage = (message) => Object.assign(new Error(message), { code: 'EUSAGE' });
/** On one line, and without what a terminal would act on. */
export const plain = (text) => text.replace(/[\u0000-\u0020\u007f-\u009f]+/g, ' ').trim();

// ---- the log -----------------------------------------------------------------------------------------------

/** One JSON line per event, in the git common directory, so every worktree of the clone shares it. */
export const logPath = (cwd) => path.join(commonDir(cwd), 'slipway', 'auto.jsonl');

/**
 * Every event the log holds, in order: { at, lane, event, ... }, where `event` is
 * - `run`, at each start, the one event of no lane: { tampered }, the lanes tamperedLanes found, if any;
 * - `stage`, around what the runner itself does in the worktree: { stage, done }, `stage` being `worktree`, `open` or
 *   `merge-in`, and `done` false before it and true after. Where it ends the log, a run was cut off in it;
 * - `session`, before one starts: { id, kind, cap, head, seal }, `kind` being `step`, `review`, `fix`, `fit` or `ship`,
 *   with `step` its number, or `cause`, `red` or `merge`, for a fix; `seal` is sealOf of a key no session is told;
 * - `session-end`: { id, ended, cost, key, left }, `key` that key and `left` a print of what the session left uncommitted,
 *   with `words`, what a fix or review session said last;
 * - `checked`, the lane's limits seen to be as they were before its last session: { left };
 * - `fit`, a plan judged to fit still: { main }, the default branch's commit it was judged against;
 * - `gate`, a green gate alone: { head, ms }, with `alone` where it ran in a checkout of that commit and nothing beside it;
 * - `proof`, a green gate, with CI where the lane has it: { head, ms, ci };
 * - `stop`: { head, reason, decide, left }, with `words`, what a session said, `red`, the red command's { said, where,
 *   output }, `security`, the review comments' lines that told of a finding, `limits`, that it was for what limits the
 *   lane or for a branch that lost a commit, `fit`, the default branch's commit the plan does not fit, and `ship`, that
 *   it was in the lane's ship;
 * - `told`: the notice of the proof or the stop before it was given;
 * - `merge`, one per stage a to-merge lane's ship reached: { stage, head }, `head` the commit that merges. In order:
 *   `prepared`, the ship commit a session has pushed, with `base`, the proved commit it is on; `caught-up`, the default
 *   branch merged in on top of it; `proved`, its proof told on the pull request; `merging`, before the forge is asked;
 *   `merged`, with { commit, url }; then `tagged`, `released` and `cleaned`, each once done; and `closed`, the end. The
 *   first two say that a ship commit is the runner's; before `prepared`, shipSessionOf reads it from the session. Where one from `merging` on ends the lane's log, a run was
 *   cut off in a merge.
 *
 * `head` is the lane branch's commit on origin. A line that is no event, as one cut short by a crash, is skipped, and so
 * is one the runner cannot have written (genuine).
 */
export const readLog = (cwd) => genuine(readLines(cwd)).events;

/** The lanes whose session wrote to the log after its runner died, where no run has begun since. */
export const tamperedLanes = (cwd) => genuine(readLines(cwd)).tampered;

/** What a session's `session` event has of the key that only its `session-end` tells. */
export const sealOf = (key) => createHash('sha256').update(key).digest('hex');

function readLines(cwd) {
  let text;
  try {
    text = readFileSync(logPath(cwd), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return text.split('\n').flatMap((line) => {
    try {
      const e = JSON.parse(line);
      return typeof e?.event === 'string' && (Number.isInteger(e.lane) || e.event === 'run') ? [e] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The events without those a session added once its runner had died: { events, tampered }. While a session runs, the
 * runner writes nothing, and ends it with the key its seal was made of, which it kept to itself. So what follows a
 * sealed session is the runner's only from that end on, or from the next run's start.
 */
function genuine(all) {
  let open = null;
  let tampered = new Set();
  const events = all.filter((e) => {
    if (e.event === 'run') {
      open = null;
      tampered = new Set();
    } else if (open) {
      if (e.event !== 'session-end' || e.id !== open.id || typeof e.key !== 'string' || sealOf(e.key) !== open.seal) {
        tampered.add(open.lane);
        return false;
      }
      open = null;
    } else if (e.event === 'session' && typeof e.seal === 'string') open = e;
    return true;
  });
  return { events, tampered: [...tampered] };
}

/** Add an event to the log. */
export function logEvent(cwd, event) {
  const file = logPath(cwd);
  mkdirSync(path.dirname(file), { recursive: true });
  let last = '\n';
  try {
    last = readFileSync(file, 'utf8').at(-1) ?? '\n';
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  // A line a crash cut short has no end, and would take this one with it.
  appendFileSync(file, `${last === '\n' ? '' : '\n'}${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

const amount = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;

/** What lane n's sessions have cost, in US dollars. One with no end in the log counts as its whole cap. */
export function spent(events, n) {
  const sessions = new Map();
  for (const e of events) {
    if (e.lane !== n || !['session', 'session-end'].includes(e.event)) continue;
    const cost = e.event === 'session' ? e.cap : e.cost;
    if (amount(cost)) sessions.set(e.id, cost);
  }
  return [...sessions.values()].reduce((sum, cost) => sum + cost, 0);
}

/** What a lane may still spend, in whole cents: its plan's limit for each step and for the ship, less what it spent. */
export function leftToSpend(plan, events, n) {
  const { spend } = contractOf(plan);
  const left = spend.step * plan.steps.length + spend.ship - spent(events, n);
  return Math.max(0, Math.floor(left * 100 + 1e-6) / 100);
}

// ---- the queue ---------------------------------------------------------------------------------------------

/**
 * The config the runner obeys: the one on origin's default branch, as fetched. Origin says which branch that is, since a
 * checkout's config may name another, and a branch or a commit that is only here may be a lane's. `branch` is what it
 * says, when it was asked already.
 */
export function defaultConfig(root, branch = remoteHead(root)) {
  if (branch === null) throw usage('origin does not say which branch is its default one: slipway auto needs an origin whose HEAD is a branch it has');
  const file = `${CONFIG_FILE} on origin/${branch}`;
  const text = showFile(root, `refs/remotes/origin/${branch}`, CONFIG_FILE);
  if (text === null) throw usage(`no ${file}, and slipway auto obeys no other`);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(file, [`not valid JSON: ${err.message}`]);
  }
  const config = normalize(raw, file);
  if (config.defaultBranch !== branch) throw usage(`${file} names ${config.defaultBranch} as the default branch, and origin's is ${branch}; make them agree`);
  return config;
}

/**
 * The start of the ship session that made the commit `head`, where the runner was cut off before it could log the commit
 * as `prepared`: the lane's last session, on that commit's one parent. Null where another made it, as the operator: after
 * a stop on an earlier commit, or later than the session is known to have ended. `own` are the lane's events.
 */
export function shipSessionOf(root, own, head) {
  const i = own.findLastIndex((e) => e.event === 'session');
  if (own[i]?.kind !== 'ship') return null;
  const later = own.slice(i + 1);
  if (later.some((e) => (e.event === 'merge' && e.stage === 'prepared') || (e.event === 'stop' && e.head !== head))) return null;
  const [parents, committed] = execFileSync('git', ['log', '-1', '--format=%P%n%ct', head], { cwd: root, encoding: 'utf8' }).split('\n');
  const end = later.find((e) => e.event === 'session-end');
  return parents === own[i].head && !(end && Number(committed) * 1000 > Date.parse(end.at)) ? own[i] : null;
}

/** Where a lane stands, as { state, why, waitsFor, logged }: see laneQueue. */
function standing({ root, config, lane, known, events, head, named, began }) {
  const { n, plan, status, branch } = lane;
  const contract = contractOf(plan);
  const at = (state, why = [], { waitsFor = [], logged = false } = {}) => ({ state, why, waitsFor, logged });
  // Before its autonomy, which is read from one of them.
  if (lane.claims.length > 1) return at('stopped', [`its plan is on more than one branch, each named by its own copy: ${lane.claims.join(', ')}`]);
  // An `Autonomy:` nobody can read may have been meant as to-merge, so it is told and not taken for `off`.
  if (contract.autonomy === 'off' && !contract.problems.some((p) => p.key === 'Autonomy')) return at('off');
  if (contract.problems.length) return at('stopped', contract.problems.map((p) => p.message));
  // No default stands in for the plan's own word (record 0009). Without a forge there is no run, whatever it says.
  if (config.forge !== 'none' && ciOf(plan) === null) return at('stopped', [`its plan needs a "- CI:" line that is one of ${CI_VALUES.join(', ')}`]);
  if (lane.names !== branch) return at('stopped', [`its plan is for the branch ${lane.names}, and is on ${branch}`]);
  const { stops } = needStops(known, n);
  if (stops.length) return at('stopped', stops);

  const own = events.filter((e) => e.lane === n && e.event !== 'told');
  const last = own.at(-1);
  const runners = () => contract.autonomy === 'to-merge' && (own.some((e) => e.event === 'merge' && e.head === head) || shipSessionOf(root, own, head) !== null);
  const shipped = status === 'shipped' && !runners();
  // What came after a stop, as a run that named the lane, has taken its place. A branch that moved is an answer to any
  // stop but a security finding's, which only the operator's word releases: anyone's push moves a branch.
  const holds = last?.event === 'stop' && (last.head === head || (last.security?.length > 0 && !shipped));
  if (holds && !(named.includes(n) && events.indexOf(last) < began)) {
    return at('stopped', [plain(String(last.reason ?? '')) || 'no reason was logged'], { logged: true });
  }
  if (shipped) return at('ready', ['it has a ship commit the runner did not make, which has not merged']);
  const waitsFor = contract.needs.filter((m) => !known.shipped.has(m)).sort((a, b) => a - b);
  if (waitsFor.length) return at('waits', [], { waitsFor });
  const proof = own.findLast((e) => e.event === 'proof');
  if (contract.autonomy === 'to-ready' && proof?.head === head) return at('ready', ['it is built and proved, and waits for /slipway:ship']);
  return at('start');
}

/**
 * The lanes on origin that are planned or in progress, or whose ship commit has not merged, in number order. Each is
 * openLanes's lane with { head, autonomy, left, state, why, waitsFor, logged, stops, warnings }:
 * - `start`: it can start, or go on;
 * - `waits`: a lane it needs has not merged, `waitsFor` naming each;
 * - `ready`: it waits for the operator to ship it;
 * - `stopped`: `why` says for what, `logged` that the words are the log's, which a session may have written; a logged
 *   stop is tried again once the branch has moved, or when `named` has the lane's number, and one for a security finding
 *   only when it is named;
 * - `off`: the operator's, and no part of the queue.
 *
 * `began` is how many events the log held when the run began, readLog(root).length. A run that reads the queue again
 * after each lane gives it, so that naming a lane takes up the stop it had before, and never one from this run.
 *
 * `stops` and `warnings` are laneStops's: a reason there ends a to-merge lane before its merge, not before its start.
 */
export function laneQueue(root, config, { named = [], events = readLog(root), began = events.length, branches } = {}) {
  const { found, known, lanes } = openLanes(root, config, branches);
  return found
    // With two copies of a plan, the status is one copy's, and must not hide the other.
    .filter((lane) => lane.claims.length > 1 || ['planned', 'in progress', 'shipped'].includes(lane.status))
    .map((lane) => {
      const head = execFileSync('git', ['rev-parse', '--verify', lane.ref], { cwd: root, encoding: 'utf8' }).trim();
      const stand = standing({ root, config, lane, known, events, head, named, began });
      // After the ship commit the check would name that commit's own files (§4.2).
      const read = stand.state !== 'off' && lane.status !== 'shipped';
      const { stops, warnings } = read ? laneStops(root, config, lane, { lanes, known }) : { stops: [], warnings: [] };
      return { ...lane, head, autonomy: contractOf(lane.plan).autonomy, left: leftToSpend(lane.plan, events, lane.n), ...stand, stops, warnings };
    });
}

/** The lane the runner takes next, or null. */
export const nextLane = (queue) => queue.find((l) => l.state === 'start') ?? null;

/**
 * The lanes a run would take, in its order, were every one to end as its plan allows: a to-merge lane with no reason to
 * stop merges, and lets those that need it start.
 */
export function runOrder(queue, max = Infinity) {
  const merged = new Set();
  const order = [];
  while (order.length < max) {
    const next = queue.find((l) => !order.includes(l) && (l.state === 'start' || (l.state === 'waits' && l.waitsFor.every((m) => merged.has(m)))));
    if (!next) break;
    order.push(next);
    if (next.autonomy === 'to-merge' && !next.stops.length) merged.add(next.n);
  }
  return order;
}

const names = (lanes) => lanes.map((m) => `D${m}`).join(', ');

/** What `slipway auto --dry-run` prints: the order, then the lanes that would not start, each with its reasons. */
export function queueLines(queue, max) {
  const order = runOrder(queue, max);
  const details = (l) => [
    // A reason that stands in the lane's own line is not said twice; one from the log hides none of the script's.
    ...l.stops.filter((s) => l.logged || !l.why.some((w) => s.endsWith(w))).map((s) => `   stop: ${plain(s)}`),
    ...l.warnings.map((w) => `   warning: ${plain(w)}`),
  ];
  const told = (l) => {
    if (l.state === 'off') return `D${l.n}: off`;
    if (l.state === 'start') return `D${l.n} (${l.autonomy}): can start, and --max is reached before it`;
    return `D${l.n} (${l.autonomy}): ${l.state === 'waits' ? `waits for ${names(l.waitsFor)}` : `${l.state}: ${plain(l.why.join('; '))}`}`;
  };
  const lines = order.flatMap((l, i) => [
    `${i + 1}. D${l.n} (${l.autonomy}): ${l.state === 'waits' ? `can start once ${names(l.waitsFor)} has merged` : 'can start'}, $${l.left.toFixed(2)} left to spend`,
    ...details(l),
  ]);
  if (!order.length) lines.push('no lane can start');
  return [...lines, ...queue.filter((l) => !order.includes(l)).flatMap((l) => [told(l), ...details(l)])];
}

/** The queue of one run: the lanes named are the whole of it, and each has to be there. */
export function runQueue(root, config, { named = [], ...options } = {}) {
  const queue = laneQueue(root, config, { named, ...options });
  for (const n of named) if (!queue.some((l) => l.n === n)) throw usage(`D${n} has no plan on a lane branch on origin that is still to merge`);
  return named.length ? queue.filter((l) => named.includes(l.n)) : queue;
}

/** `slipway auto --dry-run`: the lines to print. It takes no lock and writes nothing but the refs its fetch brings. */
export function dryRun(root, { named = [], max } = {}) {
  const branches = remoteBranches(root);
  return queueLines(runQueue(root, defaultConfig(root), { named, branches }), max);
}

/** Take the runner's lock, or refuse: one runner to a clone. Resolves to the release function. */
export async function holdRunner(root) {
  try {
    return await acquire(root, 'slipway auto', { name: RUNNER_LOCK, timeoutMs: 0 });
  } catch (err) {
    if (err.code === 'ELOCKED') err.message = `another slipway auto runs in this clone: ${err.message}`;
    throw err;
  }
}
