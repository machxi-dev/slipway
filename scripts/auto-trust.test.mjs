// What the runner believes: of a session it did not see end, of its own log, of a worktree, of a reading that failed;
// and what it tells whom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { lines, read, write, yard } from './fixtures/yard.mjs';
import { git, slipway } from './testing.mjs';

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

/** Take the last notice of a lane back: the run was cut off before it was given. */
function untell(y) {
  const log = path.join(y.repo, '.git', 'slipway', 'auto.jsonl');
  writeFileSync(log, readFileSync(log, 'utf8').split('\n').filter((l) => !l.includes('"told"')).join('\n'));
}

test('a contract changed by a session whose end the runner did not see stops the lane', async (t) => {
  // The runner killed, once the session had pushed the change.
  const y = yard(t);
  y.lane(2, {});
  y.acts({ 0: { ...RAISED, kill: 'push' } });
  assert.notEqual(slipway(y.repo, ['auto'], { env: y.env }).code, 0);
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
  assert.notEqual(slipway(y.repo, ['auto'], { env: y.env }).code, 0);
  // Naming it does not answer what nobody was told yet.
  assert.equal(await y.run({ named: [2] }), 0);
  assert.match(y.events('stop')[0].reason, /^a session wrote to the runner's own log after its runner had died/);
  assert.deepEqual([y.events('proof').length, y.events('checked').length, y.prompts().length], [0, 0, 1]);
  assert.match(y.comments(2).at(-1), /after its runner had died/);
  assert.equal(await y.run({ named: [2] }), 0);
  assert.deepEqual([y.events('proof').length, y.gates().length, y.events('stop').length], [1, 1, 1], y.out.join('\n'));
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
  assert.notEqual(slipway(y.repo, ['auto'], { env: y.env }).code, 0);
  assert.match(y.events('stop')[0].reason, /^its fix session did not finish: it reached its cap/);
  assert.deepEqual([merging(2), merging(3)], [false, true]);
  assert.equal(git(y.dir(2), 'status', '--porcelain'), '');
  // The runner was killed in the second; the next run's session moves main while it merges.
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.events('proof').map((e) => e.lane), [3], y.out.join('\n'));
  assert.equal(y.events('stop').length, 1);
  assert.equal(git(y.repo, 'log', '-1', '--format=%s', 'origin/main'), 'later');
});

test('a notice keeps secrets to itself, and a comment the paths of this machine too', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  const secret = 'hunter2-hunter2';
  y.acts({
    0: {
      blocked: true,
      say: `In ${path.join(y.dir(2), 'a.txt')}: ${secret} and https://me:pass@host/x`,
      refused: [{ tool_name: 'Bash', tool_use_id: 'a', tool_input: { command: `curl -H ${secret} ${y.repo.replace(/\\/g, '/')}/b` } }],
    },
  });
  assert.equal(await y.run({ env: { ...process.env, ...y.env, SOME_API_TOKEN: secret } }), 0);
  const [comment, notice] = [y.comments(2).at(-1), y.notices('stopped')[0].text];
  for (const text of [comment, notice, JSON.stringify(y.events('stop'))]) {
    assert.ok(!text.includes(secret) && !text.includes('me:pass'), text);
    assert.match(text, /\*\*\* and https:\/\/\*\*\*@host\/x/);
  }
  assert.ok(notice.includes(y.dir(2)));
  assert.match(comment, /^In <worktree>[\\/]a\.txt: /m);
  assert.match(comment, /^- Bash: curl -H \*\*\* <checkout>\/b$/m);
  assert.ok(!comment.includes(path.basename(y.parent)), comment);
});

test('the ready notice has what a fix-forward said', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.red(1);
  y.acts({ 0: { say: 'Built it.' }, 1: { say: 'Provisional: took X for now.' } });
  assert.equal(await y.run(), 0);
  const notice = y.comments(2).at(-1);
  assert.match(notice, /D2 is ready[\s\S]*fix-forward and review sessions said last[^\n]*\n\n```\nProvisional: took X for now\.\n```\n/);
  assert.doesNotMatch(notice, /Built it|nothing it knows of/);
});

test('a reading of the forge or of origin that fails once is made again', async (t) => {
  const y = yard(t, { forge: 'github' });
  y.forge();
  y.lane(2, {});
  assert.equal(await y.run(), 0);
  const posted = path.join(y.parent, 'comments-lane-D2');
  const ready = () => lines(posted).filter((c) => c.body.startsWith('slipway auto: D2 is ready')).length;
  assert.equal(ready(), 1, y.out.join('\n'));
  untell(y);
  writeFileSync(path.join(y.parent, 'fail'), '1');
  assert.equal(await y.run(), 0);
  assert.equal(ready(), 2);
  // Twice: the run ends, and the next one still has the notice to give.
  untell(y);
  writeFileSync(path.join(y.parent, 'fail'), '2');
  assert.equal(await y.run(), 1);
  assert.deepEqual([ready(), y.events('told').length], [2, 0]);
  assert.equal(await y.run(), 0);
  assert.deepEqual([ready(), y.events('told').length], [3, 1]);

  // Origin answers the fetch and not the question which branch is its default one.
  const z = yard(t);
  const pack = path.join(z.parent, 'pack.mjs').replace(/\\/g, '/');
  const calls = path.join(z.parent, 'packs');
  writeFileSync(
    pack,
    `import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const calls = ${JSON.stringify(calls)};
appendFileSync(calls, '.');
if (readFileSync(calls, 'utf8').length === 2) process.exit(1);
process.exitCode = spawnSync('git', ['upload-pack', process.argv[2]], { stdio: 'inherit' }).status;
`,
  );
  git(z.repo, 'config', 'remote.origin.uploadpack', `node "${pack}"`);
  assert.equal(await z.run(), 0, z.out.join('\n'));
  assert.equal(readFileSync(calls, 'utf8'), '....');
});
