import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from './config.mjs';
import { git, PLUGIN_ROOT, slipway, tempRepo } from './testing.mjs';
import { removeWorktree, rmdirCommand } from './worktree.mjs';

const WAITER = path.join(PLUGIN_ROOT, 'scripts', 'rmdir-later.mjs');

function ready(t, lane) {
  const repo = tempRepo(t, 'shop');
  assert.equal(slipway(repo, ['init', '--check', 'x']).code, 0);
  const cfg = JSON.parse(readFileSync(path.join(repo, 'slipway.config.json'), 'utf8'));
  cfg.lane = { ...cfg.lane, ...lane };
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify(cfg));
  writeFileSync(path.join(repo, '.gitignore'), '.env\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  return repo;
}

test('a lane worktree is made beside the repository, gets lane.copy, and runs lane.setup once', (t) => {
  const repo = ready(t, {
    copy: ['.env', 'missing.env'],
    setup: 'node -e "require(\'fs\').writeFileSync(\'setup.txt\', process.env.SLIPWAY_LANE + \' \' + process.env.SLIPWAY_BRANCH)"',
  });
  writeFileSync(path.join(repo, '.env'), 'SECRET=1\n');
  const r = slipway(repo, ['worktree', 'D3']);
  assert.equal(r.code, 0, r.stderr);
  const wt = path.join(path.dirname(repo), 'shop-D3');
  assert.equal(r.stdout.trim().split('\n').at(-1), wt);
  assert.match(r.stdout, /^copied \.env$/m);
  assert.match(r.stdout, /^skipped missing\.env: not in /m);
  assert.doesNotMatch(r.stdout, /SECRET/, 'contents are never printed');
  assert.equal(readFileSync(path.join(wt, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(readFileSync(path.join(wt, 'setup.txt'), 'utf8'), 'd3 lane/D3');
  assert.equal(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'lane/D3');
  // Again: reused, no setup.
  writeFileSync(path.join(wt, 'setup.txt'), 'kept');
  assert.equal(slipway(repo, ['worktree', 'D3']).code, 0);
  assert.equal(readFileSync(path.join(wt, 'setup.txt'), 'utf8'), 'kept');
});

test('a worktree on another branch is refused; an existing branch is checked out', (t) => {
  const repo = ready(t, {});
  git(repo, 'branch', 'lane/D5');
  assert.equal(slipway(repo, ['worktree', 'D5']).code, 0);
  const wt = path.join(path.dirname(repo), 'shop-D5');
  git(wt, 'checkout', '-q', '-b', 'other');
  const r = slipway(repo, ['worktree', 'D5']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /is a worktree on other, not lane\/D5/);
});

test('a shipped lane’s worktree and branch are removed, from the main checkout or from inside the worktree', (t) => {
  const repo = ready(t, {});
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  const wt = path.join(path.dirname(repo), 'shop-D6');
  let r = slipway(repo, ['worktree', 'remove', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(wt), false);
  assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '');
  // The session that shipped sits in the worktree; it removes it from there.
  assert.equal(slipway(repo, ['worktree', 'D7']).code, 0);
  const wt7 = path.join(path.dirname(repo), 'shop-D7');
  r = slipway(wt7, ['worktree', 'remove', 'D7']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(wt7), false);
  assert.equal(git(repo, 'branch', '--list', 'lane/D7'), '');
  // Windows: git emptied and unregistered the worktree but a shell held the folder. The branch still goes,
  // and a later run from the main checkout finishes the folder.
  assert.equal(slipway(repo, ['worktree', 'D8']).code, 0);
  const wt8 = path.join(path.dirname(repo), 'shop-D8');
  git(repo, 'worktree', 'remove', wt8);
  mkdirSync(wt8);
  r = slipway(repo, ['worktree', 'remove', 'D8']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(wt8), false);
  assert.doesNotMatch(r.stdout, /^left /m, 'a folder that goes at once starts no waiter');
  assert.equal(git(repo, 'branch', '--list', 'lane/D8'), '');
});

/** A lane whose worktree git has dropped while its emptied folder stays, as a Windows ship leaves it. */
function droppedLane(t, n) {
  const repo = ready(t, {});
  assert.equal(slipway(repo, ['worktree', `D${n}`]).code, 0);
  const wt = path.join(path.dirname(repo), `shop-D${n}`);
  git(repo, 'worktree', 'remove', wt);
  mkdirSync(wt);
  return { repo, wt };
}

/**
 * Hold the empty folder `dir` so rmdir fails, and return what lets it go. On Windows a process inside it holds it, as
 * the ship session's shell does; elsewhere a parent folder no one may write to, since a cwd holds nothing there.
 */
async function hold(dir) {
  if (process.platform === 'win32') {
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir, stdio: 'ignore' });
    await once(holder, 'spawn');
    return async () => {
      if (holder.exitCode === null && holder.kill()) await once(holder, 'exit');
    };
  }
  chmodSync(path.dirname(dir), 0o555);
  return async () => chmodSync(path.dirname(dir), 0o755);
}

// Root may delete in a folder it cannot write to, so the POSIX hold holds nothing there.
const NO_HOLD = process.platform !== 'win32' && process.getuid?.() === 0 && 'root ignores a read-only folder';

async function until(done, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (done()) return true;
  return done();
}

test('worktree remove leaves a waiter that deletes the held folder once it is let go', { skip: NO_HOLD }, async (t) => {
  const { repo, wt } = droppedLane(t, 6);
  const release = await hold(wt);
  try {
    const lines = [];
    // The waiter's limit is the test's wait, so it never outlives the test and holds the temporary repository.
    removeWorktree(repo, loadConfig(repo), 'D6', { log: (l) => lines.push(l), waiter: { every: 20, limit: 5000 } });
    assert.ok(lines.includes(`left ${wt}: it is deleted once no shell is inside it; to delete it now, from outside it: ${rmdirCommand(wt)}`), lines.join('\n'));
    assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '', 'the branch goes while the folder waits');
    await sleep(200);
    assert.equal(existsSync(wt), true, 'held, it stays');
  } finally {
    await release();
  }
  assert.equal(await until(() => !existsSync(wt), 5000), true, `${wt} is deleted once let go`);
});

