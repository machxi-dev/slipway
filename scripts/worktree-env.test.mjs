// lane.start and lane.teardown, a lane's environment started and removed (record 0009; docs/design.md §3.3, §14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { git, slipway, tempRepo } from './testing.mjs';
import { commitCheckout, removeWorktree } from './worktree.mjs';

/**
 * A command that adds a line to ran.txt beside the checkouts: `name`, the folder it ran in and its lane, branch and
 * command name. It ends with `code`, or with 3 while a file `fail` lies beside the checkouts.
 */
const tells = (name, code = 0) =>
  `node -e "const fs=require('fs'),e=process.env;fs.appendFileSync('../ran.txt',['${name}',require('path').basename(process.cwd()),e.SLIPWAY_LANE,e.SLIPWAY_BRANCH,e.SLIPWAY_COMMAND].join(' ')+'\\n');process.exit(fs.existsSync('../fail')?3:${code})"`;

/** A repository with `lane` and `more` in its config, and what its commands told: { repo, beside, wt, ran }. */
function yard(t, lane, more = {}) {
  const repo = tempRepo(t, 'shop');
  const beside = (name) => path.join(path.dirname(repo), name);
  configure(repo, lane, more);
  return { repo, beside, wt: beside('shop-D6'), ran: () => (existsSync(beside('ran.txt')) ? readFileSync(beside('ran.txt'), 'utf8').trim().split('\n') : []) };
}

function configure(dir, lane, more = {}) {
  const config = { version: 1, forge: 'none', tagPrefix: 'v', commands: { check: 'x', 'step-check': 'x', gate: 'x' }, lane, ...more };
  writeFileSync(path.join(dir, 'slipway.config.json'), JSON.stringify(config));
  commit(dir, 'config');
}

function commit(dir, message) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

const remove = (repo) => slipway(repo, ['worktree', 'remove', 'D6']);

/** A bare origin that has main. */
function origin(y) {
  git(path.dirname(y.repo), 'init', '-q', '--bare', y.beside('origin.git'));
  git(y.repo, 'remote', 'add', 'origin', y.beside('origin.git'));
  git(y.repo, 'push', '-q', '-u', 'origin', 'main');
}

/** Whether lane 6 is whole: its worktree, its branch, and no teardown. */
function kept(y, why) {
  assert.ok(existsSync(path.join(y.wt, 'slipway.config.json')), `${why}: the worktree`);
  assert.notEqual(git(y.repo, 'branch', '--list', 'lane/D6'), '', `${why}: the branch`);
  assert.deepEqual(y.ran(), [], `${why}: no teardown`);
}

test("worktree start runs lane.start in the lane's worktree with its variables and gives its exit code", (t) => {
  const y = yard(t, { start: tells('start') });
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  assert.deepEqual(y.ran(), [], 'making the worktree starts nothing');
  // From the worktree, where the branch says which lane it is, and from the main checkout, where the argument does.
  const line = 'start shop-D6 d6 lane/D6 lane.start';
  let r = slipway(y.wt, ['worktree', 'start']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^lane\.start: node /m);
  r = slipway(y.repo, ['worktree', 'start', 'D6']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(y.ran(), [line, line], 'it may run again');
  // The config is the lane's own, as the scripts it names are.
  configure(y.wt, { start: tells('mine', 7) });
  r = slipway(y.repo, ['worktree', 'start', 'D6']);
  assert.equal(r.code, 7);
  assert.match(r.stdout, /^lane\.start exited 7$/m);
  assert.equal(y.ran().at(-1), 'mine shop-D6 d6 lane/D6 lane.start');
  // Another branch there is not the lane's code.
  git(y.wt, 'checkout', '-q', '-b', 'other');
  r = slipway(y.repo, ['worktree', 'start', 'D6']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /shop-D6 is a worktree on other, not lane\/D6; nothing was started/);
  assert.equal(y.ran().length, 3);
  // A checkout that has the lane's branch is the lane's, as a cloud session's clone is.
  git(y.repo, 'checkout', '-q', '-b', 'lane/D8');
  assert.equal(slipway(y.repo, ['worktree', 'start']).code, 0);
  assert.equal(y.ran().at(-1), 'start shop d8 lane/D8 lane.start');
});

test('worktree start makes no worktree, and says that there is none', (t) => {
  const y = yard(t, { start: tells('start') });
  const r = slipway(y.repo, ['worktree', 'start', 'D6']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /D6 has no worktree at .*shop-D6, so nothing was started; slipway worktree D6 makes it/);
  assert.equal(existsSync(y.wt), false);
  assert.deepEqual(y.ran(), []);
  assert.equal(slipway(y.repo, ['worktree', 'start']).code, 2, 'main is no lane');
});

test('worktree start without lane.start does nothing and succeeds', (t) => {
  const y = yard(t, { setup: tells('setup') });
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  const r = slipway(y.wt, ['worktree', 'start']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'nothing to start: slipway.config.json names no lane.start\n');
  assert.equal(y.ran().length, 1, 'lane.setup ran when the worktree was made, and not again');
});

test('worktree remove runs lane.teardown before the folder goes', (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  const line = 'teardown shop-D6 d6 lane/D6 lane.teardown';
  for (const from of [y.repo, y.wt]) {
    assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
    commit(y.wt, 'the lane');
    git(y.repo, 'merge', '-q', '--no-ff', '-m', 'ship', 'lane/D6');
    const r = remove(from);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(y.wt), false);
    assert.equal(git(y.repo, 'branch', '--list', 'lane/D6'), '');
  }
  // It ran in the worktree, which was there then.
  assert.deepEqual(y.ran(), [line, line]);
});

