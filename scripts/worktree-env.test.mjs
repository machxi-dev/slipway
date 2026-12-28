// lane.start and lane.teardown, a lane's environment started and removed (record 0009; docs/design.md §3.3, §14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { git, slipway, tempRepo } from './testing.mjs';
import { commitCheckout, removeWorktree, startLane } from './worktree.mjs';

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

/** Commit, in `dir`, a plan of lane 6 that says it is shipped, as the lane's ship commit does. */
function shipCommit(dir, branch = 'lane/D6') {
  mkdirSync(path.join(dir, 'docs', 'plan'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'plan', 'D6.md'), `# D6. A lane\n\n- Status: shipped 2026-12-28\n- Records: none\n- CI: off\n- Branch: \`${branch}\`\n`);
  return commit(dir, 'chore(ship): D6');
}

const merge = (y, branch = 'lane/D6') => git(y.repo, 'merge', '-q', '--no-ff', '-m', 'the merge', branch);

/** Lane 6's worktree, its ship commit merged into main here. */
function shipped(y) {
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  shipCommit(y.wt);
  merge(y);
}

const remove = (repo, env) => slipway(repo, ['worktree', 'remove', 'D6'], { env });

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
    shipped(y);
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
  shipCommit(y.wt);
  git(y.wt, 'push', '-q', 'origin', 'HEAD:main'); // merged on origin, and this checkout's config still names none
  const r = remove(y.repo);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(y.ran(), ['teardown shop-D6 d6 lane/D6 lane.teardown']);
});

test("a caller whose config is the one to obey runs neither command of the lane's own", (t) => {
  const y = yard(t, { start: tells('start'), teardown: tells('teardown') });
  const config = loadConfig(y.repo);
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  configure(y.wt, { start: tells('mine'), teardown: tells('mine') });
  const head = shipCommit(y.wt);
  merge(y);
  assert.equal(startLane(y.repo, config, 'D6', { obey: true }), 0);
  removeWorktree(y.repo, config, 'D6', { head, obey: true });
  assert.deepEqual(y.ran(), ['start shop-D6 d6 lane/D6 lane.start', 'teardown shop-D6 d6 lane/D6 lane.teardown']);
  assert.equal(existsSync(y.wt), false);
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
  refused('a lane just made', /D6 is not shipped, as its plan on main has it/);
  commit(y.wt, 'the lane');
  merge(y);
  refused('a lane merged before its ship', /D6 is not shipped, as its plan on main has it/);
  shipCommit(y.wt);
  refused('a commit that did not merge', /lane\/D6 has commits that did not merge into main;/);
  refused('the same from the worktree', /lane\/D6 has commits that did not merge into main;/, y.wt);
  // git's own `branch -d` lets a pushed branch go, merged or not.
  origin(y);
  git(y.wt, 'push', '-q', '-u', 'origin', 'lane/D6');
  refused('a pushed commit that did not merge', /lane\/D6 has commits that did not merge into main;/);
  merge(y);
  git(y.repo, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(y.wt, 'notes.txt'), 'mine\n');
  refused('an untracked file', /shop-D6 has changes that are not committed: notes\.txt;/);
  git(y.wt, 'add', '-A');
  refused('a staged file', /has changes that are not committed: notes\.txt;/);
  git(y.wt, 'rm', '-q', '-f', 'notes.txt');
  // Commits made in the worktree and not on the lane's branch, which is merged.
  const head = git(y.wt, 'rev-parse', 'HEAD');
  const elsewhere = (why, message) => {
    refused(why, message);
    assert.throws(() => removeWorktree(y.repo, loadConfig(y.repo), 'D6', { head }), message);
    kept(y, `${why}, told what merged`);
  };
  git(y.wt, 'checkout', '-q', '--detach');
  commit(y.wt, 'on no branch');
  elsewhere('a detached worktree', /shop-D6 is a worktree on no branch, not lane\/D6; nothing was removed/);
  git(y.wt, 'checkout', '-q', '-b', 'other');
  elsewhere('a worktree on another branch', /shop-D6 is a worktree on other, not lane\/D6; nothing was removed/);
  git(y.wt, 'checkout', '-q', 'lane/D6');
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
  merge(y);
  git(y.repo, 'push', '-q', 'origin', 'main');
  refused('a submodule', /shop-D6 has submodules, and git removes no worktree that has them;/);
});

test("worktree remove refuses when origin's copy of the lane cannot be read", (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  origin(y);
  shipped(y);
  git(y.repo, 'push', '-q', 'origin', 'main');
  // Origin answers the pull that comes first, and nothing after it.
  const once = y.beside('once.mjs');
  const asked = y.beside('asked');
  writeFileSync(
    once,
    `import { existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
if (existsSync(${JSON.stringify(asked)})) process.exit(1);
writeFileSync(${JSON.stringify(asked)}, '');
process.exitCode = spawnSync('git', ['upload-pack', ...process.argv.slice(2)], { stdio: 'inherit' }).status;
`,
  );
  git(y.repo, 'config', 'remote.origin.uploadpack', `node "${once.replaceAll('\\', '/')}"`);
  const message = /what origin has of lane\/D6 cannot be read: git ls-remote: .*; nothing was removed/s;
  assert.match(remove(y.repo).stderr, message);
  kept(y, 'origin not read');
  rmSync(asked);
  assert.throws(() => removeWorktree(y.repo, loadConfig(y.repo), 'D6', { head: git(y.wt, 'rev-parse', 'HEAD') }), message);
  kept(y, 'origin not read, told what merged');
});

