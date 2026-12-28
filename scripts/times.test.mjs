// The log of runs, the last green gate, and a lane's times (§3.3, §14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { duration, readRuns, runsPath } from './times.mjs';
import { BIN, git, slipway, tempRepo } from './testing.mjs';

// gate.mjs says that it ran, leaves the file GATE_LEAVES names, and exits with GATE_EXIT.
const GATE = `import { writeFileSync } from 'node:fs';
console.log('RAN');
if (process.env.GATE_LEAVES) writeFileSync(process.env.GATE_LEAVES, 'x');
process.exit(Number(process.env.GATE_EXIT ?? 0));
`;

/** A repository with its config and gate.mjs committed. */
function setup(t, commands = {}) {
  const repo = tempRepo(t);
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify({ version: 1, tagPrefix: 'x', commands: { check: 'node gate.mjs', 'step-check': 'node gate.mjs', gate: 'node gate.mjs', ...commands } }));
  writeFileSync(path.join(repo, 'gate.mjs'), GATE);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  return repo;
}
/** An empty commit; returns its hash. */
function commit(repo, message) {
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** Commit a plan for D4 that a ship has marked shipped. */
function plan(repo, autonomy, branch = 'lane/D4') {
  mkdirSync(path.join(repo, 'docs', 'plan'), { recursive: true });
  writeFileSync(path.join(repo, 'docs', 'plan', 'D4.md'), `# D4. Refunds\n\n- Status: shipped\n- Autonomy: ${autonomy}\n- Branch: \`${branch}\`\n\n## Steps\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', `plan: ${autonomy}`);
}
/** setup's repository on lane D4, whose ship the operator watches. */
function lane(t, commands) {
  const repo = setup(t, commands);
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  plan(repo, 'to-ready');
  return repo;
}
const lastGreen = (repo) => slipway(repo, ['run', '--last-green', 'gate']);

test('run --last-green gate finds only a green gate of this commit on a clean tree', (t) => {
  const repo = lane(t);
  const stray = path.join(repo, 'stray.txt');
  const gate = (env = {}, ...args) => slipway(repo, ['run', 'gate', ...args], { env });
  const none = (why) => {
    const r = slipway(repo, ['run', '--last-green', 'gate']);
    assert.equal(r.code, 1, r.stdout);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, why);
  };
  const green = () => {
    const r = slipway(repo, ['run', '--last-green', 'gate']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^slipway run gate was green on ${git(repo, 'rev-parse', 'HEAD')}, started at \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z, in \\d+ s\\n$`), 'it says so, and runs nothing');
  };
  const noRun = /no whole run of gate on [0-9a-f]{12} with a clean tree is logged here/;
  none(noRun);
  assert.equal(slipway(repo, ['run', 'check']).code, 0);
  none(noRun);
  assert.equal(gate({}, 'one.test').code, 0);
  none(noRun);
  writeFileSync(stray, 'x');
  assert.equal(gate().code, 0);
  none(/the tree holds changes that are not in [0-9a-f]{12}/);
  rmSync(stray);
  none(noRun);
  assert.equal(gate({ GATE_LEAVES: 'stray.txt' }).code, 0);
  rmSync(stray);
  none(noRun);

  assert.equal(gate().code, 0);
  green();
  writeFileSync(stray, 'x');
  none(/the tree holds changes/);
  // A red run on other files says nothing about this commit; nor does a red one of a part.
  assert.equal(gate({ GATE_EXIT: '1' }).code, 1);
  rmSync(stray);
  assert.equal(gate({ GATE_EXIT: '1' }, 'one.test').code, 1);
  green();
  // One of the whole gate on this commit takes the green one's word away, whatever it leaves behind.
  assert.equal(gate({ GATE_EXIT: '3', GATE_LEAVES: 'stray.txt' }).code, 3);
  rmSync(stray);
  none(/the last gate on [0-9a-f]{12}, at \S+, ended with exit code 3/);
  assert.equal(gate().code, 0);
  green();

  const before = git(repo, 'rev-parse', 'HEAD');
  commit(repo, 'the same files, another commit');
  none(noRun);
  git(repo, 'reset', '-q', '--hard', before);
  green();
  for (const args of [[], ['check'], ['gate', 'one.test']]) assert.equal(slipway(repo, ['run', '--last-green', ...args]).code, 2, args.join(' '));
});

test('a gate that moves the commit under it is not a green gate of either', (t) => {
  const repo = lane(t, { gate: 'git commit -q --allow-empty -m moved' });
  assert.equal(slipway(repo, ['run', 'gate']).code, 0);
  assert.match(lastGreen(repo).stderr, /no whole run of gate/);
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  assert.match(lastGreen(repo).stderr, /no whole run of gate/);
});

