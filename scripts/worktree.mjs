// `slipway worktree D<n>`: a lane's worktree, its copied files and its setup (docs/design.md §3.3, §4.2, §14).
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { laneWorktree, loadConfig } from './config.mjs';
import { listFiles, mainRoot, showFile } from './git.mjs';
import { branchOf, findLane, parseLaneArg, remoteLanes } from './lane.mjs';
import { SHIPPED_HEADER, readRows } from './ledger.mjs';
import { listPlans, parsePlan, planName, statusWord } from './plan.mjs';
import { localComments } from './forge.mjs';
import { slipwayEnv } from './run.mjs';

const usage = (message) => Object.assign(new Error(message), { code: 'EUSAGE' });
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const ok = (cwd, args) => git(cwd, args).status === 0;

/** A path as compared with another: real (macOS /var is /private/var), and without case on Windows. */
const norm = (p) => {
  let r = path.resolve(p);
  try {
    r = realpathSync.native(r);
  } catch {}
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

/** Whether git still lists `dir` as one of the repository's worktrees. */
function registered(main, dir) {
  // git prints the real path; the lane's may run through a symlink.
  const out = git(main, ['worktree', 'list', '--porcelain']).stdout ?? '';
  return out.split('\n').some((l) => l.startsWith('worktree ') && norm(l.slice(9)) === norm(dir));
}

/**
 * The lane's branch where the checkout `root` has no plan for it (§14): the branch whose own plan for the lane names it
 * in `- Branch:`, among the local branches, then origin's lane branches (fetched, or read as they are here when the
 * fetch fails). Two such branches are refused, both named; with none, lane.branch.
 */
function planBranch(root, config, lane) {
  const file = path.posix.join(config.docs.plans.replaceAll('\\', '/'), planName(lane.n));
  const names = (ref, branch) => {
    const text = showFile(root, ref, file);
    return text !== null && branchOf(parsePlan(text)) === branch;
  };
  const found = [];
  const heads = (git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).stdout ?? '').split('\n').map((l) => l.trim());
  for (const ref of heads) {
    if (!ref.startsWith('refs/heads/')) continue;
    const branch = ref.slice('refs/heads/'.length);
    if (branch !== config.defaultBranch && names(ref, branch)) found.push(branch);
  }
  for (const r of remoteLanes(root, config)) {
    const branch = r.ref.slice('refs/remotes/origin/'.length);
    if (r.n === lane.n && !found.includes(branch) && names(r.ref, branch)) found.push(branch);
  }
  if (found.length > 1) {
    throw usage(`D${lane.n} has a plan naming its own branch on each of ${found.join(' and ')}; correct the plan on the branch that is not D${lane.n}'s, then run this again`);
  }
  return found[0] ?? lane.branch;
}

/**
 * Make (or reuse) the lane's worktree. Returns { path, branch, created, copied, skipped, setup }, where setup
 * is the lane.setup exit code, or null when it did not run. `log` receives progress lines.
 */
