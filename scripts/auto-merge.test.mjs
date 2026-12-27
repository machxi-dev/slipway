// The ship and the merge of a to-merge lane by `slipway auto` (record 0007), and what follows the merge, in the yard of
// fixtures/yard.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT, RELEASE, VERSIONED, released, toMerge } from './fixtures/merge.mjs';
import { read, yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

test('a to-merge lane is prepared, proved, merged at that commit, tagged and removed', async (t) => {
  const y = yard(t, { forge: 'github', config: RELEASE });
  y.push('main', VERSIONED);
  y.lane(2, { ...released, ci: 'at-ship' });
  y.lane(3, { header: ['- Needs: D2'] });
  y.forge();
  writeFileSync(path.join(y.parent, 'ci'), '.');
  assert.equal(await y.run({ graceMs: 60_000 }), 0, y.out.join('\n'));
  assert.deepEqual(y.prompts(), [...BUILT, '/slipway:build D3.1'], y.out.join('\n'));
  assert.deepEqual(y.stages(2), ['prepared', 'proved', 'merging', 'merged', 'tagged', 'released', 'cleaned', 'closed']);

  const at = (stage) => y.events('merge').find((e) => e.stage === stage);
  const { head, base } = at('prepared');
  const { commit } = at('merged');
  assert.equal(git(y.repo, 'log', '-1', '--format=%s', head), 'chore(ship): D2 — Lane 2');
  // It is proved before its ship commit, and that commit again.
  assert.deepEqual(y.gates().slice(0, 2).map((g) => g.head), [base, head]);
  assert.equal(git(y.repo, 'rev-parse', `${commit}^2`), head);
  assert.equal(y.main(), commit);
  assert.equal(git(y.repo, 'show', `${commit}:version.json`), VERSIONED['version.json'].replace('0.1.0', '0.2.0').trim());
  // The ship has a share of its own, and the run an at-ship lane gets is the ship commit's.
  assert.deepEqual(y.seen().slice(0, 2).map((s) => s.cap), [4, 6]);
  const comments = readFileSync(path.join(y.parent, 'comments-lane-D2'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).body);
  assert.match(comments.at(-1), new RegExp(`ship commit is proved\\n[\\s\\S]*- Head: ${head}\\n- Gate: [^\\n]*green[^\\n]*\\n- CI: green, https://forge/run/1`));

  assert.equal(git(y.repo, 'rev-parse', 'v0.2.0^{commit}'), commit);
  assert.match(git(y.repo, 'ls-remote', '--tags', 'origin'), /refs\/tags\/v0\.2\.0/);
  const page = JSON.parse(read(y.parent, 'release-v0-2-0'));
  assert.ok(page.args.includes('--verify-tag') && /A thing\./.test(page.notes));
  assert.equal(existsSync(y.dir(2)), false);
  assert.equal(git(y.repo, 'branch', '--list', 'lane/D2'), '');
  assert.equal(git(y.repo, 'ls-remote', '--heads', 'origin', 'lane/D2'), '');
  // The lane that needs it starts from it.
  assert.equal(git(y.repo, 'merge-base', commit, y.head(3)), commit);
  const [end] = y.notices('finished');
  assert.match(end.text, new RegExp(`Merged:\\n- D2: ${commit.slice(0, 12)}, tagged v0\\.2\\.0\\n\\nReady:\\n- D3 `));
  assert.deepEqual(y.notices('stopped'), []);
});

test('a run that is not green on the default branch ends the queue', async (t) => {
  const y = yard(t, { forge: 'github' });
  y.lane(2, { ...toMerge, ci: 'on' });
  y.lane(3, {});
  y.forge();
  writeFileSync(path.join(y.parent, 'ci'), '^(?!Merge pull request)');
  assert.equal(await y.run({ graceMs: 60_000 }), 1);
  assert.deepEqual(y.prompts(), BUILT, y.out.join('\n'));
  assert.equal(y.stages(2).at(-1), 'closed');
  const [end] = y.notices('finished');
  assert.match(end.text, /^slipway auto ended: CI on main is not green after D2 merged: The CI run https:\/\/forge\/run\/1 is red/);
  assert.match(end.text, /Merged:\n- D2: \w{12}, tagged \S+-D2\n\nStill to do:\n- D3 \(to-ready\): not started/);
});

test('a merge interrupted before its tag is finished by the next run', async (t) => {
  const y = yard(t, { forge: 'github', config: { ci: { default: 'off', main: 'off' } } });
  y.lane(2, toMerge);
  y.lane(3, {});
  y.forge();
  writeFileSync(path.join(y.parent, 'kill-merge'), '');
  assert.notEqual(await y.killed(), 0);
  assert.equal(y.stages(2).at(-1), 'merging');
  assert.equal(git(y.repo, 'tag'), '');
  // Named, though it is in the queue no more; and no other lane is taken for it.
  assert.equal(await y.run({ named: [2] }), 0, y.out.join('\n'));
  assert.deepEqual(y.stages(2).slice(-4), ['merged', 'tagged', 'cleaned', 'closed']);
  assert.equal(git(y.repo, 'rev-parse', `${git(y.repo, 'tag')}^{commit}`), y.main());
  assert.equal(existsSync(y.dir(2)), false);
  assert.deepEqual(y.prompts(), BUILT);
  assert.match(y.notices('finished')[0].text, /Merged:\n- D2: /);
});
