// The step check's base and changed paths (§3.3, §14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquire } from './lock.mjs';
import { BIN, git, slipway, tempRepo } from './testing.mjs';

// changed.mjs prints the command it runs as, its arguments and the changed paths, then exits with STEP_EXIT.
const CHANGED = `import { readFileSync } from 'node:fs';
console.log(['RAN', process.env.SLIPWAY_COMMAND, ...process.argv.slice(2)].join(' '));
const file = process.env.SLIPWAY_CHANGED_PATHS;
const paths = file ? readFileSync(file, 'utf8').split('\\n').filter(Boolean) : [];
console.log('CHANGED ' + JSON.stringify(paths.sort()));
process.exit(Number(process.env.STEP_EXIT ?? 0));
`;

function lane(t, commands = {}) {
  const origin = tempRepo(t, 'origin');
  writeFileSync(path.join(origin, 'slipway.config.json'), JSON.stringify({ version: 1, tagPrefix: 'x', commands: { check: 'c', 'step-check': 'node changed.mjs', gate: 'g', ...commands } }));
  writeFileSync(path.join(origin, 'changed.mjs'), CHANGED);
  writeFileSync(path.join(origin, '.gitignore'), 'build/\n');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-q', '-m', 'base');
  const repo = path.join(path.dirname(origin), 'clone');
  execFileSync('git', ['clone', '-q', origin, repo]);
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Slipway test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'checkout', '-q', '-b', 'lane/D1');
  return repo;
}
const run = (repo, args = [], env = {}) => {
  const r = slipway(repo, ['run', 'step-check', ...args], { env });
  const changed = JSON.parse(/^CHANGED (.*)$/m.exec(r.stdout)?.[1] ?? 'null');
  const why = /^slipway: step-check against (.*)$/m.exec(r.stderr)?.[1];
  return { ...r, changed, why };
};
const write = (repo, p, text = 'x\n') => writeFileSync(path.join(repo, p), text);

test('with no green run, the base is the merge base with the remote default branch; untracked in, ignored out', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'a');
  write(repo, 'untracked.txt');
  mkdirSync(path.join(repo, 'build'));
  write(repo, 'build/out.txt');
  const r = run(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.why, /^the merge base with origin\/main \([0-9a-f]{12}\)/);
  assert.deepEqual(r.changed, ['a.txt', 'untracked.txt']);
});

test('a green run is recorded; the next runs against it, and a red run records nothing', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  assert.equal(run(repo).code, 0);
  write(repo, 'b.txt');
  let r = run(repo, [], { STEP_EXIT: '1' });
  assert.equal(r.code, 1);
  assert.match(r.why, /^the tree proved green at /);
  assert.deepEqual(r.changed, ['b.txt']);
  write(repo, 'c.txt');
  r = run(repo);
  assert.deepEqual(r.changed, ['b.txt', 'c.txt'], 'the red run moved nothing');
  r = run(repo, ['--base', 'HEAD']);
  assert.deepEqual(r.changed, ['a.txt', 'b.txt', 'c.txt']);
  r = run(repo);
  assert.match(r.why, /; 0 changed paths, /);
});

/** The commands changed.mjs ran as, with their arguments. */
const ran = (r) => [...r.stdout.matchAll(/^RAN (.*)$/gm)].map((m) => m[1].trim());

test('a step check with nothing changed runs nothing and says what proved it', (t) => {
  const repo = lane(t);
  // No green run is recorded yet, so a lane with no change of its own is not proved.
  assert.deepEqual(ran(run(repo)), ['step-check']);
  write(repo, 'a.txt');
  assert.deepEqual(ran(run(repo)), ['step-check']);
  const said = /^slipway: step-check against the tree proved green at \d{4}-\d\d-\d\dT[\d:.]+Z on [0-9a-f]{12} by slipway run step-check; 0 changed paths, so nothing runs\n$/;
  // STEP_EXIT would fail the command, were it run.
  let r = run(repo, [], { STEP_EXIT: '1' });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, said);
  // The commit of the same files is the same tree.
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'a');
  r = run(repo);
  assert.deepEqual(ran(r), []);
  assert.match(r.stderr, said);
  write(repo, 'a.txt', 'y\n');
  assert.deepEqual(run(repo).changed, ['a.txt']);
});

