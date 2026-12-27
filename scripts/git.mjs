// The few git facts the scripts need, read through git itself.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const gitOut = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The working tree's root, or null outside a git repository. */
export function repoRoot(cwd) {
  try {
    return path.resolve(gitOut(cwd, ['rev-parse', '--show-toplevel']));
  } catch {
    return null;
  }
}

const commonDirs = new Map();
/** The git directory shared by every worktree of the repository (where the lock lives). It never moves, so git is asked once. */
export function commonDir(cwd) {
  if (!commonDirs.has(cwd)) commonDirs.set(cwd, path.resolve(cwd, gitOut(cwd, ['rev-parse', '--git-common-dir'])));
  return commonDirs.get(cwd);
}

/** The current branch's short name, or null on a detached HEAD. */
export function currentBranch(cwd) {
  try {
    return gitOut(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
  } catch {
    return null;
  }
}

const tryGit = (cwd, args) => {
  try {
    return gitOut(cwd, args);
  } catch {
    return null;
  }
};

/** How long a fetch for reading may take before the refs already here are read instead. */
export const FETCH_TIMEOUT_MS = 15_000;

/**
 * The environment to read origin in, with never a prompt: not on the terminal, not from ssh (unless the repository sets
 * its own ssh command), not from a credential manager's window. A read that would ask fails; a timeout ends one that hangs.
 */
export function quietEnv(cwd) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  if (!env.GIT_SSH_COMMAND && tryGit(cwd, ['config', 'core.sshCommand']) === null) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  return env;
}

const readFailure = (command, err) => new Error(`git ${command} origin: ${(err.stderr || (err.code === 'ETIMEDOUT' ? 'it took too long' : err.message)).trim()}`);

/** The default branch as origin itself names it now, by its short name, or null when it names none. Throws when origin cannot be read. */
export function remoteHead(cwd) {
  let out;
  try {
    out = execFileSync('git', ['-c', 'credential.interactive=never', 'ls-remote', '--symref', 'origin', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: quietEnv(cwd),
      timeout: FETCH_TIMEOUT_MS,
    });
  } catch (err) {
    throw readFailure('ls-remote', err);
  }
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(out)?.[1] ?? null;
}

/** Fetch every branch origin has, and drop the refs of those it no longer has. Throws when origin cannot be read. */
export function fetchOrigin(cwd, timeout = 2 * 60_000) {
  try {
    execFileSync('git', ['-c', 'credential.interactive=never', 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'pipe'],
      env: quietEnv(cwd),
      timeout,
    });
  } catch (err) {
    throw readFailure('fetch', err);
  }
}

/**
 * The branches origin has, fetched first, as short names. None when there is no origin; when the fetch fails or
 * times out, as offline or where it would ask for a credential, the remote-tracking refs already here.
 */
export function remoteBranches(cwd) {
  if (tryGit(cwd, ['remote', 'get-url', 'origin']) === null) return [];
  try {
    fetchOrigin(cwd, FETCH_TIMEOUT_MS);
  } catch {
    // Read what is here.
  }
  return originBranches(cwd);
}

/** The branches origin had when it was last fetched, as short names. */
export function originBranches(cwd) {
  const prefix = 'refs/remotes/origin/';
  return (tryGit(cwd, ['for-each-ref', '--format=%(refname)', prefix]) ?? '')
    .split('\n')
    .filter((r) => r.startsWith(prefix))
    .map((r) => r.slice(prefix.length));
}

/** A file's text at a ref, by its path from cwd, or null when the ref has no such file. */
export const showFile = (cwd, ref, file) => tryGit(cwd, ['show', `${ref}:./${file}`]);

/** The names of the files in a directory that `ref` changes since its merge base with `base`, or null when either is unknown. */
export function changedFiles(cwd, base, ref, dir) {
  const out = tryGit(cwd, ['diff', '--name-only', '--relative', `${base}...${ref}`, '--', `${dir}/`]);
  return out === null ? null : out.split('\n').filter(Boolean).map((p) => path.posix.basename(p));
}

/** The default branch's ref to compare a lane with: origin's where there is one, else the local one, else null. */
export const defaultRef = (cwd, branch) =>
  [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`].find((ref) => tryGit(cwd, ['rev-parse', '--verify', '-q', ref]) !== null) ?? null;

/** The paths a git command prints with `-z`, or null when it fails. */
const paths = (cwd, args) => {
  try {
    const out = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
};

/**
 * Every path `ref` changes since its merge base with `base`, from the root: a moved file by its old name and its new
 * one. With `tree`, for the ref checked out, also what is not committed yet, ignored files aside. Null when git
 * cannot say, as with no merge base.
 */
export function changedPaths(cwd, base, ref, { tree = false } = {}) {
  const mergeBase = tryGit(cwd, ['merge-base', base, ref]);
  if (!mergeBase) return null;
  const diff = ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=dirty'];
  const found = [paths(cwd, [...diff, mergeBase, ref])];
  if (tree) found.push(paths(cwd, [...diff, ref]), paths(cwd, ['ls-files', '-z', '--others', '--exclude-standard']));
  return found.includes(null) ? null : [...new Set(found.flat())].sort();
}

/** The files git was told not to look at, so that no status shows how they differ from the commit. Throws when git cannot say. */
export const unwatchedFiles = (cwd) =>
  execFileSync('git', ['ls-files', '-v'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })
    .split('\n')
    .filter((l) => /^[Sa-z] /.test(l))
    .map((l) => l.slice(2));

/** The names of the files in a directory at a ref, by its path from cwd; none when the ref has no such directory. */
export const listFiles = (cwd, ref, dir) =>
  (tryGit(cwd, ['ls-tree', '--name-only', ref, '--', `${dir}/`]) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((p) => path.posix.basename(p));

/** The main checkout's root: lane worktrees sit beside it and copy their files from it. */
export function mainRoot(cwd) {
  const common = commonDir(cwd);
  return path.basename(common) === '.git' ? path.dirname(common) : path.resolve(cwd);
}