test('a commit that comes while the teardown runs is kept, here and on origin', (t) => {
  const y = yard(t, { teardown: 'node ../down.mjs' });
  origin(y);
  shipped(y);
  git(y.repo, 'push', '-q', 'origin', 'main', 'lane/D6');
  const during = (...args) => writeFileSync(y.beside('down.mjs'), `import { execFileSync } from 'node:child_process';\nexecFileSync('git', ${JSON.stringify(args)});\n`);
  during('commit', '-q', '--allow-empty', '-m', 'late');
  let r = remove(y.repo);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stderr, /lane\.teardown has run, and the worktree and the branch are kept: lane\/D6 has commits that did not merge into main/);
  assert.equal(git(y.wt, 'log', '-1', '--format=%s'), 'late');
  const late = git(y.wt, 'rev-parse', 'HEAD');
  git(y.wt, 'reset', '-q', '--hard', 'HEAD~1');
  during('push', '-q', 'origin', `${late}:refs/heads/lane/D6`);
  r = remove(y.repo);
  assert.match(r.stderr, /are kept: origin\/lane\/D6 has commits that did not merge into main/);
  assert.equal(git(y.repo, 'ls-remote', 'origin', 'refs/heads/lane/D6').split('\t')[0], late);
  assert.ok(existsSync(path.join(y.wt, 'slipway.config.json')));
  assert.notEqual(git(y.repo, 'branch', '--list', 'lane/D6'), '');
});

test("a teardown is refused where the branch's name is another lane's", (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  git(y.repo, 'worktree', 'add', '-q', '-b', 'lane/D7', y.wt);
  shipCommit(y.wt, 'lane/D7');
  merge(y, 'lane/D7');
  const r = remove(y.repo);
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.stderr, /D6 is on lane\/D7, which lane\.branch reads as D7, so lane\.teardown would remove what is D7's; nothing was removed/);
  assert.deepEqual(y.ran(), []);
  assert.ok(existsSync(path.join(y.wt, 'slipway.config.json')));
});

test('a squashed lane goes on the commit the forge merged, and a later commit is kept', (t) => {
  const y = yard(t, { teardown: tells('teardown') }, { merge: 'squash', forge: 'github' });
  origin(y);
  const fake = y.beside('gh.mjs');
  const pr = y.beside('pr.json');
  writeFileSync(fake, `import { readFileSync } from 'node:fs';\nif (process.argv.slice(2, 5).join(' ') !== 'pr view lane/D6') process.exit(1);\nprocess.stdout.write(readFileSync(${JSON.stringify(pr)}, 'utf8'));\n`);
  const env = { SLIPWAY_GH: fake };
  const refused = (why, message) => {
    const r = remove(y.repo, env);
    assert.equal(r.code, 1, `${why}: ${r.stdout}`);
    assert.match(r.stderr, message);
    assert.match(r.stderr, /nothing was removed/);
    kept(y, why);
  };
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  const head = shipCommit(y.wt);
  git(y.wt, 'push', '-q', 'origin', 'lane/D6');
  refused('a forge that cannot be read', /lane\/D6 has commits that are not on main, and the forge does not say that it merged them: gh pr view/);
  writeFileSync(pr, JSON.stringify({ state: 'OPEN', headRefOid: head, mergeCommit: null, url: 'u' }));
  refused('an open pull request', /lane\/D6 has commits that did not merge into main;/);
  git(y.repo, 'merge', '-q', '--squash', 'lane/D6');
  const squash = commit(y.repo, 'D6, squashed');
  git(y.repo, 'push', '-q', 'origin', 'main');
  writeFileSync(pr, JSON.stringify({ state: 'MERGED', headRefOid: head, mergeCommit: { oid: squash }, url: 'u' }));
  // After the squash: a commit here alone, then on both sides, then on origin alone.
  const last = commit(y.wt, 'after the squash');
  refused('a commit only here', /: lane\/D6 has commits that did not merge into main;/);
  git(y.wt, 'push', '-q', 'origin', 'lane/D6');
  refused('a commit on both sides', /: lane\/D6 has commits that did not merge into main;/);
  git(y.wt, 'reset', '-q', '--hard', head);
  refused('a commit on origin alone', /: origin\/lane\/D6 has commits that did not merge into main;/);
  assert.equal(git(y.repo, 'ls-remote', 'origin', 'refs/heads/lane/D6').split('\t')[0], last);
  git(y.repo, 'push', '-q', 'origin', '--delete', 'lane/D6'); // as a forge does after the merge
  const r = remove(y.repo, env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(y.ran().length, 1);
  assert.equal(existsSync(y.wt), false);
  assert.equal(git(y.repo, 'branch', '--list', 'lane/D6'), '');
});

test('under forge none a squash by hand proves nothing, and the lane is kept', (t) => {
  const y = yard(t, { teardown: tells('teardown') }, { merge: 'squash' });
  assert.equal(slipway(y.repo, ['worktree', 'D6']).code, 0);
  shipCommit(y.wt);
  git(y.repo, 'merge', '-q', '--squash', 'lane/D6');
  commit(y.repo, 'D6, squashed');
  assert.match(remove(y.repo).stderr, /lane\/D6 has commits that did not merge into main; nothing was removed/);
  kept(y, 'squashed by hand');
});

test('a teardown that fails removes nothing, and the next remove goes on', (t) => {
  const y = yard(t, { teardown: tells('teardown') });
  origin(y);
  shipped(y);
  git(y.repo, 'push', '-q', 'origin', 'main', 'lane/D6');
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