export function makeWorktree(root, config, arg, { pluginRoot, log = () => {} } = {}) {
  const found = findLane(root, config, arg);
  // Run from a checkout without the lane's plan, as the main checkout on the default branch: the plan on a branch says.
  const lane = found.plan ? found : { ...found, branch: planBranch(root, config, found) };
  const main = mainRoot(root);
  const dir = laneWorktree(config, main, lane.n);
  const out = { path: dir, branch: lane.branch, created: false, copied: [], skipped: [], setup: null };
  if (existsSync(dir)) {
    const head = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const top = git(dir, ['rev-parse', '--show-toplevel']);
    if (head.status !== 0 || path.resolve(top.stdout.trim()) !== path.resolve(dir)) throw usage(`${dir} exists and is not a worktree; move it aside`);
    if (head.stdout.trim() !== lane.branch) throw usage(`${dir} is a worktree on ${head.stdout.trim()}, not ${lane.branch}`);
    return out;
  }
  let args;
  if (ok(main, ['show-ref', '--verify', '-q', `refs/heads/${lane.branch}`])) args = [dir, lane.branch];
  else if (ok(main, ['show-ref', '--verify', '-q', `refs/remotes/origin/${lane.branch}`])) args = ['-b', lane.branch, dir, `origin/${lane.branch}`];
  else {
    // A new lane starts from the default branch, never from whatever this checkout has.
    const from = ok(main, ['show-ref', '--verify', '-q', `refs/remotes/origin/${config.defaultBranch}`]) ? `origin/${config.defaultBranch}` : config.defaultBranch;
    args = ['-b', lane.branch, '--no-track', dir, from];
  }
  const r = git(root, ['worktree', 'add', '-q', ...args]);
  if (r.status !== 0) throw new Error(`git worktree add: ${r.stderr.trim()}`);
  out.created = true;
  log(`worktree ${dir} on ${lane.branch}`);
  // Files the lane needs that git does not carry; named, never printed (§14).
  for (const f of config.lane.copy) {
    const from = path.join(main, f);
    const to = path.join(dir, f);
    if (!existsSync(from)) {
      out.skipped.push(f);
      log(`skipped ${f}: not in ${main}`);
    } else if (existsSync(to)) log(`kept ${f}`);
    else {
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(from, to);
      out.copied.push(f);
      log(`copied ${f}`);
    }
  }
  if (config.lane.setup) {
    log(`lane.setup: ${config.lane.setup}`);
    const env = slipwayEnv({ root: dir, config, name: 'lane.setup', pluginRoot });
    const s = spawnSync(config.lane.setup, { cwd: dir, shell: true, stdio: 'inherit', env });
    out.setup = s.status ?? 1;
  }
  return out;
}

/** The worktree that has `branch` checked out, or null; an entry whose folder is gone (prunable) is none. */
function worktreeOn(main, branch) {
  const out = git(main, ['worktree', 'list', '--porcelain']).stdout ?? '';
  let dir = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) dir = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && existsSync(dir)) return dir;
  }
  return null;
}

/**
 * Bring the local default branch up to origin's (§4.5 step 9, §14): a fast-forward pull where a checkout has it,
 * a fetch into the branch where none does. Throws, before anything is removed, when it cannot.
 */
