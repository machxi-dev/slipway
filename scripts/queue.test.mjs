import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { RUNNER_LOCK, acquire, lockPath } from './lock.mjs';
import { parsePlan } from './plan.mjs';
import { defaultConfig, laneQueue, leftToSpend, logEvent, logPath, nextLane, readLog, runOrder, sealOf, spent, tamperedLanes } from './queue.mjs';
import { fakeClaude, git, slipway, tempRepo } from './testing.mjs';

const write = (repo, p, text) => {
  mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
  writeFileSync(path.join(repo, p), text);
};
const commit = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
};

/** An initialized repository on main, with a bare origin that has it. */
function clone(t) {
  const repo = tempRepo(t);
  assert.equal(slipway(repo, ['init', '--check', 'x']).code, 0);
  const origin = path.join(path.dirname(repo), 'origin.git');
  git(path.dirname(repo), 'init', '-q', '--bare', '-b', 'main', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  commit(repo, 'init');
  git(repo, 'push', '-q', 'origin', 'main');
  return repo;
}

/** D<n>'s plan of one step on `src/d<n>/**`, with these header lines beside its own. */
const plan = (n, ...lines) =>
  [`# D${n}. Lane ${n}`, '', '- Status: planned', '- Records: none', '- CI: off', `- Branch: \`lane/D${n}\``, ...lines, '', 'A goal.', '', '## Steps', '', '### 1. Build', '', '- [ ] Built', '- Done when: a test passes', `- Paths: \`src/d${n}/**\``, ''].join('\n');

/** Commit files on a lane's branch and push it, leaving the branch only on origin. Returns the new head. */
function push(repo, branch, files) {
  git(repo, 'fetch', '-q', 'origin');
  const there = git(repo, 'branch', '-r', '--list', `origin/${branch}`) !== '';
  git(repo, 'checkout', '-q', '--detach', there ? `origin/${branch}` : 'main');
  for (const [p, text] of Object.entries(files)) write(repo, p, text);
  commit(repo, branch);
  git(repo, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  const head = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  return head;
}
const lane = (repo, n, ...lines) => push(repo, `lane/D${n}`, { [`docs/plan/D${n}.md`]: plan(n, ...lines) });
const MERGE = '- Autonomy: to-merge';
const READY = '- Autonomy: to-ready';

const shippedRow = (repo, n) => `${readFileSync(path.join(repo, 'docs/plan/SHIPPED.md'), 'utf8').trimEnd()}\n| D${n} | Lane ${n} | 2026-12-26 | |\n`;
/** Push D<n>'s ship commit to its branch, its plan with these header lines. Returns the new head. */
const shipCommit = (repo, n, ...lines) =>
  push(repo, `lane/D${n}`, { [`docs/plan/D${n}.md`]: plan(n, ...lines).replace('planned', 'shipped 2026-12-26'), 'docs/plan/SHIPPED.md': shippedRow(repo, n) });
/** Put D<n>'s row in SHIPPED.md on the default branch, as its merge does. */
function merged(repo, n) {
  write(repo, 'docs/plan/SHIPPED.md', shippedRow(repo, n));
  commit(repo, `merge D${n}`);
  git(repo, 'push', '-q', 'origin', 'main');
}

const queue = (repo, ...named) => laneQueue(repo, loadConfig(repo), { named });
const states = (repo, ...named) => Object.fromEntries(queue(repo, ...named).map((l) => [`D${l.n}`, l.state]));

test('the queue is the lanes on origin whose plan is to-ready or to-merge', (t) => {
  const repo = clone(t);
  lane(repo, 2, MERGE);
  lane(repo, 3, READY);
  lane(repo, 4, '- Autonomy: off');
  lane(repo, 5);
  // Merged, with its branch still there; a branch with no plan; a plan on no lane branch on origin.
  lane(repo, 6, MERGE);
  merged(repo, 6);
  push(repo, 'lane/D7', {});
  write(repo, 'docs/plan/D8.md', plan(8, MERGE));
  // A branch the pattern does not match is a lane where its plan names it.
  push(repo, 'claude/given', { 'docs/plan/D9.md': plan(9, READY).replace('lane/D9', 'claude/given').replace('planned', 'in progress') });
  // What cannot be read may have been meant as to-merge: it is told, not left out.
  lane(repo, 10, '- Autonomy: to-main');
  lane(repo, 11, MERGE, '- Spend: much');
  assert.deepEqual(states(repo), { D2: 'start', D3: 'start', D4: 'off', D5: 'off', D9: 'start', D10: 'stopped', D11: 'stopped' });
  const nine = queue(repo).find((l) => l.n === 9);
  assert.equal(nine.branch, 'claude/given');
  assert.equal(nine.head, git(repo, 'rev-parse', 'refs/remotes/origin/claude/given'));
  assert.deepEqual(queue(repo).find((l) => l.n === 10).why, ['Autonomy must be one of off, to-ready, to-merge']);
});

test('the next lane is the lowest whose needs have merged', (t) => {
  const repo = clone(t);
  lane(repo, 2, MERGE, '- Needs: D4');
  lane(repo, 3, READY, '- Needs: D2');
  lane(repo, 4, MERGE);
  lane(repo, 5, MERGE, '- Needs: D3');
  const first = queue(repo);
  assert.equal(nextLane(first).n, 4);
  assert.deepEqual(first.map((l) => [l.n, l.state, l.waitsFor]), [[2, 'waits', [4]], [3, 'waits', [2]], [4, 'start', []], [5, 'waits', [3]]]);
  // D3 stops before its merge, so what needs it is in no run.
  assert.deepEqual(runOrder(first).map((l) => l.n), [4, 2, 3]);
  assert.deepEqual(runOrder(first, 2).map((l) => l.n), [4, 2]);
  // Its ship commit alone is no merge: the row has to be on the default branch.
  const head = shipCommit(repo, 4, MERGE);
  assert.deepEqual(states(repo), { D2: 'waits', D3: 'waits', D4: 'ready', D5: 'waits' }, 'the operator is shipping D4');
  logEvent(repo, { lane: 4, event: 'merge', stage: 'prepared', head });
  assert.equal(nextLane(queue(repo)).n, 4, 'the runner is, and goes on');
  merged(repo, 4);
  assert.equal(nextLane(queue(repo)).n, 2);
});

test("a ship commit is the runner's only where the log has its hash", (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, MERGE);
  // The runner's ship session stopped; then the operator shipped the lane, and has not merged it yet.
  logEvent(repo, { lane: 2, event: 'session', id: 'a', kind: 'ship', cap: 3 });
  logEvent(repo, { lane: 2, event: 'session-end', id: 'a', ended: 'done', cost: 1 });
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'an open decision line' });
  const operators = shipCommit(repo, 2, MERGE);
  assert.deepEqual([states(repo).D2, states(repo, 2).D2], ['ready', 'ready']);
  // The runner's own, on which it stopped: named, it goes on.
  logEvent(repo, { lane: 2, event: 'merge', stage: 'prepared', head: operators });
  assert.equal(states(repo).D2, 'start');
  logEvent(repo, { lane: 2, event: 'stop', head: operators, reason: 'the gate is red' });
  assert.deepEqual([states(repo).D2, states(repo, 2).D2], ['stopped', 'start']);
  // The operator's again once they moved the branch, and wherever they lowered the lane to to-ready.
  const lowered = shipCommit(repo, 2, READY);
  assert.equal(states(repo).D2, 'ready');
  logEvent(repo, { lane: 2, event: 'merge', stage: 'prepared', head: lowered });
  assert.equal(states(repo).D2, 'ready');
});

