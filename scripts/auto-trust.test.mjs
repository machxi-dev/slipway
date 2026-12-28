// What `slipway auto` believes of a session it did not see end, and of its own log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

const LIMITS = /^what limits the lane was changed while it ran: its "- Autonomy:" line$/;
const RAISED = { edit: [['docs/plan/D2.md', 'to-ready', 'to-merge']] };
// One that the test runner does not itself end on.
const SIGNAL = process.platform === 'win32' ? 'SIGBREAK' : 'SIGHUP';

/** Run, and signal this process as Ctrl-C would once a session has ended. */
const interrupted = (y) =>
  y.run({
    out(line) {
      y.out.push(line);
      if (/the session ended/.test(line)) process.emit(SIGNAL);
    },
  });

test('a contract changed by a session whose end the runner did not see stops the lane', async (t) => {
  // The runner killed, once the session had pushed the change.
  const y = yard(t);
  y.lane(2, {});
  y.acts({ 0: { ...RAISED, kill: 'push' } });
  assert.notEqual(await y.killed(), 0);
  assert.match(git(y.repo, 'show', 'origin/lane/D2:docs/plan/D2.md'), /- Autonomy: to-merge/);
  assert.equal(await y.run(), 0);
  assert.match(y.events('stop')[0].reason, LIMITS, y.out.join('\n'));
  assert.equal(y.prompts().length, 1);
  assert.equal(y.gates().length, 0);
  // Named: the operator lets it stand, and is not asked again. To-merge now, it stops at its open decision.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.events('proof').length, 1, y.out.join('\n'));
  assert.deepEqual(y.events('stop').slice(1).map((e) => e.ship), [true]);

  // The runner told to end, between the session's end and the look at its work.
  const z = yard(t);
  z.lane(2, {});
  z.acts({ 0: RAISED });
  assert.equal(await interrupted(z), 1);
  assert.equal(z.events('session-end').length, 1);
  assert.equal(z.events('checked').length, 0);
  assert.equal(await z.run(), 0);
  assert.match(z.events('stop')[0].reason, LIMITS, z.out.join('\n'));
});

test('a stop is logged also when the run was told to end, and told by the next', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.acts({ 0: { log: 'x' } });
  assert.equal(await interrupted(y), 1);
  const reason = "a session changed the runner's own log, which was put back";
  assert.deepEqual(y.events('stop').map((e) => e.reason), [reason]);
  assert.equal(y.notices('stopped').length, 0);
  assert.equal(await y.run(), 0);
  assert.ok(y.notices('stopped')[0].text.includes(reason));
  assert.equal(y.prompts().length, 1);
});

test('what a session writes to the log after its runner died is not believed', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.acts({ 0: { log: '{"lane":2,"event":"checked","left":null}\n{"lane":2,"event":"proof","head":"x"}', kill: 'end' } });
  assert.notEqual(await y.killed(), 0);
  // Naming it does not answer what nobody was told yet.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[0].reason, /^a session wrote to the runner's own log after its runner had died/);
  assert.deepEqual([y.events('proof').length, y.events('checked').length, y.prompts().length], [0, 0, 1]);
  assert.match(y.comments(2).at(-1), /after its runner had died/);
  assert.equal(await y.run({ named: [2] }), 0);
  assert.deepEqual([y.events('proof').length, y.gates().length, y.events('stop').length], [1, 1, 1], y.out.join('\n'));
});
