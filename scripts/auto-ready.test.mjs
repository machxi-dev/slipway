// How `slipway auto` proves a to-ready lane, by the gate and by CI, what it does with a red one, and where it leaves it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { lines, read, yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

test('a to-ready lane ends with a comment and its proof, before any ship commit', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.lane(3, {});
  y.lane(4, { header: ['- Needs: D2'] });
  y.lane(5, { autonomy: 'off' });
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.events('proof').map((e) => [e.lane, e.head, e.ci]), [[2, y.head(2), 'off'], [3, y.head(3), 'off']]);
  // The gate ran in the lane's worktree, on what origin has.
  assert.deepEqual(y.gates().map((g) => [path.resolve(g.cwd), g.head]), [[y.dir(2), y.head(2)], [y.dir(3), y.head(3)]]);
  const notice = y.comments(2).at(-1);
  assert.match(notice, new RegExp(`^slipway auto: D2 is ready\\n[\\s\\S]*- Head: ${y.head(2)}\\n- Gate: \`slipway run gate\` green in [^\\n]*\\n- CI: off`));
  assert.match(notice, /To decide before it merges:\n\n```\ndocs\/plan\/D2\.decisions\.md:3: an open decision line/);
  assert.match(notice, /To go on: `\/slipway:ship D2`/);
  // No ship commit: no version, no shipped row, nothing on main.
  assert.match(read(y.dir(2), 'docs/plan/D2.md'), /- Status: in progress/);
  assert.equal(y.subjects(2)[0], 'feat(lane): D2.1 built');
  assert.equal(git(y.repo, 'rev-list', '--count', 'refs/remotes/origin/main'), '2');
  const [end] = y.notices('finished');
  assert.match(end.text, /^slipway auto ended: no lane left that can start\n\nReady:\n- D2 \(to-ready\): [^\n]*\n- D3 \(to-ready\): [^\n]*\n\nWaiting for another lane:\n- D4 \(to-ready\): for D2\n\nCost at list prices: \$2\.00 \(D2 \$1\.00, D3 \$1\.00\)\n$/);
  assert.equal(y.out.at(-1), end.text.trim());

  // Again: nothing is proved or told twice.
  const told = y.notices().length;
  assert.equal(await y.run(), 0);
  assert.equal(y.gates().length, 2);
  assert.equal(y.notices().length, told + 1, 'the end of the run alone');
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

test('with CI on the run on the pushed head is waited for, and a red one is fixed forward', async (t) => {
  const y = yard(t, { forge: 'github' });
  y.lane(2, { ci: 'on' });
  y.lane(3, { ci: 'at-ship (the runs cost money)' });
  y.forge();
  assert.equal(await y.run({ graceMs: 60_000 }), 0);
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1', '/slipway:build D2 --fix', '/slipway:build D3.1'], y.out.join('\n'));
  assert.match(y.seen()[1].fixText, /The CI run https:\/\/forge\/run\/1 is red[\s\S]*the failing log/);
  assert.deepEqual(y.events('proof').map((e) => [e.lane, e.ci]), [[2, 'https://forge/run/1'], [3, 'at-ship']]);
  assert.equal(y.gates().length, 3);
  assert.doesNotMatch(git(y.dir(2), 'log', '--format=%B', '-1', '--grep=open D2'), /skip ci/);
  assert.match(git(y.dir(3), 'log', '--format=%B', '-1', '--grep=open D3'), /\[skip ci\]/);
  const ready = y.notices('ready');
  assert.equal(ready[0].url, 'https://forge/pr/lane/D2');
  assert.match(ready[1].text, /- CI: the ship makes the one run\./);
  assert.match(lines(path.join(y.parent, 'comments-lane-D2')).at(-1).body, /^slipway auto: D2 is ready/);
});