test('a step check with extra arguments records nothing', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  assert.deepEqual(ran(run(repo, ['one.test'])), ['step-check one.test']);
  let r = run(repo);
  assert.match(r.why, /^the merge base with origin\/main/);
  assert.deepEqual(r.changed, ['a.txt']);
  write(repo, 'b.txt');
  assert.equal(run(repo, ['one.test']).code, 0);
  r = run(repo);
  assert.deepEqual(r.changed, ['b.txt'], 'the record is still the whole run before it');
  // On a proved tree too, the argument reaches the command.
  assert.deepEqual(ran(run(repo, ['one.test'])), ['step-check one.test']);
});

test('a step check with --base records nothing', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  assert.deepEqual(ran(run(repo, ['--base', 'HEAD'])), ['step-check']);
  let r = run(repo);
  assert.match(r.why, /^the merge base with origin\/main/);
  assert.deepEqual(r.changed, ['a.txt']);
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'a');
  r = run(repo, ['--base', 'HEAD']);
  assert.deepEqual(ran(r), ['step-check'], 'it runs on a proved tree with nothing changed');
  assert.deepEqual(r.changed, []);
});

test('a green check counts for the step check when both are one command', (t) => {
  const repo = lane(t, { check: 'node changed.mjs' });
  write(repo, 'a.txt');
  assert.equal(slipway(repo, ['run', 'check'], { env: { STEP_EXIT: '1' } }).code, 1);
  assert.equal(slipway(repo, ['run', 'check', 'one.test']).code, 0);
  assert.deepEqual(run(repo, [], { STEP_EXIT: '1' }).changed, ['a.txt'], 'neither a red check nor one with an argument counts');
  assert.equal(slipway(repo, ['run', 'check']).code, 0);
  const r = run(repo);
  assert.equal(r.code, 0);
  assert.deepEqual(ran(r), []);
  assert.match(r.why, /^the tree proved green at \S+ on [0-9a-f]{12} by slipway run check; 0 changed paths, so nothing runs$/);
  write(repo, 'b.txt');
  assert.deepEqual(run(repo).changed, ['b.txt']);
});

test('a green check of another command does not count for the step check', (t) => {
  const repo = lane(t, { check: 'node changed.mjs fast', gate: 'node changed.mjs' });
  write(repo, 'a.txt');
  assert.equal(slipway(repo, ['run', 'check']).code, 0);
  assert.equal(slipway(repo, ['run', 'gate']).code, 0);
  const r = run(repo);
  assert.match(r.why, /^the merge base with origin\/main/);
  assert.deepEqual(r.changed, ['a.txt']);
});

test('check and gate always run', (t) => {
  const repo = lane(t, { check: 'node changed.mjs', gate: 'node changed.mjs' });
  write(repo, 'a.txt');
  assert.equal(run(repo).code, 0);
  assert.deepEqual(ran(run(repo)), [], 'the tree is proved');
  for (const name of ['check', 'gate', 'check', 'gate']) assert.deepEqual(ran(slipway(repo, ['run', name])), [name]);
});

test('a red run on the recorded tree takes its record away, and the next step check runs', (t) => {
  const repo = lane(t, { check: 'node changed.mjs' });
  const red = { env: { STEP_EXIT: '1' } };
  write(repo, 'a.txt');
  for (const args of [['check'], ['step-check', '--base', 'HEAD']]) {
    assert.equal(run(repo).code, 0);
    assert.deepEqual(ran(run(repo)), [], 'the tree is proved');
    assert.equal(slipway(repo, ['run', ...args], red).code, 1);
    const r = run(repo);
    assert.deepEqual(ran(r), ['step-check'], args.join(' '));
    assert.match(r.why, /^the merge base with origin\/main/);
  }
  // A red run on another tree says nothing about the recorded one.
  write(repo, 'b.txt');
  assert.equal(slipway(repo, ['run', 'check'], red).code, 1);
  assert.deepEqual(run(repo).changed, ['b.txt']);
});

