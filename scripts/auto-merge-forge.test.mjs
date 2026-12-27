// A forge that does not merge a to-merge lane (record 0007): it refuses, would do it later, or cannot be reached.
// fixtures/gh.mjs stands in for `gh`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT, stopped, toMerge } from './fixtures/merge.mjs';
import { yard } from './fixtures/yard.mjs';

test('a merge the forge refuses twice stops the lane', async (t) => {
  const y = yard(t, { forge: 'github', config: { ci: { default: 'off', main: 'off' } } });
  y.lane(2, toMerge);
  y.forge();
  writeFileSync(path.join(y.parent, 'refuse'), '');
  const main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /its ship commit is proved, and could not be merged: .*the base branch policy prohibits the merge/, main);
  assert.equal(y.stages(2).filter((s) => s === 'merging').length, 2);
  // One proof is told once.
  assert.equal(y.stages(2).filter((s) => s === 'proved').length, 1);
});

test('a merge the forge would make later is not left to it', async (t) => {
  const off = { forge: 'github', config: { ci: { default: 'off', main: 'off' } } };
  // A merge queue: told before a ship commit is made.
  const y = yard(t, off);
  y.lane(2, toMerge);
  y.forge();
  writeFileSync(path.join(y.parent, 'queue'), '');
  let main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /main has a merge queue/, main);
  assert.deepEqual(y.prompts(), BUILT.slice(0, 1));

  // Auto-merge, which the forge turned on in place of merging: off again before the lane is told as stopped.
  const z = yard(t, off);
  z.lane(2, toMerge);
  z.forge();
  writeFileSync(path.join(z.parent, 'later'), '');
  main = z.main();
  assert.equal(await z.run(), 0);
  stopped(z, /its ship commit is proved, and could not be merged: it was asked to, and did not$/, main);
  assert.equal(existsSync(path.join(z.parent, 'auto-merge-lane-D2')), false);

  // And where it cannot be turned off, the lane says so.
  writeFileSync(path.join(z.parent, 'keep'), '');
  assert.equal(await z.run({ named: [2] }), 0);
  assert.match(z.events('stop').at(-1).reason, /auto-merge is on for its pull request, and could not be turned off/);
  assert.equal(z.main(), main);
});

test('the summary holds no secret an error text carried', async (t) => {
  const y = yard(t, { forge: 'github', config: { ci: { default: 'off', main: 'off' } } });
  y.lane(2, toMerge);
  y.forge();
  writeFileSync(path.join(y.parent, 'down'), 'HTTP 401 for s3cret-of-mine at https://me:pass-word@forge/x');
  assert.equal(await y.run({ env: { ...process.env, ...y.env, FORGE_TOKEN: 's3cret-of-mine' } }), 1);
  const [end] = y.notices('finished');
  assert.match(end.text, /the forge could not be reached: .*HTTP 401 for /);
  assert.doesNotMatch(end.text, /s3cret|pass-word/);
});