test('worktree remove takes the teardown the lane itself brought', (t) => {
  const y = yard(t, {});
  origin(y);
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  configure(y.wt, { teardown: tells('teardown') });
  git(y.wt, 'push', '-q', 'origin', 'HEAD:main'); // merged on origin, and this checkout's config still names none
  const r = remove(y.repo);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(y.ran(), ['teardown shop-D6 d6 lane/D6 lane.teardown']);
});

test('a worktree whose folder is gone is not torn down, and the command says so', (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  rmSync(y.wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); // git still lists it
  const r = remove(y.repo);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^lane\.teardown did not run: there is no worktree at .*shop-D6, so what it removes is left, unless it ran before$/m);
  assert.deepEqual(y.ran(), []);
  assert.equal(git(y.repo, 'branch', '--list', 'lane/D6'), '');
});

test('worktree remove tears nothing down where it refuses', (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  const refused = (why, message, from = y.repo) => {
    const r = remove(from);
    assert.equal(r.code, 1, `${why}: ${r.stdout}`);
    assert.match(r.stderr, message);
    assert.match(r.stderr, /nothing was removed/);
    kept(y, why);
  };
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  writeFileSync(path.join(y.wt, 'notes.txt'), 'mine\n');
  refused('an untracked file', /shop-D6 has changes that are not committed: notes\.txt;/);
  git(y.wt, 'add', '-A');
  refused('a staged file', /has changes that are not committed: notes\.txt;/);
  commit(y.wt, 'the lane');
  refused('a commit that did not merge', /lane\/D6 has commits that did not merge into main;/);
  refused('the same from the worktree', /lane\/D6 has commits that did not merge into main;/, y.wt);
  // git's own `branch -d` lets a pushed branch go, merged or not.
  origin(y);
  git(y.wt, 'push', '-q', '-u', 'origin', 'lane/D6');
  refused('a pushed commit that did not merge', /lane\/D6 has commits that did not merge into main;/);
  git(y.repo, 'merge', '-q', '--no-ff', '-m', 'ship', 'lane/D6');
  git(y.repo, 'push', '-q', 'origin', 'main');
  // Pushed to the lane after its merge, from another clone.
  const more = git(y.repo, 'commit-tree', '-p', 'lane/D6', '-m', 'more', 'lane/D6^{tree}');
  git(y.repo, 'push', '-q', 'origin', `${more}:refs/heads/lane/D6`);
  refused('a commit on origin alone', /origin\/lane\/D6 has commits that did not merge into main;/);
  git(y.repo, 'push', '-q', '--force', 'origin', 'lane/D6');
  git(y.repo, 'worktree', 'lock', y.wt);
  refused('a locked worktree', /shop-D6 is locked;/);
  git(y.repo, 'worktree', 'unlock', y.wt);
  git(y.repo, 'push', '-q', '--force', 'origin', `${more}:main`);
  refused('a default branch that has diverged', /git pull --ff-only/);
  git(y.repo, 'push', '-q', '--force', 'origin', 'main');
  // Told which commit merged.
  assert.throws(() => removeWorktree(y.repo, loadConfig(y.repo), 'D6', { head: more }), /lane\/D6 is on \w{12}, and \w{12} is what merged; nothing was removed$/);
  kept(y, 'another commit merged');
  // The branch in another checkout, which git would not let go.
  git(y.wt, 'checkout', '-q', '--detach');
  git(y.repo, 'worktree', 'add', '-q', y.beside('second'), 'lane/D6');
  refused('the branch in another checkout', /lane\/D6 is checked out in .*second;/);
  git(y.repo, 'worktree', 'remove', y.beside('second'));
  // A submodule: git removes no worktree that has one.
  git(y.wt, 'checkout', '-q', 'lane/D6');
  git(y.wt, 'update-index', '--add', '--cacheinfo', `160000,${more},sub`);
  git(y.wt, 'commit', '-q', '-m', 'a submodule');
  mkdirSync(path.join(y.wt, 'sub')); // as a checkout leaves one that is not initialised
  git(y.repo, 'merge', '-q', '-m', 'ship', 'lane/D6');
  git(y.repo, 'push', '-q', 'origin', 'main');
  refused('a submodule', /shop-D6 has submodules, and git removes no worktree that has them;/);
});