test('a red check of another command leaves the record', (t) => {
  const repo = lane(t, { check: 'node changed.mjs fast' });
  assert.equal(run(repo).code, 0);
  assert.equal(slipway(repo, ['run', 'check'], { env: { STEP_EXIT: '1' } }).code, 1);
  assert.deepEqual(ran(run(repo)), []);
});

/** `slipway run <name>` that waits for the lock while `change` runs: { stdout, stderr } once it has ended green. */
async function changedInTheWait(t, repo, name, change) {
  const release = await acquire(repo, 'another run');
  t.after(release);
  const child = spawn(process.execPath, [BIN, 'run', name], { cwd: repo });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const ended = new Promise((resolve) => child.on('close', resolve));
  while (!stderr.includes('waiting for the lock')) {
    assert.equal(child.exitCode, null, stderr);
    await sleep(20);
  }
  change();
  release();
  assert.equal(await ended, 0, stderr);
  return { stdout, stderr };
}

test('a file changed while the lock is waited for is in the changed paths and in the recorded tree', { timeout: 60_000 }, async (t) => {
  const repo = lane(t, { check: 'node changed.mjs' });
  const configFile = path.join(repo, 'slipway.config.json');
  writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), locks: { tiers: ['check', 'step-check'] } }));
  git(repo, 'commit', '-q', '-am', 'locks');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  write(repo, 'a.txt');
  const r = await changedInTheWait(t, repo, 'step-check', () => write(repo, 'b.txt'));
  assert.match(r.stdout, /^CHANGED \["a\.txt","b\.txt"\]$/m);
  assert.deepEqual([...r.stderr.matchAll(/; (\d) changed paths?$/gm)].map((m) => m[1]), ['1', '2'], 'the new list is told');
  assert.deepEqual(ran(run(repo)), [], 'the tree the command saw is the one recorded');
  await changedInTheWait(t, repo, 'check', () => write(repo, 'c.txt'));
  assert.match(run(repo).why, /by slipway run check; 0 changed paths, so nothing runs$/);
});

test('a record that does not name its command is ignored: it may be of a run with arguments', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  assert.equal(run(repo).code, 0);
  const file = path.join(repo, '.git', 'slipway', 'proved.json');
  const { by, ...old } = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(by, 'step-check');
  writeFileSync(file, JSON.stringify(old));
  const r = run(repo);
  assert.match(r.why, /^the merge base with origin\/main/);
  assert.deepEqual(r.changed, ['a.txt']);
});

test('a change to documents alone runs docs-check where proof.documents names them', async (t) => {
  const repo = lane(t);
  const init = slipway(repo, ['init']);
  assert.equal(init.code, 0, init.stderr);
  const configFile = path.join(repo, 'slipway.config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  assert.equal(slipway(repo, ['digest']).code, 0);
  mkdirSync(path.join(repo, 'guide'));
  assert.equal(run(repo).code, 0);
  write(repo, 'docs/note.md');
  assert.deepEqual(run(repo).changed, ['docs/note.md'], 'nothing is a document by default');

  writeFileSync(configFile, JSON.stringify({ ...config, locks: { tiers: ['step-check'] }, proof: { documents: ['docs/**', 'guide'] } }));
  assert.deepEqual(run(repo).changed, ['slipway.config.json']);
  write(repo, 'docs/note.md', 'changed\n');
  write(repo, 'guide/start.md');
  // The lock is the command's: docs-check does not wait for it.
  const release = await acquire(repo, 'another run');
  t.after(release);
  let r = run(repo, [], { STEP_EXIT: '1', SLIPWAY_LOCK_TIMEOUT: '0' });
  release();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.why, /; 2 changed paths, all in proof\.documents, so slipway docs-check runs in place of the command$/);
  assert.deepEqual(ran(r), []);
  assert.match(r.stdout, /^docs-check: ok /);
  r = run(repo);
  assert.match(r.why, /by slipway run step-check; 0 changed paths, so nothing runs$/, 'a green docs-check records the tree');

  // A red one is the step check's, and records nothing.
  const ledger = readFileSync(path.join(repo, 'docs/plan/README.md'), 'utf8');
  write(repo, 'docs/plan/README.md', ledger.replace(/^Tags: .*$/m, ''));
  for (let i = 0; i < 2; i++) {
    r = run(repo);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /docs-check: 1 problem$/m);
  }
  write(repo, 'docs/plan/README.md', ledger);

  // An argument or --base asks for the command itself, and one path outside the list needs it.
  write(repo, 'docs/note.md', 'again\n');
  assert.deepEqual(ran(run(repo, ['one.test'])), ['step-check one.test']);
  assert.deepEqual(ran(run(repo, ['--base', 'HEAD'])), ['step-check']);
  write(repo, 'guide.mjs');
  r = run(repo);
  assert.deepEqual(ran(r), ['step-check']);
  assert.deepEqual(r.changed, ['docs/note.md', 'guide.mjs']);
});

