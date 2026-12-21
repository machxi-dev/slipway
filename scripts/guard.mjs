// The PreToolUse hook: refuses the tool calls the process's never rules forbid (record 0003, docs/design.md §3.2, §14).
// It never fails a session: outside a Slipway repository, or on any error of its own, it prints nothing.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestFiles, laneFromBranch, loadConfig } from './config.mjs';
import { currentBranch, repoRoot } from './git.mjs';
import { branchOf, listPlans, parsePlan } from './plan.mjs';

const tryGit = (cwd, args) => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

/** A path as the platform reads it: Git Bash's `/c/Users` is `C:/Users` on Windows, and `~` is the home folder. */
function nativePath(p, platform = process.platform) {
  let out = p;
  if (out === '~' || /^~[\\/]/.test(out)) out = path.join(homedir(), out.slice(1));
  if (platform === 'win32') {
    const m = /^\/([a-z])(\/.*)?$/i.exec(out);
    if (m) out = `${m[1]}:${m[2] ?? '/'}`;
  }
  return out;
}

/**
 * A shell command as its simple commands, each a list of words, in order. Quotes and escapes are read as the shell
 * reads them (a backslash in Bash, a backtick in PowerShell); `;`, `|`, `&`, `&&`, `||`, a line break and brackets
 * separate commands; a redirection and its target, and a comment, are dropped.
 */
export function splitCommand(command, shell = 'Bash') {
  const esc = shell === 'PowerShell' ? '`' : '\\';
  const commands = [[]];
  let word = null;
  let redirect = false;
  const end = () => {
    if (word !== null) {
      if (redirect) redirect = false;
      else commands.at(-1).push(word);
    }
    word = null;
  };
  const next = () => {
    end();
    if (commands.at(-1).length) commands.push([]);
  };
  const s = command;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === esc && i + 1 < s.length) {
      i++;
      // An escaped line break continues the line.
      if (s[i] === '\r' && s[i + 1] === '\n') i++;
      else if (s[i] !== '\n') word = (word ?? '') + s[i];
      continue;
    }
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      const stop = close < 0 ? s.length : close;
      word = (word ?? '') + s.slice(i + 1, stop);
      i = stop;
      continue;
    }
    if (c === '"') {
      let text = '';
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        // Bash escapes only these inside double quotes, so `"C:\Users"` keeps its backslash.
        if (s[j] === esc && j + 1 < s.length && (shell === 'PowerShell' || '$`"\\\n'.includes(s[j + 1]))) j++;
        text += s[j];
      }
      word = (word ?? '') + text;
      i = j;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      end();
      continue;
    }
    if (c === '#' && word === null) {
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '\n' || c === ';' || c === '|' || c === '&' || c === '(' || c === ')' || ((c === '{' || c === '}') && word === null)) {
      next();
      continue;
    }
    if (c === '>' || c === '<') {
      // `2>`, `*>`: the stream's number is part of the operator.
      if (word !== null && /^[0-9*]$/.test(word)) word = null;
      else end();
      while (s[i + 1] === '>' || s[i + 1] === '<') i++;
      if (s[i + 1] === '&') {
        i++;
        while (/[0-9-]/.test(s[i + 1] ?? '')) i++;
      } else redirect = true;
      continue;
    }
    word = (word ?? '') + c;
  }
  next();
  return commands.filter((w) => w.length);
}

const SKIP = new Set(['command', 'exec', 'env', 'time', 'nohup', 'sudo']);
const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const isGit = (w) => /^git(\.exe)?$/i.test(path.basename(w.replaceAll('\\', '/')));

