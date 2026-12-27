// The default branch that a to-merge lane is merged into (record 0007): one that moved, and one in the operator's checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT, stopped, toMerge } from './fixtures/merge.mjs';
import { read, yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

test('a default branch that moved is merged in and the gate runs again', async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  y.moveMain({ 'src/other.txt': 'elsewhere\n' });
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.stages(2), ['prepared', 'caught-up', 'proved', 'merging', 'merged', 'tagged', 'cleaned', 'closed'], y.out.join('\n'));
  const at = (stage) => y.events('merge').find((e) => e.stage === stage).head;
  assert.deepEqual(y.gates().slice(1).map((g) => g.head), [at('prepared'), at('caught-up')]);
  assert.equal(at('merged'), at('caught-up'));
  assert.equal(git(y.repo, 'show', 'origin/main:src/other.txt'), 'elsewhere');

  // Files that conflict need reading, which no session does after the ship commit.
  const z = yard(t);
  z.lane(2, { ...toMerge, paths: ', `src/shared.txt`' }, { 'src/shared.txt': 'lane\n' });
  z.moveMain({ 'src/shared.txt': 'main again\n' });
  assert.equal(await z.run(), 0);
  stopped(z, /main moved after its ship commit was made, and does not merge in; these files conflict: src\/shared\.txt/, z.main());
  assert.deepEqual(z.prompts(), BUILT);
  assert.equal(git(z.dir(2), 'status', '--porcelain'), '');
});

test('forge none merges the proved commit locally', async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  assert.equal(await y.run(), 0);
  const { head, commit } = y.events('merge').find((e) => e.stage === 'merged') ?? {};
  assert.equal(git(y.repo, 'rev-parse', `${commit}^2`), head, y.out.join('\n'));
  assert.equal(git(y.repo, 'rev-parse', 'main'), commit);
  assert.equal(y.main(), commit);
  assert.equal(git(y.repo, 'status', '--porcelain'), '');
  assert.equal(y.gates().at(-1).head, head);

  // A main checkout with the operator's changes in it takes no merge: told before a ship commit is made.
  const z = yard(t);
  z.lane(2, toMerge);
  writeFileSync(path.join(z.repo, 'src/shared.txt'), 'mine\n');
  const main = z.main();
  assert.equal(await z.run(), 0);
  stopped(z, /has uncommitted changes on main/, main);
  assert.deepEqual(z.prompts(), BUILT.slice(0, 1));
  assert.equal(read(z.repo, 'src/shared.txt'), 'mine\n');

  // Nor does one with a commit that is not on origin, which the merge would publish.
  git(z.repo, 'commit', '-qam', 'mine');
  assert.equal(await z.run({ named: [2] }), 0);
  assert.match(z.events('stop').at(-1).reason, /main in .* has commits that are not on origin/);
  assert.equal(z.main(), main);
  assert.deepEqual(z.prompts(), BUILT.slice(0, 1));
});