/** A lane whose docs-check is green and whose config, on the default branch too, names docs/** as documents. */
function documentsLane(t, commands) {
  const repo = lane(t, commands);
  const init = slipway(repo, ['init']);
  assert.equal(init.code, 0, init.stderr);
  assert.equal(slipway(repo, ['digest']).code, 0);
  const configFile = path.join(repo, 'slipway.config.json');
  writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), locks: { tiers: ['step-check'] }, proof: { documents: ['docs/**'] } }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'documents');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
}

test('a red run on a tree that differs from the recorded one in documents alone takes the record away', (t) => {
  const repo = documentsLane(t, { check: 'node changed.mjs' });
  const red = { env: { STEP_EXIT: '1' } };
  for (const args of [['check'], ['step-check', '--base', 'HEAD']]) {
    write(repo, 'a.txt', `${args[0]}\n`);
    assert.deepEqual(ran(run(repo)), ['step-check'], 'the tree is proved by the command');
    write(repo, 'docs/note.md', `${args[0]}\n`);
    assert.equal(slipway(repo, ['run', ...args], red).code, 1);
    const r = run(repo);
    assert.deepEqual(ran(r), ['step-check'], args.join(' '));
    assert.match(r.why, /^the merge base with origin\/main/);
  }
});

test('a red docs-check leaves the record, and so does a red run where another path differs too', (t) => {
  const repo = documentsLane(t, { check: 'node changed.mjs' });
  const red = { env: { STEP_EXIT: '1' } };
  assert.deepEqual(ran(run(repo)), ['step-check']);
  const file = path.join(repo, '.git', 'slipway', 'proved.json');
  const record = readFileSync(file, 'utf8');

  const ledger = readFileSync(path.join(repo, 'docs/plan/README.md'), 'utf8');
  write(repo, 'docs/plan/README.md', ledger.replace(/^Tags: .*$/m, ''));
  let r = run(repo);
  assert.equal(r.code, 1);
  assert.deepEqual(ran(r), []);
  assert.match(r.stderr, /docs-check: 1 problem$/m);
  assert.equal(readFileSync(file, 'utf8'), record, 'a red docs-check');
  write(repo, 'docs/plan/README.md', ledger);

  write(repo, 'docs/note.md');
  write(repo, 'a.txt');
  for (const args of [['check'], ['step-check', '--base', 'HEAD'], ['step-check']]) {
    r = slipway(repo, ['run', ...args], red);
    assert.equal(r.code, 1);
    assert.deepEqual(ran(r), [args[0]]);
    assert.equal(readFileSync(file, 'utf8'), record, args.join(' '));
  }
});