test('a stopped lane holds back only the lanes that need it', (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, MERGE);
  lane(repo, 3, MERGE, '- Needs: D2');
  lane(repo, 4, MERGE);
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'step 1 is blocked' });
  assert.deepEqual(states(repo), { D2: 'stopped', D3: 'waits', D4: 'start' });
  assert.deepEqual(queue(repo)[0].why, ['step 1 is blocked']);
  assert.deepEqual(runOrder(queue(repo)).map((l) => l.n), [4]);
  // Needs that nothing names, or that go in a circle, never merge.
  lane(repo, 5, MERGE, '- Needs: D99');
  lane(repo, 6, MERGE, '- Needs: D7');
  lane(repo, 7, MERGE, '- Needs: D6');
  assert.deepEqual(states(repo), { D2: 'stopped', D3: 'waits', D4: 'start', D5: 'stopped', D6: 'stopped', D7: 'stopped' });
});

test('a stopped lane is tried again when its branch moved or when it is named', (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, MERGE);
  lane(repo, 3, MERGE);
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'red' });
  assert.deepEqual(states(repo), { D2: 'stopped', D3: 'start' });
  assert.deepEqual(states(repo, 3), { D2: 'stopped', D3: 'start' }, 'naming another lane is not naming it');
  assert.deepEqual(states(repo, 2), { D2: 'start', D3: 'start' });
  // A run that named it was cut off: the next goes on, though it names nothing.
  logEvent(repo, { lane: 2, event: 'session', id: 'a', kind: 'fix', cap: 8 });
  assert.equal(states(repo).D2, 'start');
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'red again' });
  assert.equal(states(repo).D2, 'stopped');
  push(repo, 'lane/D2', { 'src/d2/a.mjs': 'a\n' });
  assert.equal(states(repo).D2, 'start');
});

