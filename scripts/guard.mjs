// The PreToolUse hook: refuses the tool calls the process's never rules forbid (record 0004, docs/design.md §3.2, §14).
// Outside a Slipway repository, or where its config cannot be read, it prints nothing and exits 0. An error of its own
// inside one exits non-zero, which hooks.json's onFailure turns into a blocked call.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestFiles, laneFromBranch, loadConfig } from './config.mjs';
import { repoRoot } from './git.mjs';
import { branchOf, listPlans, parsePlan } from './plan.mjs';

const tryGit = (cwd, args) => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

/** The branch a checkout is on, null when HEAD is detached; any other failure throws, so the call is blocked. */
function headBranch(cwd) {
  try {
    return execFileSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (err) {
    if (err.status === 1) return null;
    throw err;
  }
}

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

/** Where a heredoc's body, starting at `from`, ends: past its closing line, or `from` when nothing closes it. */
function skipHeredoc(s, from, { delimiter, tabs }) {
  for (let at = from; at < s.length; ) {
    const nl = s.indexOf('\n', at);
    const stop = nl < 0 ? s.length : nl;
    const line = s.slice(at, stop).replace(/\r$/, '');
    if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) return stop;
    at = stop + 1;
  }
  return from;
}

/**
 * A shell command as { commands, writes, expands }. `commands` is its simple commands, each a list of words, in order.
 * Quotes and escapes are read as the shell reads them (a backslash in Bash, a backtick in PowerShell); `;`, `|`, `&`,
 * `&&`, `||`, a line break and brackets separate commands; a redirection and its target, a comment and a heredoc's body
 * are left out. `writes` is the targets of its redirections to a file, `2>&1` and the null device not among them;
 * `expands` is true when it holds text the shell runs or fills in that is not read here: a command substitution or a
 * heredoc.
 */
