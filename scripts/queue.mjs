// The queue of `slipway auto`: which lane is next, why another is not, and the runner's log (record 0007).
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, ConfigError, normalize } from './config.mjs';
import { commonDir, defaultRef, remoteBranches, showFile } from './git.mjs';
import { laneStops, openLanes } from './lane.mjs';
import { RUNNER_LOCK, acquire } from './lock.mjs';
import { branchOf, contractOf } from './plan.mjs';
import { needStops } from './stops.mjs';

const usage = (message) => Object.assign(new Error(message), { code: 'EUSAGE' });

// ---- the log -----------------------------------------------------------------------------------------------

/** One JSON line per event, in the git common directory, so every worktree of the clone shares it. */
export const logPath = (cwd) => path.join(commonDir(cwd), 'slipway', 'auto.jsonl');

/**
 * Every event the log holds, in order: { at, lane, event, ... }, where `event` is
 * - `session`, before one starts: { id, kind, cap }, `kind` being `step`, `fix`, `fit` or `ship`;
 * - `session-end`: { id, ended, cost };
 * - `proof`, a green gate, with CI where the lane has it: { head };
 * - `stop`: { head, reason };
 * - `merge`, one per stage it reached: { stage, head }.
 *
 * `head` is the lane branch's commit on origin. A line that is no event, as one cut short by a crash, is skipped.
 */
export function readLog(cwd) {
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
      return Number.isInteger(e?.lane) && typeof e.event === 'string' ? [e] : [];
    } catch {
      return [];
    }
  });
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

/** The config on the default branch, which the runner obeys: a lane's, or a checkout's, may be another. */
export function defaultConfig(root, config) {
  const ref = defaultRef(root, config.defaultBranch);
  const text = ref && showFile(root, ref, CONFIG_FILE);
  if (!text) throw usage(`no ${CONFIG_FILE} on ${config.defaultBranch}, and slipway auto obeys no other`);
  const file = `${CONFIG_FILE} on ${config.defaultBranch}`;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(file, [`not valid JSON: ${err.message}`]);
  }
  return normalize(raw, file);
}

/** Where a lane stands, as { state, why, waitsFor }: see laneQueue. */
function standing({ lane, known, events, head, named }) {
  const { n, plan, status, branch } = lane;
  const contract = contractOf(plan);
  const at = (state, why = [], waitsFor = []) => ({ state, why, waitsFor });
  // An `Autonomy:` nobody can read may have been meant as to-merge, so it is told and not taken for `off`.
  if (contract.autonomy === 'off' && !contract.problems.some((p) => p.key === 'Autonomy')) return at('off');
  if (contract.problems.length) return at('stopped', contract.problems.map((p) => p.message));
  if (branchOf(plan) !== branch) return at('stopped', [`its plan names the branch ${branchOf(plan) ?? '(none)'}, and is on ${branch}`]);
  const { stops } = needStops(known, n);
  if (stops.length) return at('stopped', stops);

  const own = events.filter((e) => e.lane === n);
  const last = own.at(-1);
  // What came after a stop, as a run that named the lane, has taken its place.
  if (last?.event === 'stop' && last.head === head && !named.includes(n)) return at('stopped', [String(last.reason ?? 'no reason was logged')]);
  if (status === 'shipped' && !own.some((e) => e.event === 'merge' || (e.event === 'session' && e.kind === 'ship'))) {
    return at('ready', ['the operator made its ship commit, and it is not merged yet']);
  }
  const waitsFor = contract.needs.filter((m) => !known.shipped.has(m)).sort((a, b) => a - b);
  if (waitsFor.length) return at('waits', [], waitsFor);
  const proof = own.findLast((e) => e.event === 'proof');
  if (contract.autonomy === 'to-ready' && proof?.head === head) return at('ready', ['it is built and proved, and waits for /slipway:ship']);
  return at('start');
}

/**
 * The lanes on origin that are planned or in progress, or whose ship commit has not merged, in number order. Each is
 * openLanes's lane with { head, autonomy, left, state, why, waitsFor, stops, warnings }:
 * - `start`: it can start, or go on;
 * - `waits`: a lane it needs has not merged, `waitsFor` naming each;
 * - `ready`: it waits for the operator to ship it;
 * - `stopped`: `why` says for what; tried again once its branch has moved, or when `named` has its number;
 * - `off`: the operator's, and no part of the queue.
 *
 * `stops` and `warnings` are laneStops's: a reason there ends a to-merge lane before its merge, not before its start.
 */
export function laneQueue(root, config, { named = [], events = readLog(root), branches } = {}) {
  const { found, known, lanes } = openLanes(root, config, branches);
  return found
    .filter((lane) => ['planned', 'in progress', 'shipped'].includes(lane.status))
    .map((lane) => {
      const head = execFileSync('git', ['rev-parse', '--verify', lane.ref], { cwd: root, encoding: 'utf8' }).trim();
      const stand = standing({ lane, known, events, head, named });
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

/** On one line, and without what a terminal would act on. */
const plain = (text) => text.replace(/[\u0000-\u0020\u007f-\u009f]+/g, ' ').trim();
const names = (lanes) => lanes.map((m) => `D${m}`).join(', ');

/** What `slipway auto --dry-run` prints: the order, then the lanes that would not start, each with its reasons. */
export function queueLines(queue, max) {
  const order = runOrder(queue, max);
  const details = (l) => [
    // A reason that stands in the lane's own line is not said twice.
    ...l.stops.filter((s) => !l.why.some((w) => s.endsWith(w))).map((s) => `   stop: ${plain(s)}`),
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

/** `slipway auto --dry-run`: the lines to print. It takes no lock and writes nothing but the refs its fetch brings. */
export function dryRun(root, checkoutConfig, { named = [], max } = {}) {
  const branches = remoteBranches(root);
  const config = defaultConfig(root, checkoutConfig);
  const queue = laneQueue(root, config, { named, branches });
  for (const n of named) if (!queue.some((l) => l.n === n)) throw usage(`D${n} has no plan on a lane branch on origin that is still to merge`);
  // Lanes that are named are the whole run.
  return queueLines(named.length ? queue.filter((l) => named.includes(l.n)) : queue, max);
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