test('the waiter never deletes a folder that is not empty', async (t) => {
  const parent = path.dirname(tempRepo(t));
  const dir = path.join(parent, 'one-file');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'file.txt'), 'kept\n');
  const waiter = spawn(process.execPath, [WAITER, dir, '20', '5000'], { cwd: parent, stdio: 'ignore' });
  const exited = once(waiter, 'exit');
  await sleep(200);
  assert.equal(readFileSync(path.join(dir, 'file.txt'), 'utf8'), 'kept\n', 'it deletes no file');
  rmSync(path.join(dir, 'file.txt'));
  assert.equal(await until(() => !existsSync(dir), 5000), true, 'emptied, the folder goes');
  assert.deepEqual(await exited, [0, null]);
  // Never emptied: it exits at its time limit, and never recurses.
  const full = path.join(parent, 'full');
  mkdirSync(path.join(full, 'sub'), { recursive: true });
  writeFileSync(path.join(full, 'sub', 'file.txt'), 'kept\n');
  assert.deepEqual(await once(spawn(process.execPath, [WAITER, full, '20', '300'], { cwd: parent, stdio: 'ignore' }), 'exit'), [0, null]);
  assert.equal(readFileSync(path.join(full, 'sub', 'file.txt'), 'utf8'), 'kept\n');
  // Gone already: it exits at once, well before its limit.
  const started = Date.now();
  assert.deepEqual(await once(spawn(process.execPath, [WAITER, path.join(parent, 'gone'), '20', '60000'], { cwd: parent, stdio: 'ignore' }), 'exit'), [0, null]);
  assert.ok(Date.now() - started < 30000, 'a folder that is gone ends the wait');
});