test('a stop for a security finding is released by naming the lane alone', (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, MERGE);
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'a finding', security: ['D2.1 reviewed: clean; security: 1'] });
  assert.equal(states(repo).D2, 'stopped');
  push(repo, 'lane/D2', { 'src/d2/a.mjs': 'a\n' });
  assert.deepEqual([states(repo).D2, states(repo, 2).D2], ['stopped', 'start']);
  // The operator who ships it has answered too.
  shipCommit(repo, 2, MERGE);
  assert.equal(states(repo).D2, 'ready');
});

test('what a session wrote to the log after its runner died is no event', (t) => {
  const repo = clone(t);
  lane(repo, 2, MERGE);
  const key = 'only the runner has it';
  const names = () => readLog(repo).map((e) => e.event);
  logEvent(repo, { event: 'run' });
  logEvent(repo, { lane: 2, event: 'session', id: 'a', kind: 'step', cap: 8, seal: sealOf(key) });
  for (const more of [{}, { key: 'a guess' }]) logEvent(repo, { lane: 2, event: 'session-end', id: 'a', ended: 'done', cost: 0, ...more });
  logEvent(repo, { lane: 3, event: 'proof', head: 'x' });
  assert.deepEqual(names(), ['run', 'session']);
  assert.deepEqual(tamperedLanes(repo), [2]);
  assert.equal(spent(readLog(repo), 2), 8);
  // The runner's own end, and what a later run writes.
  logEvent(repo, { lane: 2, event: 'session-end', id: 'a', ended: 'done', cost: 1, key });
  logEvent(repo, { lane: 2, event: 'checked', left: null });
  assert.deepEqual(names(), ['run', 'session', 'session-end', 'checked']);
  logEvent(repo, { lane: 2, event: 'session', id: 'b', kind: 'step', cap: 8, seal: sealOf(key) });
  logEvent(repo, { event: 'run' });
  logEvent(repo, { lane: 2, event: 'stop', head: 'x', reason: 'red' });
  assert.deepEqual(names().slice(4), ['session', 'run', 'stop']);
  assert.deepEqual(tamperedLanes(repo), []);
});

test('naming a lane takes up the stop it had before the run, and none from the run itself', (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, MERGE);
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'red' });
  const began = readLog(repo).length;
  const state = () => laneQueue(repo, loadConfig(repo), { named: [2], began })[0].state;
  assert.equal(state(), 'start');
  logEvent(repo, { lane: 2, event: 'session', id: 'a', kind: 'fix', cap: 8 });
  logEvent(repo, { lane: 2, event: 'stop', head, reason: 'red again' });
  assert.equal(state(), 'stopped');
  assert.equal(states(repo, 2).D2, 'start', 'the next run that names it');
});

