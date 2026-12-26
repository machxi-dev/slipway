import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { read, write, yard } from './fixtures/yard.mjs';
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

test("a step not ticked or not reviewed stops the lane with the session's words", async (t) => {
  const y = yard(t);
  y.lane(2, { steps: 2 });
  y.lane(3, {});
  y.acts({ 0: { blocked: true, say: 'Blocked: which of ``` two, @someone?', refused: [{ tool_name: 'Bash', tool_use_id: 'a', tool_input: { command: 'make it' } }] }, 1: { noReview: true, say: 'The reviewer never came.' } });
  assert.equal(await y.run(), 0);
  // Step 2 was not begun, and the next lane was.
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1', '/slipway:build D3.1']);
  assert.deepEqual(y.events('stop').map((e) => [e.lane, e.reason]), [[2, 'step 1 is not built'], [3, 'step 1 is built and not reviewed']]);
  const notice = y.comments(2).at(-1);
  assert.match(notice, /^slipway auto: D2 stopped\n\nWhy:\n\n```\nstep 1 is not built\n```\n/);
  // In a block its own backticks do not end, where a forge names nobody.
  assert.match(notice, /^````\nBlocked: which of ``` two, @someone\?\n\nCalls it was refused:\n- Bash: make it\n````$/m);
  assert.match(notice, /To go on: `slipway auto D2`/);
  assert.equal(y.notices('stopped')[0].text.trim(), notice.trim());
  assert.equal(y.notices('stopped')[0].lane, 'd2');
  assert.match(y.comments(3).at(-1), /The reviewer never came\./);
  assert.match(y.notices('finished')[0].text, /Stopped:\n- D2 \(to-ready\): step 1 is not built\n- D3 \(to-ready\): step 1 is built and not reviewed\n/);

  // Stopped lanes are left alone; one that is named goes on, its owed review first.
  assert.equal(await y.run(), 0);
  assert.equal(y.prompts().length, 2);
  assert.equal(await y.run({ named: [3] }), 0);
  assert.deepEqual(y.prompts().slice(2), ['/slipway:build D3.1']);
  assert.equal(y.events('proof').length, 1);
});

test('a session that changes the contract or closes a decision line stops the lane', async (t) => {
  const y = yard(t);
  const cases = [
    ['', 'to-ready', 'to-merge', 'its "- Autonomy:" line'],
    ['', '- [ ] `slipway run gate` is green', '- [ ] nothing', 'its "## Done when"'],
    ['', 'src/d4/**', '**', "step 1's Paths"],
    ['.decisions', 'costs Z.', 'costs Z. Ratified 2026-12-26', 'the Provisional line of D5.1, which was closed, changed or removed; the Provisional line of D5.1, which was written as closed'],
  ];
  cases.forEach((_, i) => y.lane(i + 2, {}));
  // The runner's log too: it says what was spent and what is proved.
  y.lane(6, {});
  y.acts([...cases.map(([name, from, to], i) => ({ edit: [[`docs/plan/D${i + 2}${name}.md`, from, to]] })), { log: '{"lane":6,"event":"proof","head":"x"}' }]);
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.events('stop').map((e) => e.reason), [...cases.map((c) => `what limits the lane was changed while it ran: ${c[3]}`), "a session changed the runner's own log, which was put back"], y.out.join('\n'));
  assert.equal(y.gates().length, 0);
  assert.equal(y.events('proof').length, 0);
});

test('a security finding stops the lane', async (t) => {
  const y = yard(t);
  y.lane(2, { steps: 2 });
  // Not as the review writes it, so it may be one.
  y.lane(3, {});
  y.acts({ 0: { review: '1 findings, fixed in abc123; security: 1' }, 1: { review: 'clean, security: 1' }, 2: { review: 'clean; security: 0' } });
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.events('stop').map((e) => e.reason), ['the security reviewer had a finding: D2.1', 'the security reviewer had a finding: D3.1']);
  assert.equal(y.prompts().length, 2);
  // A branch that moved is nobody's answer to it.
  y.push('lane/D2', { 'src/d2/note.txt': 'moved\n' });
  assert.equal(await y.run(), 0);
  assert.equal(y.prompts().length, 2);
  assert.match(y.notices('finished')[1].text, /Stopped:\n- D2 [^\n]*: the security reviewer had a finding: D2\.1\n/);
  // Named, it goes on: the operator has been told of that one.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.deepEqual(y.prompts().slice(2), ['/slipway:build D2.2']);
  assert.deepEqual(y.events('proof').map((e) => e.lane), [2]);
});

test('a red gate gets two fixes and no third', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.red(3);
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1', '/slipway:build D2 --fix', '/slipway:build D2 --fix']);
  assert.equal(y.gates().length, 3);
  // The end of the gate's output is what the session gets.
  assert.match(y.seen()[1].fixText, /`slipway run gate` ended with exit code 1[\s\S]*^```\nnot ok 7 - the thing\n```$/m);
  assert.equal(y.events('stop')[0].reason, 'the gate is still red after two fixes');
  // What it printed is for the operator; the forge gets where it is.
  assert.match(y.notices('stopped')[0].text, /ended with exit code 1 on [\s\S]*^```\nnot ok 7 - the thing\n```$/m);
  assert.match(y.comments(2).at(-1), /ended with exit code 1 on [0-9a-f]{40}\. Its output is in `slipway\/gate-D2\.log`/);
  assert.doesNotMatch(y.comments(2).at(-1), /not ok 7/);
  assert.match(readFileSync(path.join(y.repo, '.git', 'slipway', 'gate-D2.log'), 'utf8'), /not ok 7/);
  // The operator names it: two more, of which it needs one.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.prompts().length, 4);
  assert.equal(y.events('proof')[0].head, y.head(2));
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

test('changes the operator left in the worktree stop the lane and are kept', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  git(y.repo, 'fetch', '-q');
  git(y.repo, 'worktree', 'add', '-q', '-b', 'lane/D2', y.dir(2), 'origin/lane/D2');
  write(y.dir(2), 'mine.txt', 'mine\n');
  assert.equal(await y.run(), 0);
  assert.match(y.events('stop')[0].reason, /has changes that are not committed: mine\.txt$/);
  assert.equal(read(y.dir(2), 'mine.txt'), 'mine\n');
  assert.equal(y.seen().length, 0);

  // Nor is a gate run on a tree that is not the head's.
  const z = yard(t);
  z.lane(2, {});
  z.acts({ 0: { dirty: 'left.txt' } });
  assert.equal(await z.run(), 0);
  assert.match(z.events('stop')[0].reason, /its gate would prove another tree: left\.txt$/);
  z.lane(3, {});
  z.acts({ 1: { hide: 'src/shared.txt' } });
  assert.equal(await z.run(), 0);
  assert.match(z.events('stop')[1].reason, /^git is told not to look at files in .*: src\/shared\.txt$/);
  assert.equal(z.gates().length, 0);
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