test('run --last-green gate refuses where a session nobody watched may have made the commit', (t) => {
  const repo = lane(t);
  const gate = () => assert.equal(slipway(repo, ['run', 'gate']).code, 0);
  const refused = (why) => {
    const r = lastGreen(repo);
    assert.equal(r.code, 1, r.stdout);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, why);
  };
  gate();
  assert.equal(lastGreen(repo).code, 0);
  // Off its branch, no plan says whose commit it is.
  git(repo, 'checkout', '-q', '--detach');
  refused(/no branch is checked out/);
  git(repo, 'checkout', '-q', '-b', 'claude/refunds');
  refused(/no plan is of the branch claude\/refunds/);
  // A plan names the branch that the pattern does not match, also once it is shipped.
  plan(repo, 'to-ready', 'claude/refunds');
  gate();
  assert.equal(lastGreen(repo).code, 0);
  plan(repo, 'to-merge', 'claude/refunds');
  gate();
  refused(/D4's plan is to-merge, so a session nobody watched/);
  plan(repo, 'of its own', 'claude/refunds');
  refused(/the Autonomy: line of D4's plan cannot be read/);
  // That session could lower the line in the commit it makes.
  plan(repo, 'off', 'claude/refunds');
  gate();
  refused(/D4's plan was to-merge/);
});

test('a file git was told not to look at leaves no tree clean', (t) => {
  const repo = lane(t);
  const file = path.join(repo, 'gate.mjs');
  const gate = () => assert.equal(slipway(repo, ['run', 'gate']).code, 0);
  for (const kind of ['assume-unchanged', 'skip-worktree']) {
    commit(repo, kind);
    git(repo, 'update-index', `--${kind}`, 'gate.mjs');
    writeFileSync(file, `${GATE}// edited\n`);
    assert.equal(git(repo, 'status', '--porcelain'), '', 'git shows nothing');
    gate();
    assert.equal(readRuns(repo).at(-1).clean, false);
    writeFileSync(file, GATE);
    git(repo, 'update-index', `--no-${kind}`, 'gate.mjs');
    assert.match(lastGreen(repo).stderr, /no whole run of gate/, 'the gate ran over a hidden edit');
    gate();
    assert.equal(lastGreen(repo).code, 0);
    git(repo, 'update-index', `--${kind}`, 'gate.mjs');
    assert.match(lastGreen(repo).stderr, /files git was told not to look at/, 'one may be hidden now');
    git(repo, 'update-index', `--no-${kind}`, 'gate.mjs');
  }
});

test('the log keeps arguments without the secrets that can be told, in a file of the owner alone', (t) => {
  const repo = setup(t);
  const args = ['one.test', '--token=abc', '--api-key=k', '--author=me', 'https://me:pass@example.invalid/x', 'x-hunter22'];
  assert.equal(slipway(repo, ['run', 'check', ...args], { env: { DB_PASSWORD: 'hunter22' } }).code, 0);
  assert.deepEqual(readRuns(repo)[0].args, ['one.test', '--token=***', '--api-key=***', '--author=me', 'https://***@example.invalid/x', 'x-***']);
  if (process.platform !== 'win32') assert.equal(statSync(runsPath(repo)).mode & 0o777, 0o600);
});

test('a line slipway run cannot have written is no run, and no text of it is printed', (t) => {
  const repo = setup(t);
  assert.equal(slipway(repo, ['run', 'check']).code, 0);
  const [real] = readRuns(repo);
  const forged = [{ name: 'check\n```\n@everyone' }, { name: 'Check' }, { at: 'now\n```' }, { at: 5 }, { ms: -1 }, { waited: -1 }, { ms: '1' }, { args: 'x' }, { code: '```' }];
  appendFileSync(runsPath(repo), forged.map((f) => `${JSON.stringify({ ...real, lane: 4, ...f })}\n`).join(''));
  assert.deepEqual(readRuns(repo), [real]);
  const r = slipway(repo, ['report', 'D4', '--times']);
  assert.match(r.stdout, /^total: 0 runs, 0 s$/m);
  assert.doesNotMatch(r.stdout, /```/);
});

test('report --times totals the runs of each step of a lane', (t) => {
  const repo = setup(t);
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  const opened = commit(repo, 'docs(plan): open D4');
  const one = commit(repo, 'feat(api): D4.1 the ledger\n\nBuilt: x\nTime: 23:50–00:20 UTC');
  const found = commit(repo, 'fix(api): D4.1 review findings\n\nTime: 09:00–09:05 UTC');
  const merge = commit(repo, "Merge branch 'main' into lane/D4");
  const two = commit(repo, 'feat(web)!: D4.2 the page');
  // Neither is a commit of one of D4's steps.
  commit(repo, 'fix(api): D41.2 of another lane, after D4.1 there');
  const last = commit(repo, 'chore(ship): D4 — Refunds');
  const run = (on, name, ms, more = {}) => ({ at: '2026-01-01T00:00:00.000Z', lane: 4, branch: 'lane/D4', name, args: [], commit: on, waited: 0, ms, code: 0, skipped: false, ...more });
  const lines = [
    run(opened, 'check', 61_000),
    run(opened, 'check', 59_000, { code: 1, args: ['one.test'] }),
    run(opened, 'step-check', 200_000, { waited: 90_000 }),
    run(opened, 'step-check', 0, { skipped: true }),
    run(one, 'step-check', 30_000),
    run(found, 'step-check', 5_000),
    run(last, 'gate', 400_000),
    // The gate ran this one, so its time is in the gate's.
    run(last, 'check', 100_000, { within: 'gate' }),
    run(opened, 'check', 999_000, { lane: 5, branch: 'lane/D5' }),
  ];
  mkdirSync(path.dirname(runsPath(repo)), { recursive: true });
  writeFileSync(runsPath(repo), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n{"cut short`);
  const want = [
    'D4 — what its commands took, as logged on this machine',
    '',
    `D4.1 the ledger (${one.slice(0, 12)}), built in 30 min`,
    '  check       2 runs, 2 min 0 s',
    '  step-check  2 runs (1 skipped), 3 min 20 s, and waited 1 min 30 s for the lock',
    '',
    `D4.1 review findings (${found.slice(0, 12)}), built in 5 min`,
    '  step-check  1 run, 30 s',
    '',
    `D4.2 the page (${two.slice(0, 12)})`,
    '  no run logged',
    '',
    'other commits, and what is not committed yet',
    '  step-check  1 run, 5 s',
    '  gate        1 run, 6 min 40 s',
    '',
    'total: 7 runs, 12 min 35 s, and waited 1 min 30 s for the lock',
    'building time: 35 min, by the Time: lines of 2 commits',
    '',
  ];
  let r = slipway(repo, ['report', '--times']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n'), want);

  // The next run's line is whole, though the one before it was cut short. It ran on the merge, before D4.2.
  git(repo, 'checkout', '-q', '-B', 'lane/D4', merge);
  assert.equal(slipway(repo, ['run', 'check']).code, 0);
  assert.equal(readRuns(repo).length, lines.length + 1);
  git(repo, 'reset', '-q', '--hard', last);
  r = slipway(repo, ['report', 'D4', '--times']);
  assert.match(r.stdout, /^D4\.2 the page \([0-9a-f]{12}\)\n {2}check {7}1 run, \d+ s$/m);

  for (const args of [['D4.1', '--times'], ['--times', '--step', '1'], ['--times', '--check']]) assert.equal(slipway(repo, ['report', ...args]).code, 2, args.join(' '));
});

test("the log outlives the lane's worktree", (t) => {
  const repo = setup(t);
  const dir = path.join(path.dirname(repo), 'repo-D4');
  git(repo, 'worktree', 'add', '-q', '-b', 'lane/D4', dir);
  assert.equal(slipway(dir, ['run', 'check']).code, 0);
  assert.equal(slipway(dir, ['run', 'gate']).code, 0);
  commit(dir, 'feat(api): D4.1 the ledger\n\nTime: 10:00–10:12 UTC');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'D4', 'lane/D4');
  git(repo, 'worktree', 'remove', '--force', dir);
  git(repo, 'branch', '-q', '-D', 'lane/D4');
  assert.equal(existsSync(dir), false);
  const r = slipway(repo, ['report', 'D4', '--times']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^D4\.1 the ledger \([0-9a-f]{12}\), built in 12 min\n {2}check {2}1 run, \d+ s\n {2}gate {3}1 run, \d+ s$/m);
  assert.match(r.stdout, /^total: 2 runs, /m);
});

test("a run another run started is logged with that one's name", (t) => {
  const repo = setup(t, { gate: `node "${BIN}" run check` });
  assert.equal(slipway(repo, ['run', 'gate']).code, 0);
  assert.deepEqual(readRuns(repo).map((e) => [e.name, e.within]), [['check', 'gate'], ['gate', undefined]]);
  // A line that is JSON and no run is skipped too.
  appendFileSync(runsPath(repo), 'null\n{"name":"check"}\n');
  assert.equal(readRuns(repo).length, 2);
});

test('a duration is told in seconds under a minute, else in minutes and seconds', () => {
  assert.deepEqual([0, 499, 59_400, 59_600, 119_600, 3_725_000].map(duration), ['0 s', '0 s', '59 s', '1 min 0 s', '2 min 0 s', '62 min 5 s']);
});
