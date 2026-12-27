// What stops a lane of `slipway auto`, or the run, beside what its sessions did: a plan that no longer fits, the spend
// limit, and what lies outside the lanes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

test('a plan whose named files changed since scope is checked for fit', async (t) => {
  const y = yard(t);
  const shared = { paths: ', `src/shared.txt`' };
  y.lane(2, shared);
  y.lane(3, {});
  y.lane(4, shared);
  y.push('main', { 'src/shared.txt': 'changed\n' });
  y.acts({ 0: { say: 'Step 1 adds what is there now.\n\nDOES NOT FIT: src/shared.txt has it' }, 3: { blocked: true } });
  assert.equal(await y.run(), 0);
  const asks = "Say whether a plan still fits the code. Change no file and run nothing but git's reading commands.";
  assert.deepEqual(y.prompts(), [asks, '/slipway:build D3.1', asks, '/slipway:build D4.1'], y.out.join('\n'));
  const [asked] = y.seen();
  assert.match(asked.prompt, /^- src\/shared\.txt$/m);
  assert.ok(!asked.allowed.includes('slipway') && !asked.allowed.includes('Bash(git *)'));
  const [stop] = y.events('stop');
  assert.deepEqual([stop.lane, stop.reason], [2, 'its plan may no longer fit what the default branch changed since scope']);
  assert.match(y.comments(2).at(-1), /DOES NOT FIT: src\/shared\.txt has it/);

  // Naming the lane as it stands is the operator's word that it fits; and one that fits is not read again for the same main.
  assert.equal(await y.run({ named: [2, 4] }), 0);
  assert.deepEqual(y.prompts().slice(4), ['/slipway:build D2.1', '/slipway:build D4.1']);
});

test("the lane's spend never passes its sum", async (t) => {
  const y = yard(t);
  // Two steps and a ship: $5 in all, however many sessions it takes.
  y.lane(2, { steps: 2, header: ['- Spend: $2 per step, $1 for the ship'] });
  y.red(9);
  y.acts({ 0: { cost: 1.5 }, 1: { cost: 2 }, 2: { cost: 1.25 }, 3: { cost: 0.25 } });
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.seen().map((s) => s.cap), [2, 2, 1.5, 0.25], y.out.join('\n'));
  // Red after two fixes; and named again it has nothing left for a third.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.seen().length, 4);
  assert.deepEqual(y.events('stop').map((e) => e.reason), ['the gate is still red after two fixes', 'its spend limit is reached: its sessions cost $5.00']);

  const z = yard(t);
  z.lane(2, {});
  z.acts({ 0: { blocked: true, result: { subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 8 } } });
  assert.equal(await z.run(), 0);
  assert.match(z.events('stop')[0].reason, /^its step session did not finish: it reached its cap of \$8/);
});

test('what lies outside the lanes ends the run, and leaves the lane to go on', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.lane(3, {});
  y.acts({ 0: { blocked: true, result: { is_error: true, result: 'Not logged in · Please run /login' } } });
  assert.equal(await y.run(), 1);
  assert.equal(y.seen().length, 1);
  assert.equal(y.events('stop').length, 0);
  assert.match(y.notices('finished')[0].text, /^slipway auto ended: Claude Code is not signed in\n\nStill to do:\n- D2 \(to-ready\): the run ended in it\n- D3 \(to-ready\): not started\n/);
  // Origin gone while a lane runs: once more, then the end.
  const origin = path.join(y.parent, 'origin.git');
  y.acts({});
  assert.equal(await y.run({ max: 1 }), 0);
  assert.match(y.notices('finished')[1].text, /--max 1 is reached[\s\S]*Still to do:\n- D3 \(to-ready\): not started/);
  git(y.repo, 'remote', 'set-url', 'origin', `${origin}-gone`);
  await assert.rejects(y.run(), /origin could not be reached: git fetch origin/);
  assert.ok(readdirSync(y.parent).includes('repo-D2'));
});