export function readCommand(command, shell = 'Bash') {
  const ps = shell === 'PowerShell';
  const esc = ps ? '`' : '\\';
  const commands = [[]];
  const writes = [];
  let expands = false;
  let word = null;
  let redirect = null; // the operator whose target the next word is
  let heredocs = [];
  const end = () => {
    if (word !== null) {
      if (redirect === null) commands.at(-1).push(word);
      else if (redirect.includes('>') && word !== '/dev/null' && !(ps && word.toLowerCase() === '$null')) writes.push(word);
      redirect = null;
    }
    word = null;
  };
  const next = () => {
    end();
    redirect = null;
    if (commands.at(-1).length) commands.push([]);
  };
  const s = command;
  const substitutes = (i) => (s[i] === '$' && (s[i + 1] === '(' || /^\$\{[\s|]/.test(s.slice(i, i + 3)))) || (!ps && s[i] === '`');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === esc && i + 1 < s.length) {
      i++;
      // An escaped line break continues the line.
      if (s[i] === '\r' && s[i + 1] === '\n') i++;
      else if (s[i] !== '\n') word = (word ?? '') + s[i];
      continue;
    }
    if (substitutes(i)) expands = true;
    if (!ps && c === '$' && s[i + 1] === "'") {
      // `$'…'`, where a backslash escapes, a quote included.
      let j = i + 2;
      let text = '';
      for (; j < s.length && s[j] !== "'"; j++) {
        if (s[j] === '\\' && j + 1 < s.length) j++;
        text += s[j];
      }
      word = (word ?? '') + text;
      i = j;
      continue;
    }
    // PowerShell's here-string, `@'` to `'@` on lines of their own, and its block comment.
    const here = ps && word === null && c === '@' ? /^@(['"])[ \t]*\r?\n/.exec(s.slice(i)) : null;
    const close = here ? s.indexOf(`\n${here[1]}@`, i + here[0].length - 1) : -1;
    if (close >= 0) {
      word = s.slice(i + here[0].length, close);
      if (here[1] === '"' && word.includes('$(')) expands = true;
      i = close + 2;
      continue;
    }
    if (ps && c === '<' && s[i + 1] === '#') {
      const stop = s.indexOf('#>', i + 2);
      i = stop < 0 ? s.length : stop + 1;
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
        if (s[j] === esc && j + 1 < s.length && (ps || '$`"\\\n'.includes(s[j + 1]))) j++;
        else if (substitutes(j)) expands = true;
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
      if (c === '\n') {
        for (const h of heredocs) {
          const stop = skipHeredoc(s, i + 1, h);
          if (stop > i + 1) i = stop;
        }
        heredocs = [];
      }
      continue;
    }
    if (c === '>' || c === '<') {
      // `2>`, `*>`: the stream's number is part of the operator.
      if (word !== null && /^[0-9*]$/.test(word)) word = null;
      else end();
      const heredoc = ps || c === '>' ? null : /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\[^\n]|[^\s'"\\<>|&;()])+)/.exec(s.slice(i));
      if (heredoc) {
        expands = true;
        heredocs.push({ delimiter: heredoc[2].replace(/['"\\]/g, ''), tabs: heredoc[1] === '-' });
        i += heredoc[0].length - 1;
        continue;
      }
      let op = c;
      while (s[i + 1] === '>' || s[i + 1] === '<') op += s[++i];
      if (s[i + 1] === '&' && /[0-9-]/.test(s[i + 2] ?? '')) {
        i++;
        while (/[0-9-]/.test(s[i + 1] ?? '')) i++;
      } else {
        // `>&file` sends both streams to a file, and `>|file` writes over one.
        if (op === '>' && (s[i + 1] === '&' || s[i + 1] === '|')) i++;
        redirect = op;
      }
      continue;
    }
    word = (word ?? '') + c;
  }
  next();
  return { commands: commands.filter((w) => w.length), writes, expands };
}

/** A shell command's simple commands alone, as readCommand reads them. */
export const splitCommand = (command, shell) => readCommand(command, shell).commands;

// What may stand before a command's own name: another command that runs it, or a shell's keyword.
const SKIP = new Set(['command', 'exec', 'env', 'time', 'nohup', 'sudo', 'timeout', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', '!']);
const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const isGit = (w) => /^git(\.exe)?$/i.test(path.basename(w.replaceAll('\\', '/')));

/** The checkout a `--git-dir` stands for: the folder that holds a `.git`, or a linked worktree's own. */
function checkoutOf(gitDir) {
  if (path.basename(gitDir) === '.git') return path.dirname(gitDir);
  const link = path.join(gitDir, 'gitdir');
  return existsSync(link) ? path.dirname(path.resolve(gitDir, readFileSync(link, 'utf8').trim())) : null;
}

/** The git calls in a command, as { dir, sub, args }, each with the folder it runs in (a `cd` before it, `-C`, `--git-dir`). */
export function gitCalls(command, shell, cwd) {
  const calls = [];
  let dir = cwd;
  for (const words of splitCommand(command, shell)) {
    let i = 0;
    let gitDir = null;
    for (let wrapped = null; i < words.length; i++) {
      const w = words[i];
      const assigned = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w);
      if (assigned) gitDir = assigned[1] === 'GIT_DIR' ? assigned[2] : gitDir;
      else if (SKIP.has(w)) wrapped = w;
      // The wrapper's own options, and timeout's duration.
      else if (!(wrapped && w.startsWith('-')) && !(wrapped === 'timeout' && /^[\d.]+[smhd]?$/.test(w))) break;
    }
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
      else if (w === '--git-dir') gitDir = words[++j] ?? null;
      else if (w.startsWith('--git-dir=')) gitDir = w.slice('--git-dir='.length);
      else if (['-c', '--work-tree', '--namespace', '--config-env'].includes(w)) j++;
    }
    if (gitDir) at = checkoutOf(path.resolve(at, nativePath(gitDir))) ?? at;
    if (j < words.length) calls.push({ dir: at, sub: words[j], args: words.slice(j + 1) });
  }
  return calls;
}

const PUSH_VALUED = new Set(['--push-option', '--repo', '--receive-pack', '--exec', '--recurse-submodules']);
const isHead = (r) => r === 'HEAD' || r === '@';

/**
 * What a push does: { force, all, tags, del, dryRun, refspecs: [{ src, dst, plus }] }; dst null for the current branch.
 * `--mirror` force-updates every ref, so it forces as well as pushing all.
 */
export function readPush(args) {
  const push = { force: false, all: false, tags: false, del: false, dryRun: false, refspecs: [] };
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (PUSH_VALUED.has(a)) i++;
    else if (/^--force(-with-lease)?(=|$)/.test(a)) push.force = true;
    else if (a === '--mirror') push.force = push.all = true;
    else if (a === '--all' || a === '--branches') push.all = true;
    else if (a === '--tags') push.tags = true;
    else if (a === '--delete') push.del = true;
    else if (a === '--dry-run') push.dryRun = true;
    else if (/^-[^-]/.test(a)) {
      // A cluster of flags; -o takes the rest of the word as its value, or the next one.
      const [, flags, option] = /^-([^o]*)(o.*)?$/s.exec(a);
      if (flags.includes('f')) push.force = true;
      if (flags.includes('d')) push.del = true;
      if (flags.includes('n')) push.dryRun = true;
      if (option === 'o') i++;
    } else if (!a.startsWith('-')) positional.push(a);
  }
  const specs = positional.slice(1);
  for (let i = 0; i < specs.length; i++) {
    if (specs[i] === 'tag' && i + 1 < specs.length) {
      const tag = `refs/tags/${specs[++i]}`;
      push.refspecs.push({ src: tag, dst: tag, plus: false });
      continue;
    }
    const plus = specs[i].startsWith('+');
    const spec = plus ? specs[i].slice(1) : specs[i];
    const colon = spec.lastIndexOf(':');
    const src = colon < 0 ? spec : spec.slice(0, colon);
    const dst = colon < 0 ? (isHead(spec) ? null : spec) : spec.slice(colon + 1);
    push.refspecs.push({ src, dst, plus });
  }
  return push;
}

const fullRef = (r) => (r.startsWith('refs/') ? r : `refs/heads/${r}`);
const shortBranch = (r) => r.replace(/^(refs\/)?heads\//, '');
const localBranches = (dir) => (tryGit(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']) ?? '').split('\n').filter(Boolean);

/** The branches a wildcard refspec reaches on the remote, as { src, dst }: its source pattern read over the refs here, mapped to its destination. */
function expandWildcard(dir, { src, dst }) {
  const from = fullRef(src);
  const to = fullRef(dst);
  if (!from.includes('*')) return [];
  const re = new RegExp(`^${from.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`);
  const out = [];
  for (const ref of (tryGit(dir, ['for-each-ref', '--format=%(refname)']) ?? '').split('\n')) {
    const m = re.exec(ref);
    if (!m) continue;
    const mapped = to.replace('*', () => m[1]);
    if (mapped.startsWith('refs/heads/')) out.push({ src: shortBranch(ref), dst: shortBranch(mapped) });
  }
  return out;
}

/** The branches a push with no refspec reaches: what push.default and the branch's upstream say, else its own name. */
function bareTargets(dir, branch) {
  if (typeof branch !== 'string') return [];
  if (tryGit(dir, ['config', 'push.default']) === 'matching') return localBranches(dir);
  const ref = tryGit(dir, ['rev-parse', '-q', '--verify', '--symbolic-full-name', `${branch}@{push}`]);
  return [ref ? ref.replace(/^refs\/remotes\/[^/]+\//, '') : branch];
}

/** Each branch a push reaches on the remote, as { src, dst, force }, the checked-out one being `branch`. */
function pushTargets(dir, push, branch) {
  const targets = [];
  const same = (names, force) => targets.push(...names.map((b) => ({ src: b, dst: b, force })));
  if (push.all) same(localBranches(dir), push.force);
  for (const r of push.refspecs) {
    const force = push.force || r.plus;
    if (r.dst === null) same([branch], force);
    // `:` alone pushes every branch both sides have.
    else if (r.src === '' && r.dst === '') same(localBranches(dir), force);
    else if (r.dst.includes('*')) targets.push(...expandWildcard(dir, r).map((t) => ({ ...t, force })));
    else targets.push({ src: isHead(r.src) ? branch : shortBranch(r.src), dst: shortBranch(r.dst), force });
  }
  if (!push.all && !push.tags && !push.refspecs.length) targets.push(...bareTargets(dir, branch).map((dst) => ({ src: branch, dst, force: push.force })));
  return targets;
}

const COMMITTING = new Set(['cherry-pick', 'revert', 'am', 'merge', 'pull']);
/** The options of each that take the next word as their value, so that a message is not read as an option. */
const PICK_VALUED = ['-m', '--mainline', '-X', '--strategy-option', '--strategy', '--cleanup'];
const MERGE_VALUED = ['-m', '--message', '-F', '--file', '-s', '--strategy', '-X', '--strategy-option', '--into-name', '--cleanup'];
const COMMIT_VALUED = { 'cherry-pick': PICK_VALUED, revert: PICK_VALUED, merge: MERGE_VALUED, pull: MERGE_VALUED, am: [] };

/** A cherry-pick, revert, am, merge or pull as { commits, noFf, heads }: whether it can create a commit, and what it names. */
export function readCommitting(sub, args) {
  const pick = sub === 'cherry-pick' || sub === 'revert';
  let ff = null;
  let commits = true;
  const heads = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      heads.push(...args.slice(i + 1));
      break;
    }
    if (COMMIT_VALUED[sub].includes(a)) i++;
    else if (a === '--abort' || a === '--quit' || (sub === 'am' && /^--show-current-patch(=|$)/.test(a))) return { commits: false, noFf: false, heads: [] };
    else if (a === '--ff-only' || a === '--ff' || a === '--no-ff') ff = a;
    else if (a === '--no-commit' || a === '--squash') commits = sub === 'pull' || sub === 'am';
    else if (pick && /^-[erxs]*n/.test(a)) commits = false;
    else if (a === '--commit') commits = true;
    else if (!a.startsWith('-')) heads.push(a);
  }
  if ((sub === 'merge' || sub === 'pull') && ff === '--ff-only') commits = false;
  return { commits, noFf: ff === '--no-ff', heads };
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

/** Set once a Slipway repository is found: from then on the guard's own error blocks the call. */
let found = false;

/** The Slipway repository a folder is in, as { root, config }, or null outside one or where its config cannot be read. */
const slipwayAt = (dir) => {
  try {
    const root = existsSync(dir) ? repoRoot(dir) : null;
    if (!root) return null;
    const here = { root, config: loadConfig(root) };
    found = true;
    return here;
  } catch {
    return null;
  }
};

const GUARD = "Guard in Slipway's record 0004";

/** Why a git push, commit or other committing call is refused, or null; `branch` is the branch its checkout is on when it runs. */
function refuseGit(call, here, branch) {
  const { root, config } = here;
  const main = config.defaultBranch;
  if (call.sub === 'push') return refusePush(call, here, branch);
  if (branch !== main) return null;
  if (call.sub !== 'commit') {
    const { commits, noFf, heads } = readCommitting(call.sub, call.args);
    if (!commits) return null;
    // With no forge the ship's merge is a local one, of the lane's branch.
    if (config.forge === 'none' && call.sub === 'merge' && noFf && heads.length === 1 && isLaneBranch(root, config, shortBranch(heads[0]))) return null;
  }
  const way = call.sub === 'merge' || call.sub === 'pull' ? `To bring ${main} up to date, git ${call.sub} --ff-only goes through; for anything else, work` : "Commit on the lane's branch instead: switch to it, or work";
  return `Slipway refuses this ${call.sub}: the checkout at ${call.dir} is on the default branch ${main}, and nothing is committed there but a ship's merge (${GUARD}). ${way} in the lane's worktree from slipway worktree D<n>.`;
}

function refusePush(call, { root, config }, branch) {
  const push = readPush(call.args);
  if (push.dryRun) return null;
  const main = config.defaultBranch;
  const targets = pushTargets(call.dir, push, branch);
  const lane = targets.find((t) => t.force && isLaneBranch(root, config, t.dst));
  if (lane) {
    return `Slipway refuses this push: it forces the lane branch ${lane.dst}, and a lane branch is never force-pushed (${GUARD}). Push without forcing: bring the branch up to date by merging, add a commit for what changed, and push again.`;
  }
  // With no forge the ship pushes the default branch after its local merge: that branch itself, not forced, not deleted.
  const ships = (t) => config.forge === 'none' && t.src === main && !t.force && !push.del;
  if (!targets.some((t) => t.dst === main && !ships(t))) return null;
  return `Slipway refuses this push: it reaches the default branch ${main}, and nothing gets there but a ship's merge (${GUARD}). Push the lane's branch by its name instead, git push origin <lane branch>; /slipway:ship merges it.`;
}

const GIT_READS = ['show', 'diff', 'log', 'status'];
const REVIEWER = { git: GIT_READS, run: false, says: 'git show, git diff, git log and git status', search: 'read files with Read and search with Grep' };
/** The agents that change nothing, by the type Claude Code gives a plugin's agent, and the commands each may run. */
const READ_ONLY = {
  'slipway:code-reviewer': REVIEWER,
  'slipway:adr-reviewer': REVIEWER,
  'slipway:security-reviewer': REVIEWER,
  'slipway:gate-runner': { git: ['status'], run: true, says: 'slipway run <name> and git status', search: 'read files with Read' },
};

/** True when a simple command is one of an agent's own, spelled plainly, with no option that writes a file or runs a program. */
function isListed(words, allowed) {
  let [name, ...rest] = words;
  if (allowed.run) {
    if (/^(\$env:)?SLIPWAY_LOCK_TIMEOUT=\d+$/.test(name)) {
      if (!rest.length) return true;
      [name, ...rest] = rest;
    }
    if (/^slipway(\.cmd)?$/.test(name)) return rest[0] === 'run' && /^[a-z][a-z0-9-]*$/.test(rest[1] ?? '');
  }
  if (!/^git(\.exe)?$/.test(name)) return false;
  let i = 0;
  for (; i < rest.length && rest[i].startsWith('-'); i++) {
    if (rest[i] === '-C') i++;
    else if (!['--no-pager', '-P', '--no-optional-locks', '--literal-pathspecs'].includes(rest[i])) return false;
  }
  if (!allowed.git.includes(rest[i])) return false;
  // git takes a long option shortened, and Bash may build one from braces or a variable.
  return !rest.slice(i + 1).some((a) => /^--o(u(t(p(ut?)?)?)?)?(=|$)/.test(a) || /^--[^=]*[{$]/.test(a));
}

/** Why a read-only agent's command is refused, or null. */
function refuseAgent(agent, command, shell) {
  const allowed = READ_ONLY[agent];
  const { commands, writes, expands } = readCommand(command, shell);
  let what = null;
  if (writes.length) what = `it writes to ${writes[0]}, and ${agent} writes no file`;
  else if (expands) what = `it holds a command substitution or a heredoc, and ${agent} runs only its listed commands`;
  else if (!commands.every((words) => isListed(words, allowed))) what = `${agent} runs only its listed commands`;
  if (!what) return null;
  return `Slipway refuses this command: ${what} (${GUARD}). Allowed: ${allowed.says}, each spelled plainly, with no redirection to a file, pipe to another program or option that writes one${allowed.run ? '' : '; git -C <dir> names another checkout'}. Otherwise ${allowed.search}.`;
}

/** Why a command is refused, or null: its git calls in order, a switch or checkout moving its checkout's branch for the calls after it. */
function refuseCommand(command, shell, cwd) {
  const moved = new Map();
  for (const call of gitCalls(command, shell, cwd)) {
    const isSwitch = call.sub === 'switch' || call.sub === 'checkout';
    if (!isSwitch && call.sub !== 'push' && call.sub !== 'commit' && !COMMITTING.has(call.sub)) continue;
    const here = slipwayAt(call.dir);
    if (!here) continue;
    // A checkout is its working tree's root: a `cd` into a subfolder and `-C` from outside reach the same one.
    const key = here.root;
    if (isSwitch) {
      const to = switchTarget(call);
      if (to !== NONE) moved.set(key, to);
      continue;
    }
    const reason = refuseGit(call, here, moved.has(key) ? moved.get(key) : headBranch(call.dir));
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
  return `Slipway refuses this edit: ${hit} is generated by slipway digest, and a digest is never edited by hand (${GUARD}). Change the record's ## Rules instead, then run slipway digest.`;
}

/** The hook's answer for one tool call: the reason it is refused, or null to let it through. */
export function guard(input) {
  const cwd = typeof input?.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const tool = input?.tool_name;
  const ti = input?.tool_input ?? {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    if (typeof ti.command !== 'string') return null;
    if (Object.hasOwn(READ_ONLY, input.agent_type ?? '') && slipwayAt(cwd)) return refuseAgent(input.agent_type, ti.command, tool);
    return refuseCommand(ti.command, tool, cwd);
  }
  if (tool === 'Edit' || tool === 'Write') return refuseEdit(ti.file_path, cwd);
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let input = null;
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    const reason = guard(input);
    if (reason) {
      const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
      process.stdout.write(`${JSON.stringify(out)}\n`);
    }
  } catch (err) {
    // Blocked only where the rules hold: a call outside a Slipway repository goes on.
    if (found || slipwayAt(typeof input?.cwd === 'string' && input.cwd ? input.cwd : process.cwd())) {
      process.stderr.write(`Slipway's guard failed, so this call is blocked: ${err?.stack ?? err}\n`);
      process.exitCode = 1;
    }
  }
}
