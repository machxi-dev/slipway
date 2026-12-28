// `slipway worktree D<n>`: a lane's worktree, its copied files and its setup (docs/design.md §3.3, §4.2, §14).
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { laneFromBranch, laneWorktree, loadConfig } from './config.mjs';
import { currentBranch, listFiles, mainRoot, remoteBranches, showFile } from './git.mjs';
import { branchOf, findLane, parseLaneArg } from './lane.mjs';
import { SHIPPED_HEADER, readRows } from './ledger.mjs';
import { listPlans, parsePlan, planName, statusWord } from './plan.mjs';
import { localComments, mergedAs } from './forge.mjs';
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

/** What git lists as the repository's worktrees: [{ path, branch, detached, locked }], `branch` by its short name or null. */
function worktrees(main) {
  const list = [];
  for (const line of (git(main, ['worktree', 'list', '--porcelain']).stdout ?? '').split('\n')) {
    if (line.startsWith('worktree ')) list.push({ path: line.slice(9), branch: null, detached: false, locked: false });
    else if (line.startsWith('branch refs/heads/')) list.at(-1).branch = line.slice('branch refs/heads/'.length);
    else if (line === 'detached') list.at(-1).detached = true;
    else if (/^locked( |$)/.test(line)) list.at(-1).locked = true;
  }
  return list;
}

/** git's entry for the worktree `dir`, or undefined. git prints the real path; the lane's may run through a symlink. */
const registered = (main, dir) => worktrees(main).find((w) => norm(w.path) === norm(dir));

/**
 * The lane's branch where the checkout `root` has no plan for it (§14): the branch the lane's plan names in `- Branch:`
 * on the local branches and origin's (fetched, or read as they are here when the fetch fails); lane.branch only when no
 * plan names one. Refused, naming the branches: plans naming different branches; a named branch neither here nor on
 * origin; a local branch whose own plan does not name it where origin's copy of it does, since that local tip is stale.
 */
function planBranch(root, config, lane) {
  const file = path.posix.join(config.docs.plans.replaceAll('\\', '/'), planName(lane.n));
  const heads = (git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).stdout ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((r) => r.startsWith('refs/heads/'))
    .map((r) => r.slice('refs/heads/'.length));
  const remote = remoteBranches(root).filter((b) => b !== 'HEAD');
  // What the lane's plan on each branch names: [{ at, names }], `at` the branch here or `origin/<branch>`.
  const plans = [];
  for (const [at, ref] of [...heads.map((b) => [b, `refs/heads/${b}`]), ...remote.map((b) => [`origin/${b}`, `refs/remotes/origin/${b}`])]) {
    const text = showFile(root, ref, file);
    const names = text === null ? null : branchOf(parsePlan(text));
    if (names) plans.push({ at, names });
  }
  const named = [...new Set(plans.map((p) => p.names))];
  if (!named.length) return lane.branch;
  const where = (b) => plans.filter((p) => p.names === b).map((p) => p.at).join(', ');
  const again = 'then run this again';
  if (named.length > 1) {
    const list = named.map((b) => `${b} (on ${where(b)})`).join(' and ');
    throw usage(`D${lane.n}'s plans name different branches: ${list}; correct the plans that do not name D${lane.n}'s branch, ${again}`);
  }
  const [branch] = named;
  const here = heads.includes(branch);
  if (!here && !remote.includes(branch)) throw usage(`D${lane.n}'s plan (on ${where(branch)}) names ${branch}, which is neither here nor on origin; correct the plan or push ${branch}, ${again}`);
  const own = (at) => plans.some((p) => p.at === at);
  if (here && !own(branch) && own(`origin/${branch}`)) {
    throw usage(`${branch} here has no plan naming it for D${lane.n}, and origin/${branch} has: ${branch} here is behind or apart from origin's; bring it up to origin/${branch}, or delete it here, ${again}`);
  }
  return branch;
}