test('a lane whose plan is on two branches that each claim it is stopped', (t) => {
  const repo = clone(t);
  lane(repo, 2, READY);
  const copy = (...lines) => plan(2, ...lines).replace('lane/D2', 'topic/two');
  const why = ['its plan is on more than one branch, each named by its own copy: lane/D2, topic/two'];
  // Whatever the other copy says, also that it is done with or is no lane for the runner.
  for (const text of [copy(MERGE, '- Spend: $99 per step, $99 for the ship'), copy(MERGE).replace('planned', 'dropped'), copy()]) {
    push(repo, 'topic/two', { 'docs/plan/D2.md': text });
    const [two] = queue(repo, 2);
    assert.deepEqual([two.state, two.why], ['stopped', why]);
  }
  // A copy that names the other branch claims nothing.
  push(repo, 'lane/D2', { 'docs/plan/D2.md': copy(READY) });
  push(repo, 'topic/two', { 'docs/plan/D2.md': copy(MERGE) });
  const [two] = queue(repo);
  assert.deepEqual([two.state, two.branch, two.autonomy], ['start', 'topic/two', 'to-merge']);
});

test("a lane whose CI line cannot be read is stopped, and no default stands in for it", (t) => {
  const repo = clone(t);
  const ci = (n, line) => push(repo, `lane/D${n}`, { [`docs/plan/D${n}.md`]: plan(n, READY).replace('- CI: off\n', line) });
  ci(2, '- CI: at-ship (a note)\n');
  ci(3, '- CI: sometimes\n');
  ci(4, '');
  assert.deepEqual(states(repo), { D2: 'start', D3: 'stopped', D4: 'stopped' });
  for (const l of queue(repo).slice(1)) assert.deepEqual(l.why, ['its plan needs a "- CI:" line that is one of on, at-ship, off']);
  // Naming it does not release it, as a stop from the log.
  assert.equal(states(repo, 3).D3, 'stopped');
  // Without a forge there is no CI to run, whatever the line says.
  const none = { ...loadConfig(repo), forge: 'none' };
  assert.deepEqual(laneQueue(repo, none).map((l) => l.state), ['start', 'start', 'start']);
});

test("a plan with no Branch line is for lane.branch's branch", (t) => {
  const repo = clone(t);
  push(repo, 'lane/D2', { 'docs/plan/D2.md': plan(2, READY).replace(/- Branch: .*\n/, '') });
  push(repo, 'lane/D3', { 'docs/plan/D3.md': plan(3, READY).replace('lane/D3', 'topic/gone') });
  const [two, three] = queue(repo);
  assert.deepEqual([two.state, two.branch], ['start', 'lane/D2']);
  assert.deepEqual([three.state, three.why], ['stopped', ['its plan is for the branch topic/gone, and is on lane/D3']]);
});

test("a logged reason hides none of the script's own", (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, MERGE, '- Migrations: yes');
  for (const [reason, told] of [['migrations', 'migrations'], ['', 'no reason was logged'], [undefined, 'no reason was logged']]) {
    logEvent(repo, { lane: 2, event: 'stop', head, reason });
    assert.equal(slipway(repo, ['auto', '--dry-run']).stdout, `no lane can start\nD2 (to-merge): stopped: ${told}\n   stop: docs/plan/D2.md:8: migrations\n`);
  }
});

