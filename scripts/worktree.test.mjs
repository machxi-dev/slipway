import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from './config.mjs';
import { git, slipway, tempRepo } from './testing.mjs';
import { SHIPPED_HEADER, setRow, shippedLine } from './ledger.mjs';
import { commitCheckout, removeWorktree, rmdirCommand } from './worktree.mjs';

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

test('a commit gets a checkout of its own, with lane.copy and lane.setup and nothing else of the lane’s worktree', (t) => {
  const repo = ready(t, { copy: ['.env'], setup: 'node -e "require(\'fs\').writeFileSync(\'setup.txt\', process.env.SLIPWAY_LANE + \' \' + process.env.SLIPWAY_BRANCH)"' });
  writeFileSync(path.join(repo, '.env'), 'SECRET=1\n');
  assert.equal(slipway(repo, ['worktree', 'D3']).code, 0);
  const wt = path.join(path.dirname(repo), 'shop-D3');
  mkdirSync(path.join(wt, 'nested'));
  writeFileSync(path.join(wt, 'nested', '.env'), 'hidden\n');
  const sha = git(wt, 'rev-parse', 'HEAD');
  const checkout = () => commitCheckout(repo, loadConfig(repo), 3, sha, { pluginRoot: 'x', branch: 'lane/D3' });
  const place = checkout();
  assert.equal(place.path, `${wt}-gate`);
  assert.equal(place.setup, 0);
  assert.equal(git(place.path, 'rev-parse', 'HEAD'), sha);
  assert.equal(git(place.path, 'branch', '--show-current'), '');
  assert.equal(readFileSync(path.join(place.path, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(readFileSync(path.join(place.path, 'setup.txt'), 'utf8'), 'd3 lane/D3');
  assert.equal(existsSync(path.join(place.path, 'nested')), false);
  // One left by a run that was cut off is not used again, whatever is in it; nor is its folder when git alone lost it.
  writeFileSync(path.join(place.path, 'left.txt'), 'x\n');
  const again = checkout();
  assert.equal(existsSync(path.join(again.path, 'left.txt')), false);
  rmSync(again.path, { recursive: true, force: true });
  checkout().drop();
  assert.equal(existsSync(place.path), false);
  assert.doesNotMatch(git(repo, 'worktree', 'list'), /-gate/);
  // Anything else there is not the runner's to delete.
  mkdirSync(place.path);
  writeFileSync(path.join(place.path, 'mine.txt'), 'mine\n');
  assert.throws(checkout, /shop-D3-gate is where the gate's own checkout goes, and is something else; move it aside/);
  assert.equal(readFileSync(path.join(place.path, 'mine.txt'), 'utf8'), 'mine\n');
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
  assert.doesNotMatch(r.stdout, /^left /m, 'a folder that goes at once is not left');
  assert.equal(git(repo, 'branch', '--list', 'lane/D8'), '');
});

/** In `repo`, lane n's worktree dropped by git while its emptied folder stays, as a Windows ship leaves it. */
function dropFolder(repo, n) {
  assert.equal(slipway(repo, ['worktree', `D${n}`]).code, 0);
  const wt = path.join(path.dirname(repo), `shop-D${n}`);
  git(repo, 'worktree', 'remove', wt);
  mkdirSync(wt);
  return wt;
}

/** A lane whose worktree git has dropped while its emptied folder stays, in a repository of its own. */
function droppedLane(t, n) {
  const repo = ready(t, {});
  return { repo, wt: dropFolder(repo, n) };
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

const plansDir = (repo) => path.join(repo, loadConfig(repo).docs.plans);

/** Lane n shipped by its plan's status, in `repo`'s checkout. */
function shippedPlan(repo, n) {
  writeFileSync(path.join(plansDir(repo), `D${n}.md`), `# D${n}. A lane\n\n- Status: shipped 2026-12-01\n- Records: none\n- CI: off\n- Branch: \`lane/D${n}\`\n`);
}

/** Lane n shipped by its row in SHIPPED.md, in `repo`'s checkout. */
function shippedRow(repo, n) {
  const file = path.join(plansDir(repo), 'SHIPPED.md');
  writeFileSync(file, setRow(readFileSync(file, 'utf8'), { n, title: 'A lane', date: '2026-12-01', pr: '' }, SHIPPED_HEADER, shippedLine));
}

const clean = (repo, ...args) => slipway(repo, ['worktree', 'clean', ...args]);

test("worktree clean deletes the empty folder a shipped lane's worktree left", (t) => {
  const { repo, wt } = droppedLane(t, 8);
  shippedPlan(repo, 8);
  const wt9 = dropFolder(repo, 9);
  shippedRow(repo, 9);
  let r = clean(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `removed ${wt}\nremoved ${wt9}\n`);
  assert.equal(existsSync(wt), false);
  assert.equal(existsSync(wt9), false);
  assert.ok(existsSync(repo), 'the main checkout stays');
  r = clean(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'nothing to clean: no shipped lane has a worktree folder\n');
});

test('worktree clean leaves a folder that is not empty, one git still lists, and one of a lane not shipped', (t) => {
  const repo = ready(t, {});
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  const wt6 = path.join(path.dirname(repo), 'shop-D6');
  const wt7 = dropFolder(repo, 7);
  writeFileSync(path.join(wt7, 'untracked.txt'), 'kept\n');
  const wt8 = dropFolder(repo, 8);
  shippedPlan(repo, 6);
  shippedRow(repo, 7);
  const before = git(repo, 'worktree', 'list', '--porcelain');
  const r = clean(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(
    r.stdout,
    `left ${wt6}: git still lists it as a worktree; run slipway worktree remove D6\n` +
      `left ${wt7}: it is not empty, and neither it nor anything in it is deleted\n`,
  );
  assert.equal(git(wt6, 'rev-parse', '--abbrev-ref', 'HEAD'), 'lane/D6', 'the worktree is untouched');
  assert.equal(readFileSync(path.join(wt7, 'untracked.txt'), 'utf8'), 'kept\n');
  assert.equal(existsSync(wt8), true, 'a lane not shipped is not looked at');
  assert.equal(git(repo, 'worktree', 'list', '--porcelain'), before, 'git is only read');
  assert.notEqual(git(repo, 'branch', '--list', 'lane/D6'), '');
});

test('worktree clean leaves a link or a file at the lane’s path, and the folder a link points to', (t) => {
  const repo = ready(t, {});
  const parent = path.dirname(repo);
  const target = path.join(parent, 'elsewhere');
  mkdirSync(target);
  const wt6 = path.join(parent, 'shop-D6');
  // A junction on Windows needs no administrator; a directory symlink elsewhere.
  symlinkSync(target, wt6, process.platform === 'win32' ? 'junction' : 'dir');
  const wt7 = path.join(parent, 'shop-D7');
  writeFileSync(wt7, 'a file\n');
  shippedPlan(repo, 6);
  shippedPlan(repo, 7);
  const r = clean(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `left ${wt6}: it is not a folder, and it is not deleted\nleft ${wt7}: it is not a folder, and it is not deleted\n`);
  assert.ok(lstatSync(wt6).isSymbolicLink(), 'the link stays');
  assert.equal(existsSync(target), true, 'the folder it points to stays');
  assert.equal(readFileSync(wt7, 'utf8'), 'a file\n');
});

// Both run bin/slipway, as the operator does; on Windows a process inside the folder holds it, as the ship's shell does.
test('worktree clean run through the CLI from the main checkout leaves a held folder, and removes it once it is let go', { skip: NO_HOLD }, async (t) => {
  const { repo, wt } = droppedLane(t, 7);
  shippedPlan(repo, 7);
  const release = await hold(wt);
  try {
    const r = clean(repo, 'D7');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      `left ${wt}: it could not be deleted because something, such as a shell, is inside it; close any shell inside it, then run slipway worktree clean D7 from ${repo} again\n`,
    );
    assert.equal(existsSync(wt), true);
  } finally {
    await release();
  }
  const r = clean(repo, 'D7');
  assert.equal(r.stdout, `removed ${wt}\n`);
  assert.equal(existsSync(wt), false);
});

test('worktree clean run through the CLI from inside the held folder names the main checkout, deletes nothing and exits non-zero', { skip: NO_HOLD }, async (t) => {
  const { repo, wt } = droppedLane(t, 7);
  shippedPlan(repo, 7);
  // A folder beside it that is no main checkout, and one that is but whose lane.worktree is elsewhere, are passed over.
  mkdirSync(path.join(path.dirname(repo), 'notes'));
  const another = path.join(path.dirname(repo), 'another');
  git(path.dirname(repo), 'init', '-q', another);
  const config = { version: 1, tagPrefix: 'v', commands: { check: 'x', 'step-check': 'x', gate: 'x' }, lane: { worktree: '../elsewhere-D{n}' } };
  writeFileSync(path.join(another, 'slipway.config.json'), JSON.stringify(config));
  const release = await hold(wt);
  try {
    for (const args of [[], ['D7']]) {
      const r = clean(wt, ...args);
      assert.equal(r.code, 2, r.stdout);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, `slipway worktree: run slipway worktree clean D7 from ${repo}, after leaving this folder\n`);
      assert.equal(existsSync(wt), true, 'nothing is deleted from inside it');
    }
    // Every other verb still says where it is.
    assert.match(slipway(wt, ['worktree', 'D7']).stderr, /not inside a git repository/);
  } finally {
    await release();
  }
  assert.equal(existsSync(wt), true);
  // No main checkout beside it: the same line without one.
  const alone = path.join(path.dirname(repo), 'alone-D3');
  mkdirSync(alone);
  const r = clean(alone);
  assert.equal(r.code, 2);
  assert.equal(r.stderr, 'slipway worktree: run slipway worktree clean D<n>, after leaving this folder\n');
  assert.equal(clean(alone, 'D3').stderr, 'slipway worktree: run slipway worktree clean D3, after leaving this folder\n');
  assert.equal(existsSync(alone), true);
});

test('worktree clean D<n> looks at that lane only, and refuses a lane not shipped', (t) => {
  const repo = ready(t, {});
  const wt6 = dropFolder(repo, 6);
  const wt7 = dropFolder(repo, 7);
  const wt9 = dropFolder(repo, 9);
  // Shipped on the default branch only: the main checkout is on a branch cut before the ship.
  shippedPlan(repo, 6);
  shippedRow(repo, 7);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'ship D6 and D7');
  git(repo, 'checkout', '-q', '-b', 'elsewhere', 'HEAD~1');
  assert.equal(existsSync(path.join(plansDir(repo), 'D6.md')), false);
  let r = clean(repo, 'D6');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `removed ${wt6}\n`);
  assert.equal(existsSync(wt7), true, 'another shipped lane’s folder is not looked at');
  r = clean(repo, 'D6');
  assert.equal(r.stdout, 'nothing to clean: D6 has no worktree folder\n');
  r = clean(repo, 'D9');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /D9 is not shipped/);
  assert.equal(existsSync(wt9), true);
  r = clean(repo, 'D7.1');
  assert.equal(r.code, 2);
  r = clean(repo, 'D7');
  assert.equal(r.stdout, `removed ${wt7}\n`);
});

test('worktree remove leaves a folder with files in it, says so, and prints no delete command', (t) => {
  const { repo, wt } = droppedLane(t, 8);
  writeFileSync(path.join(wt, 'untracked.txt'), 'kept\n');
  const lines = [];
  removeWorktree(repo, loadConfig(repo), 'D8', { log: (l) => lines.push(l) });
  assert.ok(lines.includes(`left ${wt}: it is not empty, and neither it nor anything in it is deleted`), lines.join('\n'));
  assert.doesNotMatch(lines.join('\n'), /rmdir/);
  assert.equal(git(repo, 'branch', '--list', 'lane/D8'), '');
  assert.equal(readFileSync(path.join(wt, 'untracked.txt'), 'utf8'), 'kept\n');
});

test('worktree remove names worktree clean for a held folder, with the rmdir after it', { skip: NO_HOLD }, async (t) => {
  const { repo, wt } = droppedLane(t, 7);
  const release = await hold(wt);
  try {
    const lines = [];
    removeWorktree(repo, loadConfig(repo), 'D7', { log: (l) => lines.push(l) });
    assert.ok(
      lines.includes(
        `left ${wt}: it could not be deleted because something, such as a shell, is inside it; close any shell inside it, then run slipway worktree clean D7 from ${repo}, or without slipway: ${rmdirCommand(wt)}`,
      ),
      lines.join('\n'),
    );
    assert.equal(git(repo, 'branch', '--list', 'lane/D7'), '', 'the branch goes while the folder is held');
  } finally {
    await release();
  }
  await sleep(200);
  assert.equal(existsSync(wt), true, 'nothing deletes it later; it stays for the printed command');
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

test('told which commit merged, worktree remove takes a squashed lane and keeps one that has more', (t) => {
  const { repo } = behindOrigin(t);
  const config = loadConfig(repo);
  const lane = (n) => {
    assert.equal(slipway(repo, ['worktree', `D${n}`]).code, 0);
    const wt = path.join(path.dirname(repo), `shop-D${n}`);
    git(wt, 'commit', '-q', '--allow-empty', '-m', `D${n}`); // on no other branch, as after a squash
    git(wt, 'push', '-q', 'origin', `HEAD:refs/heads/lane/D${n}`);
    return { wt, head: git(wt, 'rev-parse', 'HEAD') };
  };
  const six = lane(6);
  removeWorktree(repo, config, 'D6', { head: six.head });
  assert.equal(existsSync(six.wt), false);
  assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '');
  assert.equal(git(repo, 'ls-remote', '--heads', 'origin', 'lane/D6'), '');
  // A commit that came after the merge, here or on origin.
  const seven = lane(7);
  git(seven.wt, 'commit', '-q', '--allow-empty', '-m', 'more');
  assert.throws(() => removeWorktree(repo, config, 'D7', { head: seven.head }), /^Error: lane\/D7 is on \w{12}, and \w{12} is what merged; nothing was removed$/);
  assert.throws(() => removeWorktree(repo, config, 'D7', { head: git(seven.wt, 'rev-parse', 'HEAD') }), /^Error: origin\/lane\/D7 is on/);
  assert.ok(existsSync(seven.wt));
});

test('worktree remove updates the default branch when the main checkout is on another branch', (t) => {
  const { repo, head } = behindOrigin(t);
  // The lane was cut before origin's main moved on, where `elsewhere` is; worktree D6 would cut it from origin's now.
  git(repo, 'branch', 'lane/D6');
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

/** ready(t) with a bare origin that has main. */
function withOrigin(t) {
  const repo = ready(t, {});
  const origin = path.join(path.dirname(repo), 'origin.git');
  git(path.dirname(repo), 'init', '-q', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  return repo;
}

/**
 * A branch from main whose plan for lane n names `names` in `- Branch:`. Pushed to origin and left neither here nor as
 * a remote ref, unless `local`, when it is here only. Returns its tip.
 */
function planBranch(repo, branch, n, { names = branch, local = false } = {}) {
  git(repo, 'checkout', '-q', '-b', branch, 'main');
  writeFileSync(path.join(plansDir(repo), `D${n}.md`), `# D${n}. A lane\n\n- Status: in progress\n- Records: none\n- CI: off\n- Branch: \`${names}\`\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', `plan D${n} on ${branch}`);
  const tip = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  if (!local) {
    git(repo, 'push', '-q', 'origin', branch);
    git(repo, 'branch', '-q', '-D', branch);
    git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
  }
  return tip;
}

test('worktree D<n> from the default branch checks out the branch a plan on origin names', (t) => {
  const repo = withOrigin(t);
  const tip = planBranch(repo, 'claude/thread-six', 6);
  // A copy of D6's plan on another branch names that branch, not its own: it is not D6's branch.
  planBranch(repo, 'claude/a-fix', 6, { names: 'claude/thread-six' });
  assert.equal(git(repo, 'branch', '--list', '-a', '*thread-six*'), '', 'nothing here before the fetch');
  let r = slipway(repo, ['worktree', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  const wt = path.join(path.dirname(repo), 'shop-D6');
  assert.match(r.stdout, /^worktree .* on claude\/thread-six$/m);
  assert.equal(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'claude/thread-six');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), tip);
  assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '', 'lane.branch is not cut');
  // Again: the worktree on that branch is reused.
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  // A local branch of that name whose own tip has no plan naming it, while origin's has: the stale tip is refused.
  const eight = planBranch(repo, 'claude/thread-eight', 8);
  git(repo, 'branch', 'claude/thread-eight', 'main');
  r = slipway(repo, ['worktree', 'D8']);
  assert.equal(r.code, 2, r.stdout);
  assert.match(r.stderr, /claude\/thread-eight here has no plan naming it for D8, and origin\/claude\/thread-eight has/);
  assert.equal(existsSync(path.join(path.dirname(repo), 'shop-D8')), false, 'no worktree on the stale tip');
  git(repo, 'branch', '-q', '-D', 'claude/thread-eight');
  r = slipway(repo, ['worktree', 'D8']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(git(path.join(path.dirname(repo), 'shop-D8'), 'rev-parse', 'HEAD'), eight);
  // A local branch whose own plan names it, with origin out of reach.
  const local = planBranch(repo, 'claude/thread-seven', 7, { local: true });
  git(repo, 'remote', 'set-url', 'origin', path.join(path.dirname(repo), 'gone.git'));
  r = slipway(repo, ['worktree', 'D7']);
  assert.equal(r.code, 0, r.stderr);
  const wt7 = path.join(path.dirname(repo), 'shop-D7');
  assert.equal(git(wt7, 'rev-parse', '--abbrev-ref', 'HEAD'), 'claude/thread-seven');
  assert.equal(git(wt7, 'rev-parse', 'HEAD'), local);
});

test('worktree D<n> refuses when two branches\' plans name different branches for the lane, and names both', (t) => {
  const repo = withOrigin(t);
  planBranch(repo, 'claude/thread-a', 6);
  planBranch(repo, 'claude/thread-b', 6, { local: true });
  let r = slipway(repo, ['worktree', 'D6']);
  assert.equal(r.code, 2, r.stdout);
  assert.match(
    r.stderr,
    /D6's plans name different branches: claude\/thread-b \(on claude\/thread-b\) and claude\/thread-a \(on origin\/claude\/thread-a\); correct the plans that do not name D6's branch/,
  );
  assert.equal(existsSync(path.join(path.dirname(repo), 'shop-D6')), false, 'no worktree is made');
  assert.equal(git(repo, 'branch', '--list', 'lane/D6'), '');
  // A plan on one branch naming a branch that is nowhere is refused, not cut as lane.branch.
  planBranch(repo, 'claude/thread-copy', 9, { names: 'claude/thread-gone' });
  r = slipway(repo, ['worktree', 'D9']);
  assert.equal(r.code, 2, r.stdout);
  assert.match(r.stderr, /D9's plan \(on origin\/claude\/thread-copy\) names claude\/thread-gone, which is neither here nor on origin/);
  assert.equal(existsSync(path.join(path.dirname(repo), 'shop-D9')), false);
  assert.equal(git(repo, 'branch', '--list', 'lane/D9'), '');
});

test('worktree D<n> cuts lane.branch from the default branch when no plan names a branch', (t) => {
  const repo = withOrigin(t);
  // Another lane's plan, on a branch here and on one on origin, says nothing of D6's branch.
  planBranch(repo, 'claude/thread-seven', 7);
  planBranch(repo, 'claude/thread-eight', 8, { local: true });
  const r = slipway(repo, ['worktree', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  const wt = path.join(path.dirname(repo), 'shop-D6');
  assert.equal(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'lane/D6');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/main'));
});

test('a new lane branch starts from the default branch, not from the checkout it is made in', (t) => {
  const repo = ready(t, {});
  git(repo, 'checkout', '-q', '-b', 'lane/D5');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'D5 work');
  assert.equal(slipway(repo, ['worktree', 'D6']).code, 0);
  const wt = path.join(path.dirname(repo), 'shop-D6');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'main'));
});