/**
 * Make (or reuse) the lane's worktree. Returns { path, branch, created, copied, skipped, setup }, where setup
 * is the lane.setup exit code, or null when it did not run. `log` receives progress lines. `again` copies the files
 * and runs lane.setup in a worktree that is there already, for one whose making was cut short or whose setup failed.
 */
export function makeWorktree(root, config, arg, { pluginRoot, log = () => {}, again = false } = {}) {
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
    if (!again) return out;
  } else {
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
  }
  return Object.assign(out, furnish(main, dir, config, { pluginRoot, log }));
}

/** Give a lane's checkout lane.copy's files and run lane.setup in it: { copied, skipped, setup }. `branch` is slipwayEnv's. */
function furnish(main, dir, config, { pluginRoot, log, branch }) {
  const out = { copied: [], skipped: [], setup: null };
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
  if (config.lane.setup) out.setup = laneCommand('setup', dir, config, { pluginRoot, log, branch });
  return out;
}

/** Run the config's `lane.<key>` in the lane's checkout `dir`, through the platform's shell. Returns its exit code. `branch` is slipwayEnv's. */
function laneCommand(key, dir, config, { pluginRoot, log, branch }) {
  const name = `lane.${key}`;
  log(`${name}: ${config.lane[key]}`);
  const env = slipwayEnv({ root: dir, config, name, pluginRoot, branch });
  return spawnSync(config.lane[key], { cwd: dir, shell: true, stdio: 'inherit', env }).status ?? 1;
}

/**
 * The config that names lane.start and lane.teardown for the lane's checkout `dir`: the checkout's own, whose scripts
 * they call; with `obey`, the caller's `config`, as for `slipway auto`, which obeys the default branch's config and
 * never the lane's (record 0007).
 */
const laneConfig = (dir, config, obey) => (obey ? config : loadConfig(dir));

/**
 * `slipway worktree start [D<n>]` (record 0009): run lane.start in the lane's checkout: the one this is run from where
 * it has the lane's branch, else the lane's worktree, which is not made here. `obey` is laneConfig's. Returns the
 * command's exit code, or null where there is no lane.start.
 */
export function startLane(root, config, arg, { pluginRoot, log = () => {}, obey = false } = {}) {
  const lane = findLane(root, config, arg);
  const main = mainRoot(root);
  let dir = root;
  let { branch } = lane;
  if (lane.current !== branch) {
    dir = lane.worktree;
    if (!existsSync(dir) || !registered(main, dir)) throw usage(`D${lane.n} has no worktree at ${dir}, so nothing was started; slipway worktree D${lane.n} makes it`);
    branch = laneBranchOf(root, main, dir, config, `D${lane.n}`);
    const on = currentBranch(dir);
    if (on !== branch) throw usage(`${dir} is a worktree on ${on ?? 'no branch'}, not ${branch}; nothing was started`);
  }
  const own = laneConfig(dir, config, obey);
  if (!own.lane.start) {
    log('nothing to start: slipway.config.json names no lane.start');
    return null;
  }
  return laneCommand('start', dir, own, { pluginRoot, log, branch });
}

/**
 * A checkout of lane n's commit `sha` and nothing beside it, for a gate that nobody watches (record 0007): files an
 * ignore rule hides in the lane's worktree are not in it. It is `<the lane's worktree>-gate`, on no branch, with
 * lane.copy's files and lane.setup run as for the lane on `branch`. One that a run which was cut off left there is
 * deleted first, since nobody knows what it holds. Returns { path, setup, drop }, `drop` deleting it.
 */
