// `slipway run <name>`: resolve a command from slipway.config.json, take the lock when it is listed under one,
// and spawn it through the platform's shell with the SLIPWAY_* variables (docs/design.md §3.3).
import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import path from 'node:path';
import { laneFromBranch } from './config.mjs';
import { currentBranch } from './git.mjs';
import { HELD, acquire } from './lock.mjs';
import { documentsOnly, dropRecord, recordGreen, stepBase, workingTree, writeChanged } from './proved.mjs';
import { timeRun } from './times.mjs';

const SAFE_POSIX = /^[\w@%+=:,./-]+$/;
const SAFE_WIN32 = /^[\w@+=:,./\\-]+$/;

/**
 * Quote one argument for the shell `spawn(..., { shell: true })` uses: /bin/sh, or cmd.exe on Windows.
 * cmd.exe expands %VAR% even inside double quotes, so a % is left outside them and escaped with ^.
 */
export function quoteArg(arg, platform = process.platform) {
  if (platform === 'win32') {
    if (arg !== '' && SAFE_WIN32.test(arg)) return arg;
    return arg
      .split('%')
      .map((part) => `"${part.replace(/"/g, '""')}"`)
      .join('^%');
  }
  if (arg !== '' && SAFE_POSIX.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** The SLIPWAY_* variables a command sees. Branch and lane are removed when they do not apply. `branch` is for a checkout that is on none. */
export function slipwayEnv({ root, config, name, pluginRoot, base = process.env, branch = currentBranch(root) }) {
  const env = { ...base, SLIPWAY_ROOT: root, SLIPWAY_COMMAND: name, SLIPWAY_PLUGIN_ROOT: pluginRoot };
  delete env.SLIPWAY_BRANCH;
  delete env.SLIPWAY_LANE;
  if (branch) env.SLIPWAY_BRANCH = branch;
  const lane = laneFromBranch(config, branch);
  if (lane) env.SLIPWAY_LANE = lane.id;
  return env;
}

/** Signal the command and everything it started: its process group on POSIX, its process tree on Windows. */
export function signalTree(child, sig) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, sig);
  } catch {
    child.kill(sig);
  }
}

/**
 * Run command `name` with extra `args`, from the repository root. Resolves to the exit code.
 * Throws an Error with code EUSAGE for an unknown name, ELOCKED when the lock cannot be had in time.
 * `output` is an open file's descriptor that takes what the command prints; without it, this process's own streams do.
 * `branch` is slipwayEnv's. Every run is logged with what it took (times.mjs).
 */
export async function runCommand({ root, config, name, args = [], pluginRoot, log = console.error, lockTimeoutMs, output, branch = currentBranch(root) }) {
  if (!Object.hasOwn(config.commands, name)) {
    const e = new Error(`no command "${name}" in slipway.config.json; it names: ${Object.keys(config.commands).join(', ')}`);
    e.code = 'EUSAGE';
    throw e;
  }
  // The step check is sized by the plugin: the paths changed since the last tree proved green here (§3.3). An argument
  // may make the command prove less than the tree, so only a run without one is skipped or records (record 0008).
  const whole = args.length === 0;
  let tree = null;
  let documents = false;
  let base;
  let against = null;
  const env = slipwayEnv({ root, config, name, pluginRoot, branch });
  const timed = timeRun({ root, config, branch, name, args, warn: (m) => log(`slipway: ${m}`) });
  const say = (instead = '') => {
    const n = against.changed.length;
    log(`slipway: step-check against ${against.why}; ${n} changed path${n === 1 ? '' : 's'}${instead}`);
  };
  if (name === 'step-check') {
    const i = args.indexOf('--base');
    if (i >= 0) {
      if (i + 1 >= args.length) throw Object.assign(new Error('--base needs a ref'), { code: 'EUSAGE' });
      base = args[i + 1];
      args = [...args.slice(0, i), ...args.slice(i + 2)];
    }
    against = stepBase(root, config, { base });
    // Both need a tree the command proved here. Neither waits for the lock, so what is decided here is what runs.
    const proved = whole && against.recorded;
    const skipped = proved && against.changed.length === 0;
    documents = proved && documentsOnly(config, against.changed);
    say(skipped ? ', so nothing runs' : documents ? ', all in proof.documents, so slipway docs-check runs in place of the command' : '');
    if (skipped) {
      timed.skip();
      timed.write();
      return 0;
    }
  }
  // Whether the run is of the step check's own command on the whole tree. With --base it is, and says so only when red.
  const proves = args.length === 0 && (name === 'step-check' || (name === 'check' && config.commands.check === config.commands['step-check']));
  const command = documents
    ? [process.execPath, path.join(pluginRoot, 'bin', 'slipway'), 'docs-check'].map((a) => quoteArg(a)).join(' ')
    : [config.commands[name], ...args.map((a) => quoteArg(a))].join(' ');
  let release = () => {};
  const locked = config.locks.tiers.includes(name) && !documents;
  try {
    if (locked) {
      release = await timed.lock(acquire(root, name, { timeoutMs: lockTimeoutMs, onWait: (m) => log(`slipway: ${m}`) }));
      env[HELD] = release.token;
    }
    // Files may have changed while the lock was waited for: what the command proves is the tree as it stands now.
    if (against) {
      if (locked) {
        const before = against;
        against = stepBase(root, config, { base });
        if (against.current !== before.current || against.base !== before.base) say();
      }
      env.SLIPWAY_CHANGED_PATHS = writeChanged(root, against.changed);
      env.SLIPWAY_BASE = against.base;
      tree = against.current;
    } else if (proves) {
      try {
        tree = workingTree(root);
      } catch (err) {
        log(`slipway: this check will not count for the step check: ${err.message}`);
      }
    }
    const code = await timed.command(() => new Promise((resolve, reject) => {
      // On POSIX the command leads its own process group, so a signal reaches every process it started
      // and the lock is not released while any of them still runs.
      const stdio = output === undefined ? 'inherit' : ['ignore', output, output];
      const child = spawn(command, { cwd: root, shell: true, stdio, env, detached: process.platform !== 'win32' });
      if (child.pid) release.setChild?.(child.pid);
      const signals = process.platform === 'win32' ? ['SIGINT', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
      const forward = (sig) => signalTree(child, sig);
      for (const s of signals) process.on(s, forward);
      const done = () => signals.forEach((s) => process.off(s, forward));
      child.on('error', (err) => {
        done();
        reject(err);
      });
      child.on('close', (code, signal) => {
        done();
        resolve(code ?? 128 + (constants.signals[signal] ?? 0));
      });
    }));
    // A green run records the tree as it stood before the run; a red one takes the record away when it ran on the recorded
    // tree or, where it was the command and not docs-check, on one that differs from it in documents alone (§14).
    if (tree && proves) {
      if (code !== 0) dropRecord(root, tree, documents ? null : config);
      else if (whole) recordGreen(root, tree, name);
    }
    return code;
  } finally {
    release();
    timed.write();
  }
}