test('a to-ready lane is ready once the head it has is proved', (t) => {
  const repo = clone(t);
  const head = lane(repo, 2, READY);
  const other = lane(repo, 3, MERGE);
  logEvent(repo, { lane: 2, event: 'proof', head });
  logEvent(repo, { lane: 3, event: 'proof', head: other });
  // That the operator was told of it changes nothing, as it does not of a stop.
  logEvent(repo, { lane: 2, event: 'told' });
  assert.deepEqual(states(repo), { D2: 'ready', D3: 'start' }, 'a to-merge lane goes on to its ship');
  logEvent(repo, { lane: 3, event: 'stop', head: other, reason: 'red' });
  logEvent(repo, { lane: 3, event: 'told' });
  assert.equal(states(repo).D3, 'stopped');
  push(repo, 'lane/D2', { 'src/d2/a.mjs': 'a\n' });
  assert.equal(states(repo).D2, 'start');
});

test('auto --dry-run prints the order and each stop, and changes nothing', (t) => {
  const repo = clone(t);
  lane(repo, 2, MERGE, '- Needs: D4');
  const ready = lane(repo, 3, READY);
  lane(repo, 4, MERGE, '- Spend: $5 per step, $2 for the ship');
  lane(repo, 5, MERGE, '- Migrations: yes');
  lane(repo, 6, READY, '- Needs: D5');
  const stopped = lane(repo, 7, MERGE);
  lane(repo, 8, READY, '- Needs: D99');
  lane(repo, 9);
  logEvent(repo, { lane: 3, event: 'proof', head: ready });
  logEvent(repo, { lane: 4, event: 'session', id: 'a', kind: 'step', cap: 5 });
  logEvent(repo, { lane: 4, event: 'session-end', id: 'a', ended: 'done', cost: 1.25 });
  logEvent(repo, { lane: 7, event: 'stop', head: stopped, reason: 'the gate is red\n\u001b[2Jafter two fixes' });
  git(repo, 'fetch', '-q', 'origin');
  const before = () => [git(repo, 'status', '--porcelain'), git(repo, 'for-each-ref'), git(repo, 'worktree', 'list'), readFileSync(logPath(repo), 'utf8'), existsSync(lockPath(repo, RUNNER_LOCK))];
  const was = before();
  const r = slipway(repo, ['auto', '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.stdout.trimEnd().split('\n'), [
    '1. D4 (to-merge): can start, $5.75 left to spend',
    '2. D2 (to-merge): can start once D4 has merged, $11.00 left to spend',
    '3. D5 (to-merge): can start, $11.00 left to spend',
    '   stop: docs/plan/D5.md:8: migrations',
    'D3 (to-ready): ready: it is built and proved, and waits for /slipway:ship',
    'D6 (to-ready): waits for D5',
    'D7 (to-merge): stopped: the gate is red [2Jafter two fixes',
    'D8 (to-ready): stopped: it needs D99, which no ledger row, plan or shipped row names',
    'D9: off',
  ]);
  assert.deepEqual(before(), was);

  // Lanes that are named are the whole run, a stopped one among them.
  assert.equal(slipway(repo, ['auto', 'D7', '--dry-run']).stdout, '1. D7 (to-merge): can start, $11.00 left to spend\n');
  assert.equal(slipway(repo, ['auto', 'D9', '--dry-run']).stdout, 'no lane can start\nD9: off\n');
  assert.match(slipway(repo, ['auto', '--max', '1', '--dry-run']).stdout, /^1\. D4 [^\n]+\nD2 \(to-merge\): waits for D4\n/);
  for (const args of [['D99'], ['D4.1'], ['four'], ['--max', '0'], ['--max', 'two']]) assert.equal(slipway(repo, ['auto', ...args, '--dry-run']).code, 2, args.join(' '));
});