export function commitCheckout(root, config, n, sha, { pluginRoot, branch, log = () => {} }) {
  const main = mainRoot(root);
  const dir = `${laneWorktree(config, main, n)}-gate`;
  // The folder first, by Node, which takes a link or a Windows junction in it for what it is; then git's entry for it.
  const drop = () => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    // Twice: git locks one while it is being made, and leaves the lock where it was cut off.
    const r = git(main, ['worktree', 'remove', '--force', '--force', dir]);
    if (r.status !== 0) throw new Error(`git worktree remove ${dir}: ${r.stderr.trim()}`);
  };
  if (existsSync(dir)) {
    if (!registered(main, dir)?.detached) throw usage(`${dir} is where the gate's own checkout goes, and is something else; move it aside`);
    drop();
  }
  // -f: git may still list the folder of one that is gone.
  const r = git(main, ['worktree', 'add', '-q', '-f', '--detach', dir, sha]);
  if (r.status !== 0) throw new Error(`git worktree add: ${r.stderr.trim()}`);
  return { path: dir, setup: furnish(main, dir, config, { pluginRoot, log, branch }).setup, drop };
}

/** The worktree that has `branch` checked out, or null; an entry whose folder is gone (prunable) is none. */
const worktreeOn = (main, branch) => worktrees(main).find((w) => w.branch === branch && existsSync(w.path))?.path ?? null;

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
  if (existsSync(dir) && registered(main, dir)) return findLane(dir, config, arg).branch;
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

/** Whether the lane's plan on the local default branch says it is shipped. */
function shippedOnDefault(main, config, n) {
  const text = showFile(main, config.defaultBranch, path.posix.join(config.docs.plans.replaceAll('\\', '/'), planName(n)));
  return text !== null && statusWord(parsePlan(text).header.Status) === 'shipped';
}

/**
 * Why the commit `at` of the lane's branch, called `name`, is not known to have merged, or null: it is on the default
 * branch, or the forge says that it is the head it merged, as after a squash, whose commit is on the default branch.
 * Under forge none a merge is never a squash, so the default branch alone says it.
 */
function unmerged(main, config, lane, name, at) {
  const target = config.defaultBranch;
  const on = (commit) => ok(main, ['merge-base', '--is-ancestor', commit, `refs/heads/${target}`]);
  if (on(at)) return null;
  const why = `${name} has commits that did not merge into ${target}`;
  if (config.forge === 'none') return why;
  try {
    const merged = mergedAs(main, config, lane.branch, at);
    return merged && on(merged.commit) ? null : why;
  } catch (err) {
    return `${name} has commits that are not on ${target}, and the forge does not say that it merged them: ${err.message}`;
  }
}

/**
 * Why the lane's worktree `dir` and its branch are not to be removed, or null: looked for before lane.teardown runs,
 * since what that deletes does not come back (record 0009), and again after it, since work may have come meanwhile.
 * `tearing` is the config whose lane.teardown would run, or null where none does. `head` is removeWorktree's.
 */
