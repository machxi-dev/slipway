// What a session of `slipway auto` did that stops its lane: a change to the lane's limits, or a security finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yard } from './fixtures/yard.mjs';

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