test('docs-check stands in only for a tree already proved: with no record, or one a red run dropped, the command runs', { timeout: 60_000 }, async (t) => {
  const repo = documentsLane(t);

  // No run proved a tree here: a red command records nothing, so the next one is the command again, under its lock.
  write(repo, 'docs/note.md');
  let r = run(repo, [], { STEP_EXIT: '1' });
  assert.equal(r.code, 1);
  assert.match(r.why, /^the merge base with origin\/main .*; 1 changed path$/);
  assert.deepEqual(ran(r), ['step-check']);
  const waited = await changedInTheWait(t, repo, 'step-check', () => write(repo, 'docs/more.md'));
  assert.deepEqual(ran(waited), ['step-check']);
  assert.match(waited.stdout, /^CHANGED \["docs\/more\.md","docs\/note\.md"\]$/m);

  // That green one recorded the tree, so docs-check is enough for a further change to documents alone.
  write(repo, 'docs/note.md', 'changed\n');
  r = run(repo, [], { STEP_EXIT: '1' });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.why, /^the tree proved green at .*; 1 changed path, all in proof\.documents, so slipway docs-check runs in place of the command$/);
  assert.deepEqual(ran(r), []);

  // A red run on the recorded tree drops the record, and with it what docs-check could stand on.
  assert.equal(run(repo, ['--base', 'HEAD'], { STEP_EXIT: '1' }).code, 1);
  write(repo, 'docs/note.md', 'again\n');
  r = run(repo);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.why, /^the merge base with origin\/main .*; 2 changed paths$/);
  assert.deepEqual(ran(r), ['step-check']);
});

test('with proof.documents and no change at all, a tree no run proved here is still checked', (t) => {
  const repo = lane(t);
  const configFile = path.join(repo, 'slipway.config.json');
  writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), proof: { documents: ['**'] } }));
  git(repo, 'commit', '-q', '-am', 'documents');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const r = run(repo);
  assert.match(r.why, /^the merge base with origin\/main .*; 0 changed paths$/);
  assert.deepEqual(ran(r), ['step-check']);
});

test('a record on rewritten history is ignored, and --base overrides', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'a');
  assert.equal(run(repo).code, 0);
  git(repo, 'reset', '-q', '--hard', 'origin/main');
  write(repo, 'z.txt');
  let r = run(repo);
  assert.match(r.why, /^the merge base with origin\/main/);
  assert.deepEqual(r.changed, ['z.txt']);
  r = run(repo, ['--base', 'HEAD']);
  assert.equal(r.why, '--base HEAD; 1 changed path');
  assert.deepEqual(r.changed, ['z.txt']);
  assert.equal(slipway(repo, ['run', 'step-check', '--base', 'nope']).code, 2);
});

test('each worktree keeps its own record', (t) => {
  const repo = lane(t);
  write(repo, 'a.txt');
  assert.equal(run(repo).code, 0);
  const other = path.join(path.dirname(repo), 'clone-D2');
  git(repo, 'worktree', 'add', '-q', '-b', 'lane/D2', other, 'origin/main');
  write(other, 'q.txt');
  const r = run(other);
  assert.match(r.why, /^the merge base/);
  assert.deepEqual(r.changed, ['q.txt']);
  assert.ok(existsSync(path.join(repo, '.git', 'slipway', 'proved.json')));
  assert.ok(!readFileSync(path.join(repo, '.git', 'slipway', 'proved.json'), 'utf8').includes('q.txt'));
});

test('a green step check in a repository with no commit yet succeeds and records nothing', (t) => {
  const dir = path.join(path.dirname(tempRepo(t, 'x')), 'fresh');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  writeFileSync(path.join(dir, 'slipway.config.json'), JSON.stringify({ version: 1, tagPrefix: 'x', commands: { check: 'c', 'step-check': 'node changed.mjs', gate: 'g' } }));
  writeFileSync(path.join(dir, 'changed.mjs'), CHANGED);
  const r = run(dir);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.changed, ['changed.mjs', 'slipway.config.json']);
  assert.equal(existsSync(path.join(dir, '.git', 'slipway', 'proved.json')), false);
});