function refusal(main, dir, config, lane, { head, tearing }) {
  const here = git(main, ['rev-parse', '-q', '--verify', `refs/heads/${lane.branch}`]).stdout.trim();
  let there = '';
  if (ok(main, ['remote', 'get-url', 'origin'])) {
    const r = git(main, ['ls-remote', '--heads', 'origin', `refs/heads/${lane.branch}`]);
    if (r.status !== 0) return `what origin has of ${lane.branch} cannot be read: git ls-remote: ${(r.stderr || r.error?.message || '').trim()}`;
    there = r.stdout.split(/\s/)[0];
  }
  for (const [name, at] of [[lane.branch, here], [`origin/${lane.branch}`, there]]) {
    if (!at) continue;
    if (head && at !== head) return `${name} is on ${at.slice(0, 12)}, and ${head.slice(0, 12)} is what merged`;
    const why = head ? null : unmerged(main, config, lane, name, at);
    if (why) return why;
  }
  if (tearing) {
    // A lane just made has nothing that did not merge, and a mistyped number is a lane too.
    if (!head && !shippedOnDefault(main, config, lane.n)) return `D${lane.n} is not shipped, as its plan on ${config.defaultBranch} has it, and lane.teardown is for a shipped lane alone`;
    // SLIPWAY_LANE is read from the branch's name, and names what the teardown deletes.
    const named = laneFromBranch(tearing, lane.branch)?.n;
    if (named !== undefined && named !== lane.n) return `D${lane.n} is on ${lane.branch}, which lane.branch reads as D${named}, so lane.teardown would remove what is D${named}'s`;
  }
  const other = worktrees(main).find((w) => w.branch === lane.branch && norm(w.path) !== norm(dir));
  if (other) return `${lane.branch} is checked out in ${other.path}`;
  const entry = registered(main, dir);
  if (entry?.locked) return `${dir} is locked; git worktree unlock lets it go`;
  if (!entry || !existsSync(dir)) return null;
  // Commits made there on another branch, or on none, are not the lane's, and nothing above has looked at them.
  if (entry.branch !== lane.branch) return `${dir} is a worktree on ${entry.branch ?? 'no branch'}, not ${lane.branch}`;
  // The rest is what `git worktree remove` itself looks at.
  const status = git(dir, ['status', '--porcelain', '--ignore-submodules=none']);
  if (status.status !== 0) return `git status in ${dir}: ${status.stderr.trim()}`;
  const changed = status.stdout.split('\n').filter(Boolean).map((l) => l.slice(3));
  if (changed.length) return `${dir} has changes that are not committed: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}`;
  const staged = spawnSync('git', ['ls-files', '--stage'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout ?? '';
  if (/^160000 /m.test(staged) || existsSync(path.resolve(dir, git(dir, ['rev-parse', '--git-path', 'modules']).stdout.trim()))) {
    return `${dir} has submodules, and git removes no worktree that has them`;
  }
  return null;
}

/**
 * Bring the default branch up to date, then remove a shipped lane's worktree and branch (§4.5 step 9), running
 * lane.teardown once nothing refuses the removal and before the folder goes (record 0009); when it fails, nothing is
 * removed. Refuses a worktree with changes and a lane with commits that did not merge. A folder that cannot go yet is
 * left, with the command that deletes it printed.
 * `head` is the commit that merged, where the caller knows it: a branch that is not on it holds work that did not
 * merge, and nothing is removed; one that is goes also after a squash, which git itself reads as not merged.
 * `obey` is laneConfig's.
 */
export function removeWorktree(root, config, arg, { pluginRoot, log = () => {}, head, obey = false } = {}) {
  const { n } = parseLaneArg(arg);
  const main = mainRoot(root);
  const dir = laneWorktree(config, main, n);
  // A session that shipped from the lane's worktree removes it from there: git works from the main checkout,
  // and this process leaves the directory first. A shell still inside it (on Windows) can hold it open.
  if (path.resolve(root) === path.resolve(dir)) process.chdir(main);
  updateDefault(main, config, log);
  const lane = { n, branch: laneBranchOf(root, main, dir, config, arg) };
  const listed = Boolean(registered(main, dir));
  const standing = listed && existsSync(dir);
  const own = standing ? laneConfig(dir, config, obey) : null;
  const tearing = own?.lane.teardown ? own : null;
  const why = refusal(main, dir, config, lane, { head, tearing });
  if (why) throw new Error(`${why}; nothing was removed`);
  if (tearing) {
    const code = laneCommand('teardown', dir, tearing, { pluginRoot, log, branch: lane.branch });
    if (code !== 0) throw new Error(`lane.teardown ended with exit code ${code} in ${dir}; nothing was removed. When that is put right, run \`slipway worktree remove D${n}\` again`);
    const since = refusal(main, dir, config, lane, { head, tearing });
    if (since) throw new Error(`lane.teardown has run, and the worktree and the branch are kept: ${since}`);
  } else if (!standing && config.lane.teardown) {
    log(`lane.teardown did not run: there is no worktree at ${dir}, so what it removes is left, unless it ran before`);
  }
  // git drops its entry for a folder that is gone, too: while it has one, the branch cannot go.
  if (listed || existsSync(dir)) {
    if (listed) {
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
    // -D: refusal has seen that it merged, which git would read off this checkout's own branch.
    const r = git(main, ['branch', '-D', lane.branch]);
    if (r.status !== 0) throw new Error(`git branch -D ${lane.branch}: ${r.stderr.trim()}`);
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
