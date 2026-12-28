// A to-merge lane taken up again (record 0007): with a ship commit the log does not have, with the operator's own, and under
// a config that changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILT, stopped, toMerge } from './fixtures/merge.mjs';
import { read, yard } from './fixtures/yard.mjs';
import { git, slipway } from './testing.mjs';

test('a ship commit counts as the runner’s when it was cut off before it had logged it', async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  y.acts({ 1: { kill: 'push' } });
  assert.notEqual(await y.killed(), 0);
  assert.deepEqual(y.stages(2), []);
  assert.equal(y.subjects(2)[0], 'chore(ship): D2 — Lane 2');
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.stages(2), ['prepared', 'proved', 'merging', 'merged', 'tagged', 'cleaned', 'closed'], y.out.join('\n'));
  assert.deepEqual(y.prompts(), BUILT);

  // The limits that were not checked at that session's end are checked now.
  const z = yard(t);
  z.lane(2, toMerge);
  z.acts({ 1: { kill: 'push', edit: [['docs/plan/D2.md', '- Records: none', '- Records: [0001](../adr/0001-x.md)']] } });
  const main = z.main();
  assert.notEqual(await z.killed(), 0);
  assert.equal(await z.run(), 0);
  stopped(z, /"- Records:" line/, main);
});

test('a ship commit the operator made after a stop is theirs to merge', async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  y.acts({ 1: { blocked: true } });
  const main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /its ship session made no ship commit/, main);
  assert.equal(slipway(y.dir(2), ['ledger', 'ship', 'D2']).code, 0);
  git(y.dir(2), 'commit', '-qam', 'chore(ship): D2 — mine');
  git(y.dir(2), 'push', '-q', 'origin', 'HEAD');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.main(), main);
  assert.deepEqual(y.stages(2), []);
  assert.deepEqual(y.prompts(), BUILT);
});

test('a config that changes on the default branch is the one the lane goes on under', async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  const config = JSON.parse(read(y.repo, 'slipway.config.json'));
  y.moveMain({ 'slipway.config.json': `${JSON.stringify({ ...config, auto: { ...config.auto, stopPaths: ['src/d2/**'] } }, null, 2)}\n` });
  assert.equal(await y.run(), 0);
  assert.match(y.out.join('\n'), /D2: the config on main has changed; it is taken up again under the new one/);
  stopped(y, /src\/d2\/step1\.txt is changed, and is in src\/d2\/\*\*, a stop path/, y.main());
  assert.deepEqual(y.prompts(), BUILT);
  assert.equal(git(y.repo, 'log', '-1', '--format=%s', y.main()), 'meanwhile');
});
