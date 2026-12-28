// What `slipway auto` makes of what it finds in a lane's worktree: the operator's changes, a session's, an unfinished merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { read, write, yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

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

test("in a stopped lane's worktree what a session left goes on, and the operator's edit stops it", async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.acts({ 0: { half: 'src/d2/half.txt', blocked: true }, 1: { blocked: true } });
  assert.equal(await y.run(), 0);
  assert.equal(await y.run({ named: [2] }), 0);
  assert.deepEqual(y.events('stop').map((e) => e.reason), Array(2).fill('step 1 is not built'));
  // Beside the session's file, then in it.
  write(y.dir(2), 'mine.txt', 'mine\n');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[2].reason, /has changes that are not committed: .*mine\.txt/);
  rmSync(path.join(y.dir(2), 'mine.txt'));
  write(y.dir(2), 'src/d2/half.txt', 'whole\n');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[3].reason, /has changes that are not committed: src\/d2\/half\.txt$/);
  assert.equal(read(y.dir(2), 'src/d2/half.txt'), 'whole\n');
  assert.equal(y.prompts().length, 2);
  write(y.dir(2), 'src/d2/half.txt', 'half\n');
  assert.equal(await y.run({ named: [2] }), 0);
  assert.equal(y.events('proof').length, 1, y.out.join('\n'));
});

test('a merge a session left unfinished is taken back, and one the default branch overtook counts', async (t) => {
  const y = yard(t);
  for (const n of [2, 3]) y.lane(n, {}, { 'src/shared.txt': `lane ${n}\n` });
  y.push('main', { 'src/shared.txt': 'main again\n' });
  const merging = (n) => existsSync(git(y.dir(n), 'rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD'));
  y.acts({ 0: { halfMerge: true, result: { subtype: 'error_max_budget_usd', is_error: true } }, 1: { halfMerge: true, kill: 'end' }, 2: { later: true } });
  assert.notEqual(await y.killed(), 0);
  assert.match(y.events('stop')[0].reason, /^its fix session did not finish: it reached its cap/);
  assert.deepEqual([merging(2), merging(3)], [false, true]);
  assert.equal(git(y.dir(2), 'status', '--porcelain'), '');
  // The runner was killed in the second; the next run's session moves main while it merges.
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.events('proof').map((e) => e.lane), [3], y.out.join('\n'));
  assert.equal(y.events('stop').length, 1);
  assert.equal(git(y.repo, 'log', '-1', '--format=%s', 'origin/main'), 'later');
});
