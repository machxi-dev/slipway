// What stops a to-merge lane before its merge (record 0007): a reason in the lane, or a ship commit that may not merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT, RELEASE, VERSIONED, released, stopped, toMerge } from './fixtures/merge.mjs';
import { yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

test("a ship commit that holds anything but the ship's files is not merged", async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  // A file the lane's own step names, so that nothing but the ship's own check sees it.
  y.acts({ 1: { extra: ['src/d2/late.txt', 'late\n'] } });
  const main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /its ship commit \w{12} may not merge with nobody there: it changes src\/d2\/late\.txt, which is no file of a ship/, main);
  assert.equal(y.gates().length, 1);
  // Named again, it is looked at again, and made no second time.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.main(), main);
  assert.deepEqual(y.prompts(), BUILT);
});

test('a version file changed beyond its version is not merged', async (t) => {
  const y = yard(t, { config: RELEASE });
  y.push('main', VERSIONED);
  y.lane(2, released);
  y.acts({ 1: { edit: [['other.json', ' }', ', "scripts": {} }']] } });
  const main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /: other\.json is not what it was with version 0\.1\.0 made 0\.2\.0$/, main);
});

test('a reason to stop ends a to-merge lane before its ship commit', async (t) => {
  const y = yard(t);
  y.lane(2, { autonomy: 'to-merge' });
  const main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /it is built and proved, and may not merge with nobody there: docs\/plan\/D2\.decisions\.md:3: an open decision line/, main);
  assert.deepEqual(y.prompts(), BUILT.slice(0, 1));
  assert.equal(y.subjects(2)[0], 'feat(lane): D2.1 built');
  // The operator's mark on the branch is the answer.
  y.push('lane/D2', { 'docs/plan/D2.decisions.md': '# D2 decisions\n\n- Provisional (D2.1): took X; declined Y; overturning costs Z. Ratified 2026-12-26\n' });
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.prompts(), BUILT);
  assert.equal(y.stages(2).at(-1), 'closed', y.out.join('\n'));
});

test("what the lane's worktree hides does not prove the ship commit", async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  y.red(1);
  // The gate is green with this file there, which git does not show.
  writeFileSync(path.join(y.repo, '.git', 'info', 'exclude'), 'fix1.txt\n');
  y.acts({ 0: { dirty: 'src/d2/fix1.txt' } });
  const main = y.main();
  assert.equal(await y.run(), 0);
  stopped(y, /^the gate is red on its ship commit$/, main);
  const [first, second, ...more] = y.gates();
  assert.deepEqual(more, []);
  assert.equal(path.basename(first.cwd), 'repo-D2');
  assert.equal(path.basename(second.cwd), 'repo-D2-gate');
  assert.equal(existsSync(`${y.dir(2)}-gate`), false);
  assert.equal(git(y.repo, 'worktree', 'list').split('\n').length, 2);
});
