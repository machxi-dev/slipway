// lane.start and lane.teardown in a run of `slipway auto` (record 0009), in the yard of fixtures/yard.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT, toMerge } from './fixtures/merge.mjs';
import { lines, read, yard } from './fixtures/yard.mjs';
import { git, slipway } from './testing.mjs';

// Adds a line to env.jsonl, beside the worktree it runs in: its name, that worktree and its lane, and how many sessions
// and gates there were by then. A file there, `<what>-<name>` with a number in it, has it do more once there were that
// many sessions: `fail` ends it with 3, `litter` leaves a file in the worktree, `hide` has git look away from one, and
// `commit` moves HEAD with the tree as it was.
const ENV = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
const here = (f) => path.join(path.dirname(process.cwd()), f);
const count = (f) => (existsSync(here(f)) ? readFileSync(here(f), 'utf8').trim().split('\\n').length : 0);
const name = process.argv[2];
const [sessions, gates] = [count('seen.jsonl'), count('gates.jsonl')];
appendFileSync(here('env.jsonl'), JSON.stringify({ name, dir: path.basename(process.cwd()), lane: process.env.SLIPWAY_LANE, branch: process.env.SLIPWAY_BRANCH, sessions, gates }) + '\\n');
const asked = (what) => existsSync(here(what + '-' + name)) && sessions >= Number(readFileSync(here(what + '-' + name), 'utf8'));
if (asked('litter')) writeFileSync('litter.txt', 'left');
if (asked('hide')) execFileSync('git', ['update-index', '--skip-worktree', 'src/shared.txt']);
if (asked('commit')) execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'by lane.start']);
if (asked('fail')) process.exitCode = 3;
`;
const LANE = { start: 'node ../env.mjs start', teardown: 'node ../env.mjs teardown' };

function envYard(t, config = { lane: LANE }) {
  const y = yard(t, { config });
  writeFileSync(path.join(y.parent, 'env.mjs'), ENV);
  return Object.assign(y, {
    ran: (n) => lines(path.join(y.parent, 'env.jsonl')).filter((r) => r.lane === `d${n}`),
    put: (name, text) => writeFileSync(path.join(y.parent, name), text),
    drop: (name) => rmSync(path.join(y.parent, name)),
  });
}

test("auto starts a lane's environment before its sessions and its gate", async (t) => {
  const y = envYard(t);
  y.lane(2, toMerge);
  // The runner obeys the default branch's config, not what the lane makes of it.
  const config = JSON.parse(read(y.repo, 'slipway.config.json'));
  y.lane(3, {}, { 'slipway.config.json': JSON.stringify({ ...config, lane: { ...LANE, start: 'node ../env.mjs mine' } }) });
  assert.equal(await y.run(), 0, y.out.join('\n'));
  assert.deepEqual(y.prompts(), [...BUILT, '/slipway:build D3.1'], y.out.join('\n'));
  const ran = (n, name, sessions, gates) => ({ name, dir: `repo-D${n}`, lane: `d${n}`, branch: `lane/D${n}`, sessions, gates });
  // Before the first session, before the gate on what was built, and before the one on the ship commit, whose own
  // checkout starts nothing; then removed with the worktree.
  assert.deepEqual(y.ran(2), [ran(2, 'start', 0, 0), ran(2, 'start', 1, 0), ran(2, 'start', 2, 1), ran(2, 'teardown', 2, 2)]);
  assert.equal(existsSync(y.dir(2)), false);
  assert.deepEqual(y.ran(3), [ran(3, 'start', 2, 2), ran(3, 'start', 3, 2)]);
  assert.deepEqual(y.events('proof').map((e) => e.lane), [2, 3]);
});

test('auto stops a lane whose lane.start fails', async (t) => {
  const y = envYard(t);
  y.lane(2, {});
  y.put('fail-start', '0');
  assert.equal(await y.run(), 0);
  const reason = /^lane\.start in .*repo-D2 ended with exit code 3$/;
  assert.match(y.events('stop')[0].reason, reason);
  assert.equal(y.prompts().length, 0, 'no session starts');
  assert.match(y.notices('stopped')[0].text, /lane\.start in .* ended with exit code 3/);

  // Again before the gate, when what it needs went away meanwhile.
  y.put('fail-start', '1');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[1].reason, reason);
  assert.equal(y.prompts().length, 1);
  assert.equal(y.gates().length, 0, 'no gate runs');

  y.drop('fail-start');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.events('proof').length, 1, y.out.join('\n'));
  assert.equal(y.prompts().length, 1, 'the step is not built again');
});

test('what lane.start leaves in the worktree stops the lane until it is taken out', async (t) => {
  const y = envYard(t);
  y.lane(2, {});
  const litter = path.join(y.dir(2), 'litter.txt');
  const last = () => y.events('stop').at(-1).reason;
  // Also where it failed, and the exit code alone would say nothing of the file.
  y.put('litter-start', '0');
  y.put('fail-start', '0');
  assert.equal(await y.run(), 0);
  assert.match(last(), /^lane\.start in .*repo-D2 ended with exit code 3, and changed files git shows: litter\.txt$/);
  // No session's work: named again with the file still there, it stops again, and no session gets to commit it.
  y.drop('fail-start');
  y.drop('litter-start');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(last(), /repo-D2 has changes that are not committed: litter\.txt$/);
  assert.deepEqual([y.events('stop').length, y.prompts().length], [2, 0]);
  rmSync(litter);

  // Before the gate, which would prove it with the commit.
  y.put('litter-start', '1');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(last(), /^lane\.start in .*repo-D2 changed files git shows: litter\.txt$/);
  y.drop('litter-start');
  rmSync(litter);

  // So would a file git no longer looks at, and a commit is not the one to prove.
  y.put('hide-start', '1');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(last(), /^git is told not to look at files in .*: src\/shared\.txt$/);
  y.drop('hide-start');
  git(y.dir(2), 'update-index', '--no-skip-worktree', 'src/shared.txt');
  y.put('commit-start', '1');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(last(), /^lane\.start in .*repo-D2 moved the worktree from \w{12} to \w{12}$/);
  assert.deepEqual([y.events('stop').length, y.prompts().length, y.gates().length], [5, 1, 0], y.out.join('\n'));
});

test('lane.start runs once the default branch, which may have brought its script, is merged in', async (t) => {
  const y = envYard(t, {});
  y.lane(2, {});
  y.lane(3, {}, { 'src/shared.txt': 'lane 3\n' });
  y.acts({ 0: { half: 'src/d2/half.txt', blocked: true } });
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.events('stop')[0].reason, 'step 1 is not built');
  const config = JSON.parse(read(y.repo, 'slipway.config.json'));
  y.push('main', { 'slipway.config.json': JSON.stringify({ ...config, lane: { start: 'node env.mjs start' } }), 'env.mjs': ENV, 'src/shared.txt': 'main again\n' });
  assert.equal(await y.run({ named: [2, 3] }), 0);
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1', '/slipway:build D2.1', '/slipway:build D3 --fix', '/slipway:build D3.1'], y.out.join('\n'));
  assert.equal(y.events('stop').length, 1, y.out.join('\n'));
  assert.deepEqual(y.events('proof').map((e) => e.lane), [2, 3]);
  const sessions = (n) => y.ran(n).map((r) => r.sessions);
  // D2's merge waited for what its first session left; D3's conflicted, and took a session of its own.
  assert.deepEqual([sessions(2), sessions(3)], [[2], [3, 4]]);
});

test('auto keeps a merged lane whose teardown fails and says so', async (t) => {
  const y = envYard(t);
  y.lane(2, toMerge);
  y.lane(3, {});
  y.put('fail-teardown', '0');
  assert.equal(await y.run(), 0, y.out.join('\n'));
  assert.deepEqual(y.stages(2).slice(-4), ['merged', 'tagged', 'cleaned', 'closed'], y.out.join('\n'));
  assert.ok(existsSync(path.join(y.dir(2), 'slipway.config.json')));
  assert.notEqual(git(y.repo, 'branch', '--list', 'lane/D2'), '');
  assert.deepEqual(y.events('stop'), []);
  assert.deepEqual(y.events('proof').map((e) => e.lane), [2, 3], 'the next lane goes on');
  const [end] = y.notices('finished');
  assert.match(end.text, /Merged:\n- D2: .*\n  Its worktree and branch are left: lane\.teardown ended with exit code 3 in .*repo-D2; nothing was removed\..* When that is settled: slipway worktree remove D2\n/);

  // The command it names goes on from there, once the teardown can.
  y.drop('fail-teardown');
  const r = slipway(y.repo, ['worktree', 'remove', 'D2']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(existsSync(y.dir(2)), false);
  assert.equal(y.ran(2).filter((e) => e.name === 'teardown').length, 2);
});
