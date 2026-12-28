// lane.start and lane.teardown in a run of `slipway auto` (record 0009), in the yard of fixtures/yard.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT, toMerge } from './fixtures/merge.mjs';
import { lines, read, yard } from './fixtures/yard.mjs';
import { git, slipway } from './testing.mjs';

// Adds a line to env.jsonl: its name, where it runs and for which lane, and how many sessions and gates there were by
// then. While `fail-<name>`, a number, is there, it ends with 3 once there were that many sessions; with `litter` it
// leaves a file in the worktree.
const ENV = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const here = (f) => path.join(path.dirname(process.argv[1]), f);
const count = (f) => (existsSync(here(f)) ? readFileSync(here(f), 'utf8').trim().split('\\n').length : 0);
const name = process.argv[2];
const [sessions, gates] = [count('seen.jsonl'), count('gates.jsonl')];
appendFileSync(here('env.jsonl'), JSON.stringify({ name, dir: path.basename(process.cwd()), lane: process.env.SLIPWAY_LANE, branch: process.env.SLIPWAY_BRANCH, sessions, gates }) + '\\n');
if (existsSync(here('litter'))) writeFileSync('litter.txt', 'left');
const fail = here('fail-' + name);
if (existsSync(fail) && sessions >= Number(readFileSync(fail, 'utf8'))) process.exitCode = 3;
`;
const LANE = { start: 'node ../env.mjs start', teardown: 'node ../env.mjs teardown' };

function envYard(t) {
  const y = yard(t, { config: { lane: LANE } });
  writeFileSync(path.join(y.parent, 'env.mjs'), ENV);
  return Object.assign(y, {
    ran: (n) => lines(path.join(y.parent, 'env.jsonl')).filter((r) => r.lane === `d${n}`),
    put: (name, text = '') => writeFileSync(path.join(y.parent, name), text),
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
  const reason = /^lane\.start ended with exit code 3 in .*repo-D2$/;
  assert.match(y.events('stop')[0].reason, reason);
  assert.equal(y.prompts().length, 0, 'no session starts');
  assert.match(y.notices('stopped')[0].text, /lane\.start ended with exit code 3/);

  // Again before the gate, when what it needs went away meanwhile.
  y.put('fail-start', '1');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[1].reason, reason);
  assert.equal(y.prompts().length, 1);
  assert.equal(y.gates().length, 0, 'no gate runs');

  // A file it leaves would be in what the gate proves.
  y.drop('fail-start');
  y.put('litter');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[2].reason, /^lane\.start changes files in .*repo-D2 that git shows: litter\.txt$/);
  assert.equal(y.gates().length, 0);

  y.drop('litter');
  rmSync(path.join(y.dir(2), 'litter.txt'));
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.events('proof').length, 1, y.out.join('\n'));
  assert.equal(y.prompts().length, 1, 'the step is not built again');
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