/** The git calls in a command, as { dir, sub, args }, each with the folder it runs in (a `cd` before it, `-C`). */
export function gitCalls(command, shell, cwd) {
  const calls = [];
  let dir = cwd;
  for (const words of splitCommand(command, shell)) {
    let i = 0;
    while (i < words.length && (SKIP.has(words[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) i++;
    const name = (words[i] ?? '').toLowerCase();
    if (CD.has(name)) {
      const to = words.slice(i + 1).find((w) => !w.startsWith('-'));
      if (to !== undefined) dir = path.resolve(dir, nativePath(to));
      continue;
    }
    if (!isGit(words[i] ?? '')) continue;
    let at = dir;
    let j = i + 1;
    for (; j < words.length && words[j].startsWith('-'); j++) {
      const w = words[j];
      if (w === '-C') at = path.resolve(at, nativePath(words[++j] ?? '.'));
      else if (['-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(w)) j++;
    }
    if (j < words.length) calls.push({ dir: at, sub: words[j], args: words.slice(j + 1) });
  }
  return calls;
}

const PUSH_VALUED = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

/**
 * A push's forcing and its targets: { force, all, refspecs: [{ src, dst, plus }] }; dst null for the current branch.
 * `--mirror` force-updates every ref, so it forces as well as pushing all.
 */
export function readPush(args) {
  let force = false;
  let all = false;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (PUSH_VALUED.has(a)) i++;
    else if (/^--force(-with-lease)?(=|$)/.test(a)) force = true;
    else if (a === '--mirror') force = all = true;
    else if (a === '--all' || a === '--branches') all = true;
    else if (/^-[^-]/.test(a)) {
      if (/^-[a-z]*f/i.test(a)) force = true;
    } else if (!a.startsWith('-')) positional.push(a);
  }
  const refspecs = positional.slice(1).map((r) => {
    const plus = r.startsWith('+');
    const spec = plus ? r.slice(1) : r;
    const colon = spec.lastIndexOf(':');
    const src = colon < 0 ? spec : spec.slice(0, colon);
    let dst = colon < 0 ? spec : spec.slice(colon + 1);
    if (colon < 0 && dst === 'HEAD') dst = null;
    return { src, dst, plus };
  });
  return { force, all, refspecs };
}

const fullRef = (r) => (r.startsWith('refs/') ? r : `refs/heads/${r}`);
const shortBranch = (r) => r.replace(/^refs\/heads\//, '');
const localBranches = (dir) => (tryGit(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']) ?? '').split('\n').filter(Boolean);

/** The branches a wildcard refspec reaches on the remote: its source pattern read over the refs here, mapped to its destination. */
function expandWildcard(dir, { src, dst }) {
  const from = fullRef(src);
  const to = fullRef(dst);
  if (!from.includes('*')) return [];
  const re = new RegExp(`^${from.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`);
  const out = [];
  for (const ref of (tryGit(dir, ['for-each-ref', '--format=%(refname)']) ?? '').split('\n')) {
    const m = re.exec(ref);
    if (!m) continue;
    const mapped = to.replace('*', m[1]);
    if (mapped.startsWith('refs/heads/')) out.push(shortBranch(mapped));
  }
  return out;
}

/** The branches a forcing push forces on the remote, the checked-out one being `branch`. */
function forcedTargets(dir, push, branch) {
  const targets = [];
  if (push.all && push.force) targets.push(...localBranches(dir));
  const forced = push.refspecs.filter((r) => push.force || r.plus);
  for (const r of forced) {
    if (r.dst === null) targets.push(branch);
    else if (r.dst.includes('*')) targets.push(...expandWildcard(dir, r));
    else targets.push(shortBranch(r.dst));
  }
  if (push.force && !push.all && !push.refspecs.length) targets.push(branch);
  return targets;
}

/** A branch a command switches to that the guard cannot name, as `git switch -`. */
const UNKNOWN = Symbol('unknown branch');
/** No switch: the checkout stays on its branch. */
const NONE = Symbol('no switch');

const SWITCH_CREATE = new Set(['-c', '-C', '--create', '--force-create', '--orphan', '-b', '-B']);

/**
 * The branch a `git switch` or `git checkout` leaves the checkout on: a name, null when it detaches HEAD, UNKNOWN
 * when it cannot be read, NONE when it checks out paths rather than a branch.
 */
function switchTarget(call) {
  const { sub, args, dir } = call;
  const positional = [];
  let detach = false;
  let track = false;
  let paths = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const create = /^(--create|--force-create|--orphan)=(.+)$/.exec(a);
    if (create) return create[2];
    if (SWITCH_CREATE.has(a) && (sub === 'switch' || ['-b', '-B', '--orphan'].includes(a))) return args[i + 1] ?? UNKNOWN;
    if (a === '--') {
      paths = i + 1 < args.length;
      break;
    }
    if (a === '-d' || a === '--detach') detach = true;
    else if (a === '-t' || /^--track(=|$)/.test(a)) track = true;
    else if (a === '-p' || a === '--patch' || a.startsWith('--pathspec-from-file')) return NONE;
    else if (a === '-' || !a.startsWith('-')) positional.push(a);
  }
  if (detach) return null;
  if (sub === 'checkout' && (paths || positional.length !== 1)) return NONE;
  const p = positional[0];
  if (p === undefined) return NONE;
  if (p === '-') return UNKNOWN;
  // `--track origin/foo` with no new name creates and switches to foo.
  if (track) return p.replace(/^(refs\/remotes\/)?[^/]+\//, '');
  if (sub === 'switch') return p;
  // checkout: a local branch, else a commit it detaches at, else a branch origin has that it creates, else a path.
  if (tryGit(dir, ['rev-parse', '-q', '--verify', `refs/heads/${p}`]) !== null) return p;
  if (tryGit(dir, ['rev-parse', '-q', '--verify', `${p}^{commit}`]) !== null) return null;
  if (tryGit(dir, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${p}`]) !== null) return p;
  return NONE;
}

/** True when a branch is a lane's: lane.branch matches it, or a plan names it in `- Branch:`, here or on its own ref. */
function isLaneBranch(root, config, branch) {
  if (typeof branch !== 'string' || !branch) return false;
  if (laneFromBranch(config, branch)) return true;
  const plansDir = path.join(root, config.docs.plans);
  if (listPlans(plansDir).some((p) => branchOf(p.plan) === branch)) return true;
  // A plan that lives only on the branch itself, as a lane's seen from the main checkout.
  const dir = config.docs.plans.replaceAll('\\', '/');
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    if (tryGit(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]) === null) continue;
    const lines = tryGit(root, ['grep', '-h', '-e', '^- Branch:', ref, '--', `${dir}/D*.md`]) ?? '';
    if (lines.split('\n').some((l) => branchOf(parsePlan(`# D0.\n${l.trim()}`)) === branch)) return true;
  }
  return false;
}

const slipwayAt = (dir) => {
  const root = existsSync(dir) ? repoRoot(dir) : null;
  if (!root) return null;
  try {
    return { root, config: loadConfig(root) };
  } catch {
    return null;
  }
};

/** Why a git push or commit is refused, or null; `branch` is the branch its checkout is on when it runs. */
function refuseGit(call, here, branch) {
  const { root, config } = here;
  if (call.sub === 'commit') {
    if (branch !== config.defaultBranch) return null;
    return `Slipway refuses this commit: the checkout at ${call.dir} is on the default branch ${config.defaultBranch}, and nothing is committed there but a ship's merge (Branch-first in record 0002; Guard in record 0003). Commit on the lane's branch instead: switch to it, or work in its worktree from slipway worktree D<n>.`;
  }
  const push = readPush(call.args);
  if (!push.force && !push.refspecs.some((r) => r.plus)) return null;
  const lane = forcedTargets(call.dir, push, branch).find((t) => isLaneBranch(root, config, t));
  if (!lane) return null;
  return `Slipway refuses this push: it forces the lane branch ${lane}, and a lane branch is never force-pushed (Guard in record 0003). Push without forcing: bring the branch up to date by merging, add a commit for what changed, and push again.`;
}

/** Why a command is refused, or null: its git calls in order, a switch or checkout moving its checkout's branch for the calls after it. */
function refuseCommand(command, shell, cwd) {
  const moved = new Map();
  for (const call of gitCalls(command, shell, cwd)) {
    const isSwitch = call.sub === 'switch' || call.sub === 'checkout';
    if (!isSwitch && call.sub !== 'push' && call.sub !== 'commit') continue;
    const here = slipwayAt(call.dir);
    if (!here) continue;
    // A checkout is its working tree's root: a `cd` into a subfolder and `-C` from outside reach the same one.
    const key = here.root;
    if (isSwitch) {
      const to = switchTarget(call);
      if (to !== NONE) moved.set(key, to);
      continue;
    }
    const reason = refuseGit(call, here, moved.has(key) ? moved.get(key) : currentBranch(call.dir));
    if (reason) return reason;
  }
  return null;
}

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Why an Edit or Write is refused, or null. */
function refuseEdit(file, cwd) {
  if (typeof file !== 'string' || !file) return null;
  const given = path.resolve(cwd, nativePath(file));
  // The file's own repository; the folder may not exist yet, so the nearest one that does.
  let dir = path.dirname(given);
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  if (!statSync(dir).isDirectory()) return null;
  const here = slipwayAt(dir);
  if (!here) return null;
  // git names the root with its links resolved (macOS's /var is /private/var), so the path is read the same way.
  const abs = path.join(realpathSync.native(dir), path.relative(dir, given));
  const root = realpathSync.native(here.root);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  const hit = digestFiles(here.config).find((f) => same(f, rel));
  if (!hit) return null;
  return `Slipway refuses this edit: ${hit} is generated by slipway digest, and a digest is never edited by hand (Digests in record 0002; Guard in record 0003). Change the record's ## Rules instead, then run slipway digest.`;
}

/** The hook's answer for one tool call: the reason it is refused, or null to let it through. */
export function guard(input) {
  const cwd = typeof input?.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const tool = input?.tool_name;
  const ti = input?.tool_input ?? {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    return typeof ti.command === 'string' ? refuseCommand(ti.command, tool, cwd) : null;
  }
  if (tool === 'Edit' || tool === 'Write') return refuseEdit(ti.file_path, cwd);
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    const reason = guard(input);
    if (reason) {
      const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
      process.stdout.write(`${JSON.stringify(out)}\n`);
    }
  } catch {}
  process.exit(0);
}