test('worktree remove leaves a folder with files in it, says so, and starts no waiter', async (t) => {
  const { repo, wt } = droppedLane(t, 8);
  writeFileSync(path.join(wt, 'untracked.txt'), 'kept\n');
  // A stand-in waiter that only says it ran.
  const script = path.join(path.dirname(repo), 'says-it-ran.mjs');
  writeFileSync(script, "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2] + '.started', '');\n");
  const lines = [];
  removeWorktree(repo, loadConfig(repo), 'D8', { log: (l) => lines.push(l), waiter: { script } });
  assert.ok(lines.includes(`left ${wt}: it is not empty, and neither it nor anything in it is deleted`), lines.join('\n'));
  assert.doesNotMatch(lines.join('\n'), /deleted once|rmdir/);
  assert.equal(git(repo, 'branch', '--list', 'lane/D8'), '');
  await sleep(500);
  assert.equal(existsSync(`${wt}.started`), false, 'no waiter was started');
  assert.equal(readFileSync(path.join(wt, 'untracked.txt'), 'utf8'), 'kept\n');
});

test('worktree remove prints the delete command when no waiter can take the folder', { skip: NO_HOLD }, async (t) => {
  const { repo, wt } = droppedLane(t, 7);
  const release = await hold(wt);
  try {
    const lines = [];
    removeWorktree(repo, loadConfig(repo), 'D7', { log: (l) => lines.push(l), waiter: { script: path.join(repo, 'no-such-waiter.mjs') } });
    assert.ok(lines.includes(`left ${wt}: no waiter could be started; to delete it now, from outside it: ${rmdirCommand(wt)}`), lines.join('\n'));
    assert.equal(git(repo, 'branch', '--list', 'lane/D7'), '');
  } finally {
    await release();
  }
  await sleep(200);
  assert.equal(existsSync(wt), true, 'no waiter, so it stays for the printed command');
});

test('the delete command is quoted for the platform it runs on', () => {
  assert.equal(rmdirCommand('C:\\Users\\me\\shop-D4', 'win32'), 'rmdir "C:\\Users\\me\\shop-D4"');
  assert.equal(rmdirCommand("/home/me/o'shop-D4", 'linux'), "rmdir '/home/me/o'\\''shop-D4'");
});