test("the runner obeys the default branch's config, not the checkout's", (t) => {
  const repo = clone(t);
  const config = loadConfig(repo);
  const file = path.join(repo, 'slipway.config.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  lane(repo, 2, MERGE);
  // A checkout that names another default branch, on which D2 has merged; and a commit on main that is only here.
  const other = { ...raw, defaultBranch: 'topic/own', auto: { allow: ['pnpm'] } };
  push(repo, 'topic/own', { 'slipway.config.json': JSON.stringify(other), 'docs/plan/SHIPPED.md': shippedRow(repo, 2) });
  writeFileSync(file, JSON.stringify(other));
  commit(repo, 'not pushed');
  assert.equal(loadConfig(repo).defaultBranch, 'topic/own');
  assert.deepEqual(defaultConfig(repo), config);
  assert.equal(slipway(repo, ['auto', '--dry-run']).stdout, '1. D2 (to-merge): can start, $11.00 left to spend\n');
  // Origin's default branch is the one it names, and its config has to agree.
  git(repo, 'push', '-q', 'origin', 'main');
  assert.throws(() => defaultConfig(repo), /slipway\.config\.json on origin\/main names topic\/own as the default branch, and origin's is main/);
  git(repo, 'rm', '-q', '-f', 'slipway.config.json');
  commit(repo, 'no config');
  git(repo, 'push', '-q', 'origin', 'main');
  assert.throws(() => defaultConfig(repo), /no slipway\.config\.json on origin\/main/);
  git(repo, 'remote', 'set-url', 'origin', path.join(path.dirname(repo), 'gone.git'));
  const r = slipway(repo, ['auto', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^slipway auto: git ls-remote origin: /);
});

test('a second runner in the clone is refused', async (t) => {
  const repo = clone(t);
  const release = await acquire(repo, 'slipway auto', { name: RUNNER_LOCK });
  t.after(release);
  const second = slipway(repo, ['auto']);
  assert.equal(second.code, 1);
  assert.match(second.stderr, /another slipway auto runs in this clone: the lock is held by "slipway auto" \(pid \d+/);
  assert.equal(slipway(repo, ['auto', '--dry-run']).code, 0, 'which reads, and takes no lock');
  release();
  // Free again, and given back by a run that ends at once.
  assert.match(slipway(repo, ['auto'], { env: fakeClaude(t, { version: '2.1.0' }).env }).stderr, /Claude Code 2\.1\.0 is older/);
  assert.equal(existsSync(lockPath(repo, RUNNER_LOCK)), false);
  // A lane's worktree is no place to start it from.
  const other = path.join(path.dirname(repo), 'repo-D1');
  git(repo, 'worktree', 'add', '-q', '-b', 'lane/D1', other);
  const r = slipway(other, ['auto']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /run it from the main checkout/);
});

test('a log line cut short by a crash is skipped', (t) => {
  const repo = clone(t);
  assert.deepEqual(readLog(repo), []);
  logEvent(repo, { lane: 2, event: 'proof', head: 'a' });
  appendFileSync(logPath(repo), '{"at":"2026-12-26T10:00:00.000Z","lane":2,"event":"st');
  assert.deepEqual(readLog(repo).map((e) => e.event), ['proof']);
  // The next event is not lost with it.
  logEvent(repo, { lane: 2, event: 'stop', head: 'b', reason: 'red' });
  appendFileSync(logPath(repo), 'null\n7\n{"event":"stop"}\n');
  assert.deepEqual(readLog(repo).map((e) => [e.event, e.head]), [['proof', 'a'], ['stop', 'b']]);
  assert.match(readLog(repo)[1].at, /^\d{4}-\d{2}-\d{2}T/);
});

test('a lane has its steps and its ship to spend, less what its sessions cost', () => {
  const events = [
    { lane: 2, event: 'session', id: 'a', kind: 'step', cap: 8 },
    { lane: 2, event: 'session-end', id: 'a', ended: 'done', cost: 0.1 },
    { lane: 3, event: 'session', id: 'b', kind: 'step', cap: 8 },
    { lane: 2, event: 'session', id: 'c', kind: 'fix', cap: 2 },
  ];
  const p = parsePlan(plan(2, MERGE));
  assert.equal(spent(events, 2), 2.1, 'one with no end counts as its whole cap');
  assert.equal(leftToSpend(p, events, 2), 8.9);
  assert.equal(leftToSpend(p, [...events, { lane: 2, event: 'session', id: 'd', kind: 'step', cap: 50 }], 2), 0);
});