test('a squashed lane goes once its plan on the default branch says shipped, and what origin never had is kept', (t) => {
  const y = yard(t, { teardown: tells('teardown') }, { merge: 'squash' });
  origin(y);
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  commit(y.wt, 'the lane');
  git(y.wt, 'push', '-q', 'origin', 'lane/D6');
  assert.match(remove(y.repo).stderr, /lane\/D6 has commits that did not merge into main; nothing was removed/);
  kept(y, 'not shipped');
  slipway(y.repo, ['init', '--check', 'x']); // the plans' folder
  writeFileSync(path.join(y.repo, 'docs', 'plan', 'D6.md'), '# D6. A lane\n\n- Status: shipped 2026-12-28\n- Records: none\n- CI: off\n- Branch: `lane/D6`\n');
  commit(y.repo, 'D6, squashed');
  git(y.repo, 'push', '-q', 'origin', 'main');
  const last = commit(y.wt, 'never pushed');
  assert.match(remove(y.repo).stderr, /lane\/D6 has commits that did not merge into main; nothing was removed/);
  kept(y, 'a commit only here');
  git(y.wt, 'push', '-q', 'origin', `${last}:refs/heads/lane/D6`);
  const r = remove(y.repo);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(y.ran().length, 1);
  assert.equal(git(y.repo, 'branch', '--list', 'lane/D6'), '');
});

test('a teardown that fails removes nothing, and the next remove goes on', (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  origin(y);
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  git(y.wt, 'push', '-q', 'origin', 'lane/D6');
  writeFileSync(y.beside('fail'), '');
  let r = remove(y.repo);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stderr, /lane\.teardown ended with exit code 3 in .*shop-D6; nothing was removed\. When that is put right, run `slipway worktree remove D6` again/);
  assert.ok(existsSync(path.join(y.wt, 'slipway.config.json')));
  assert.notEqual(git(y.repo, 'branch', '--list', 'lane/D6'), '');
  assert.notEqual(git(y.repo, 'ls-remote', '--heads', 'origin', 'lane/D6'), '');
  rmSync(y.beside('fail'));
  r = remove(y.repo);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(y.ran().length, 2);
  assert.equal(existsSync(y.wt), false);
  assert.equal(git(y.repo, 'branch', '--list', 'lane/D6'), '');
  assert.equal(git(y.repo, 'ls-remote', '--heads', 'origin', 'lane/D6'), '');
});

test("the gate's own checkout runs neither", (t) => {
  const y = yard(t, { setup: tells('setup'), start: tells('start'), teardown: tells('teardown') });
  const place = commitCheckout(y.repo, loadConfig(y.repo), 6, git(y.repo, 'rev-parse', 'HEAD'), { pluginRoot: 'x', branch: 'lane/D6' });
  assert.equal(place.setup, 0);
  place.drop();
  assert.equal(existsSync(place.path), false);
  assert.deepEqual(y.ran(), ['setup shop-D6-gate d6 lane/D6 lane.setup']);
});