/** ready(t) with a bare origin that has main, tracked, and a second clone that has moved origin's main on. */
function behindOrigin(t) {
  const repo = ready(t, {});
  const origin = path.join(path.dirname(repo), 'origin.git');
  git(path.dirname(repo), 'init', '-q', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const other = path.join(path.dirname(repo), 'other');
  git(path.dirname(repo), 'clone', '-q', '-b', 'main', origin, other);
  git(other, 'config', 'user.email', 'test@example.invalid');
  git(other, 'config', 'user.name', 'Slipway test');
  git(other, 'config', 'commit.gpgsign', 'false');
  git(other, 'config', 'core.autocrlf', 'false');
  writeFileSync(path.join(other, 'merged.txt'), 'shipped\n');
  git(other, 'add', 'merged.txt');
  git(other, 'commit', '-q', '-m', 'the lane merged');
  git(other, 'push', '-q', 'origin', 'main');
  return { repo, other, head: git(other, 'rev-parse', 'HEAD') };
}

/** In `other`, a lane on `branch` whose plan's `- Branch:` names it, pushed and merged into origin's main. */
function mergedLane(repo, other, n, branch) {
  const plans = JSON.parse(readFileSync(path.join(repo, 'slipway.config.json'), 'utf8')).docs?.plans ?? 'docs/plan';
  git(other, 'checkout', '-q', '-b', branch, 'main');
  mkdirSync(path.join(other, plans), { recursive: true });
  writeFileSync(path.join(other, plans, `D${n}.md`), `# D${n}. A lane\n\n- Status: shipped\n- Records: none\n- CI: off\n- Branch: \`${branch}\`\n`);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', `D${n}`);
  git(other, 'push', '-q', 'origin', branch);
  git(other, 'checkout', '-q', 'main');
  git(other, 'merge', '-q', '--no-ff', '-m', `Merge ${branch}`, branch);
  git(other, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin', branch);
  git(repo, 'branch', '-q', branch, `origin/${branch}`);
}

test('worktree remove finds the plan’s branch from the main checkout on another branch, in the worktree or on the default branch', (t) => {
  const { repo, other } = behindOrigin(t);
  mergedLane(repo, other, 6, 'claude/thread-six');
  mergedLane(repo, other, 7, 'claude/thread-seven');
  const wt = path.join(path.dirname(repo), 'shop-D6');
  git(repo, 'worktree', 'add', '-q', wt, 'claude/thread-six');
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  // D6: the worktree is still there, and its plan names the branch.
  let r = slipway(repo, ['worktree', 'remove', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(wt), false);
  assert.equal(git(repo, 'branch', '--list', 'claude/thread-six'), '');
  assert.equal(git(repo, 'ls-remote', '--heads', 'origin', 'claude/thread-six'), '');
  // D7: no worktree, and this checkout has no plan; the default branch, brought up to origin, has it.
  r = slipway(repo, ['worktree', 'remove', 'D7']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(git(repo, 'branch', '--list', 'claude/thread-seven'), '');
  assert.equal(git(repo, 'ls-remote', '--heads', 'origin', 'claude/thread-seven'), '');
});

test('worktree remove updates the default branch when the main checkout is on another branch', (t) => {
  const { repo, head } = behindOrigin(t);
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  const r = slipway(repo, ['worktree', 'remove', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^updated main from origin$/m);
  assert.equal(git(repo, 'rev-parse', 'main'), head);
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'elsewhere', 'the checkout stays where it was');
  assert.equal(existsSync(path.join(path.dirname(repo), 'shop-D6')), false);
  assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '');
});

test('worktree remove updates the default branch with a fast-forward pull when it is checked out', (t) => {
  const { repo, head } = behindOrigin(t);
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  const wt = path.join(path.dirname(repo), 'shop-D6');
  const r = slipway(repo, ['worktree', 'remove', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^pulled main in /m);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  assert.equal(readFileSync(path.join(repo, 'merged.txt'), 'utf8'), 'shipped\n', 'the working tree has the merge');
  assert.equal(existsSync(wt), false);
  assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '');
});

test('worktree remove refuses, and removes nothing, when the default branch has diverged from origin', (t) => {
  const { repo } = behindOrigin(t);
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'local only');
  const r = slipway(repo, ['worktree', 'remove', 'D6']);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /nothing was removed/);
  assert.equal(existsSync(path.join(path.dirname(repo), 'shop-D6')), true);
  assert.notEqual(git(repo, 'branch', '--list', 'lane/D6'), '');
});

test('a stale worktree entry that has the default branch is not pulled in; git’s refusal is said, and nothing is removed', (t) => {
  const { repo, head } = behindOrigin(t);
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  const stale = path.join(path.dirname(repo), 'stale');
  git(repo, 'worktree', 'add', '-q', stale, 'main');
  rmSync(stale, { recursive: true, force: true });
  const r = slipway(repo, ['worktree', 'remove', 'D6']);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /git fetch -q origin main:main: fatal: refusing to fetch into branch .*; nothing was removed/);
  assert.notEqual(git(repo, 'rev-parse', 'main'), head);
  assert.equal(existsSync(path.join(path.dirname(repo), 'shop-D6')), true);
});

test('a new lane branch starts from the default branch, not from the checkout it is made in', (t) => {
  const repo = ready(t, {});
  git(repo, 'checkout', '-q', '-b', 'lane/D5');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'D5 work');
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  const wt = path.join(path.dirname(repo), 'shop-D6');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'main'));
});
