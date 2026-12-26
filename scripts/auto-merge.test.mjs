// The ship and the merge of a to-merge lane by `slipway auto` (record 0007), in the yard of fixtures/yard.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { read, yard } from './fixtures/yard.mjs';
import { git, slipway } from './testing.mjs';

const RELEASE = { tagPrefix: undefined, release: { versionFile: 'version.json', also: ['other.json'], tag: 'v{version}' } };
const VERSIONED = { 'version.json': '{\n  "name": "x",\n  "version": "0.1.0"\n}\n', 'other.json': '{ "version": "0.1.0" }\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n- A thing.\n' };
const toMerge = { autonomy: 'to-merge', decided: true };
const released = { ...toMerge, header: ['- Release: minor', '- Spend: $4 per step, $6 for the ship'] };
const BUILT = ['/slipway:build D2.1', '/slipway:ship D2 --prepare'];

/** Asserts that D2 stopped at its ship, for this, and that nothing of it reached main. */
function stopped(y, reason, main) {
  const [stop, ...more] = y.events('stop');
  assert.match(stop?.reason ?? '', reason, y.out.join('\n'));
  assert.deepEqual(more, []);
  assert.equal(y.main(), main);
  assert.equal(git(y.repo, 'tag'), '');
  assert.ok(existsSync(y.dir(2)));
  assert.match(y.notices('stopped')[0].text, /or `\/slipway:ship D2` to take the lane over/);
}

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
  assert.notEqual(slipway(y.repo, ['auto'], { env: y.env }).code, 0);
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

test('a ship commit counts as the runner’s when it was cut off before it had logged it', async (t) => {
  const y = yard(t);
  y.lane(2, toMerge);
  y.acts({ 1: { kill: 'push' } });
  assert.notEqual(slipway(y.repo, ['auto'], { env: y.env }).code, 0);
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
  assert.notEqual(slipway(z.repo, ['auto'], { env: z.env }).code, 0);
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