function updateDefault(main, config, log) {
  if (!ok(main, ['remote', 'get-url', 'origin'])) return;
  const target = config.defaultBranch;
  const at = worktreeOn(main, target);
  const args = at ? ['pull', '--ff-only', '-q', 'origin', target] : ['fetch', '-q', 'origin', `${target}:${target}`];
  const r = git(at ?? main, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout || r.error?.message || '').trim()}; nothing was removed`);
  log(at ? `pulled ${target} in ${at}` : `updated ${target} from origin`);
}

/**
 * The lane's branch, from its plan's `- Branch:` line: the worktree's plan while git still has the worktree, else this
 * checkout's, else the default branch's, which has the plan once the lane is merged and pulled; the lane.branch
 * pattern only where no plan is found. Run from a main checkout on another branch, the plan is on neither.
 */
function laneBranchOf(root, main, dir, config, arg) {
  if (registered(main, dir)) return findLane(dir, config, arg).branch;
  const lane = findLane(root, config, arg);
  if (lane.plan) return lane.branch;
  const file = path.posix.join(config.docs.plans.replaceAll('\\', '/'), planName(lane.n));
  const text = showFile(main, config.defaultBranch, file);
  return (text && branchOf(parsePlan(text))) || lane.branch;
}

/** The one command that deletes the empty folder `dir`, quoted for the platform's shell. */
export function rmdirCommand(dir, platform = process.platform) {
  return platform === 'win32' ? `rmdir "${dir}"` : `rmdir '${dir.replaceAll("'", "'\\''")}'`;
}

/** What a held folder's line says: what holds it, and `worktree clean` to run once that has let it go. */
const heldLine = (main, n) =>
  `it could not be deleted because something, such as a shell, is inside it; close any shell inside it, then run slipway worktree clean D${n} from ${main}`;

/**
 * The shipped lanes' numbers, in order: a row in SHIPPED.md or a plan whose status is shipped, in the checkout `root`
 * or on the local default branch, which a main checkout on another branch has the lane's merge on. Nothing is fetched.
 */
export function shippedLanes(root, config) {
  const main = mainRoot(root);
  const dir = config.docs.plans.replaceAll('\\', '/').replace(/\/+$/, '');
  const ref = config.defaultBranch;
  const shippedFile = path.join(root, config.docs.plans, 'SHIPPED.md');
  const nums = new Set();
  for (const text of [existsSync(shippedFile) ? readFileSync(shippedFile, 'utf8') : '', showFile(main, ref, `${dir}/SHIPPED.md`) ?? '']) {
    for (const r of readRows(text, SHIPPED_HEADER)) nums.add(r.n);
  }
  for (const p of listPlans(path.join(root, config.docs.plans))) if (statusWord(p.plan.header.Status) === 'shipped') nums.add(p.n);
  for (const f of listFiles(main, ref, dir)) {
    const m = /^D(\d+)\.md$/.exec(f);
    if (!m || nums.has(Number(m[1]))) continue;
    const text = showFile(main, ref, `${dir}/${f}`);
    if (text !== null && statusWord(parsePlan(text).header.Status) === 'shipped') nums.add(Number(m[1]));
  }
  return [...nums].sort((a, b) => a - b);
}

/**
 * `slipway worktree clean [D<n>]`, the operator's alone (§4.5 step 9, §14): delete the empty folder a shipped lane's
 * worktree left, at the path lane.worktree gives, with one rmdir. A folder with anything in it, one something holds and
 * one git still lists are left, each said so. Nothing recurses, no file is deleted, and git is only read.
 */
export function cleanWorktrees(root, config, arg, { log = () => {} } = {}) {
  const main = mainRoot(root);
  const shipped = shippedLanes(root, config);
  let lanes = shipped;
  if (arg !== undefined) {
    const { n, k } = parseLaneArg(arg);
    if (k !== null) throw usage(`"${arg}" is a step; name the lane as D<n>`);
    if (!shipped.includes(n)) throw usage(`D${n} is not shipped: no row in SHIPPED.md and no shipped plan, here or on ${config.defaultBranch}`);
    lanes = [n];
  }
  let found = 0;
  for (const n of lanes) {
    const dir = laneWorktree(config, main, n);
    // lstat, not stat: a symlink or a Windows junction at the path is not the folder, and rmdir would remove the link.
    let stat;
    try {
      stat = lstatSync(dir, { throwIfNoEntry: false });
    } catch (err) {
      found++;
      log(`left ${dir}: it could not be read (${err.code ?? err.message}), and it is not deleted`);
      continue;
    }
    if (!stat) continue;
    found++;
    if (!stat.isDirectory()) {
      log(`left ${dir}: it is not a folder, and it is not deleted`);
      continue;
    }
    if (registered(main, dir)) {
      log(`left ${dir}: git still lists it as a worktree; run slipway worktree remove D${n}`);
      continue;
    }
    try {
      rmdirSync(dir);
      log(`removed ${dir}`);
    } catch (err) {
      if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') log(`left ${dir}: it is not empty, and neither it nor anything in it is deleted`);
      // Gone since it was found: nothing to say.
      else if (err.code !== 'ENOENT') log(`left ${dir}: ${heldLine(main, n)} again`);
    }
  }
  if (!found) log(`nothing to clean: ${arg === undefined ? 'no shipped lane has a worktree folder' : `D${lanes[0]} has no worktree folder`}`);
}

/** The lane whose lane.worktree, in the main checkout `main`, is the folder `here` (compared as norm gives it), or null. */
function laneOfFolder(config, main, here) {
  const mark = '\u0001';
  const pattern = path.resolve(main, config.lane.worktree.replace('{n}', mark).replaceAll('{repo}', path.basename(main)));
  const [before, after] = (process.platform === 'win32' ? pattern.toLowerCase() : pattern).split(mark);
  if (!here.startsWith(before) || !here.endsWith(after) || here.length < before.length + after.length) return null;
  const n = here.slice(before.length, here.length - after.length);
  return /^(0|[1-9]\d*)$/.test(n) ? Number(n) : null;
}

/**
 * `slipway worktree clean [D<n>]` run from a folder no git repository holds, as a shipped lane's emptied folder that
 * the shell this runs in is inside (§14). Nothing is deleted, since that shell is what holds it. Returns the line to
 * print: `worktree clean` to run from the main checkout beside the folder whose lane.worktree gives it, once the shell
 * has left it; without the checkout where no folder beside it is one.
 */
export function cleanOutside(cwd, arg) {
  const want = arg === undefined ? null : parseLaneArg(arg).n;
  const here = norm(cwd);
  let real = path.resolve(cwd);
  try {
    real = realpathSync.native(real);
  } catch {}
  const parent = path.dirname(real);
  let entries = [];
  try {
    entries = readdirSync(parent, { withFileTypes: true });
  } catch {}
  for (const e of entries.filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const main = path.join(parent, e.name);
    if (!lstatSync(path.join(main, '.git'), { throwIfNoEntry: false })?.isDirectory()) continue;
    let config;
    try {
      config = loadConfig(main);
    } catch {
      continue;
    }
    const n = laneOfFolder(config, main, here);
    if (n !== null) return `run slipway worktree clean D${n} from ${main}, after leaving this folder`;
  }
  return `run slipway worktree clean ${want === null ? 'D<n>' : `D${want}`}, after leaving this folder`;
}

/**
 * Bring the default branch up to date, then remove a shipped lane's worktree and branch (§4.5 step 9). Refuses a
 * worktree with changes. A folder that cannot go yet is left, with the command that deletes it printed.
 */
export function removeWorktree(root, config, arg, { log = () => {} } = {}) {
  const { n } = parseLaneArg(arg);
  const main = mainRoot(root);
  const dir = laneWorktree(config, main, n);
  // A session that shipped from the lane's worktree removes it from there: git works from the main checkout,
  // and this process leaves the directory first. A shell still inside it (on Windows) can hold it open.
  if (path.resolve(root) === path.resolve(dir)) process.chdir(main);
  updateDefault(main, config, log);
  const lane = { n, branch: laneBranchOf(root, main, dir, config, arg) };
  if (existsSync(dir)) {
    if (registered(main, dir)) {
      const r = git(main, ['worktree', 'remove', dir]);
      // On Windows git empties the folder and drops the worktree, then fails to delete a folder a shell holds
      // open. That is done enough: the branch can go, and the empty folder goes once the shell lets it.
      if (r.status !== 0 && registered(main, dir)) throw new Error(`git worktree remove: ${r.stderr.trim()}; close any shell inside ${dir}, then run \`slipway worktree remove D${lane.n}\` from ${main}`);
    }
    if (existsSync(dir)) {
      try {
        rmdirSync(dir);
      } catch (err) {
        // Files left in it, which git no longer tracks, are never deleted, and no rmdir could delete it.
        if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') log(`left ${dir}: it is not empty, and neither it nor anything in it is deleted`);
        // A shell inside it (Windows) holds it; the operator deletes it once that shell is closed, with
        // `worktree clean`, or with the rmdir from a terminal that has no slipway on its PATH.
        else if (err.code !== 'ENOENT') log(`left ${dir}: ${heldLine(main, lane.n)}, or without slipway: ${rmdirCommand(dir)}`);
      }
    }
    if (!existsSync(dir)) log(`removed ${dir}`);
  }
  if (ok(main, ['show-ref', '--verify', '-q', `refs/heads/${lane.branch}`])) {
    const r = git(main, ['branch', '-d', lane.branch]);
    if (r.status !== 0) throw new Error(`git branch -d ${lane.branch}: ${r.stderr.trim()}`);
    log(`deleted branch ${lane.branch}`);
  }
  if (ok(main, ['remote', 'get-url', 'origin']) && ok(main, ['ls-remote', '--exit-code', '--heads', 'origin', lane.branch])) {
    const r = git(main, ['push', 'origin', '--delete', lane.branch]);
    if (r.status !== 0) throw new Error(`git push origin --delete ${lane.branch}: ${r.stderr.trim()}`);
    log(`deleted origin/${lane.branch}`);
  }
  // Last, so a failed branch delete keeps the lane's record of which steps were reviewed.
  rmSync(localComments(main, lane.branch), { force: true });
}
