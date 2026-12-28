// What `slipway auto` tells whom, and that a notice is given though the forge or origin fails once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { lines, yard } from './fixtures/yard.mjs';
import { git } from './testing.mjs';

/** Take the last notice of a lane back: the run was cut off before it was given. */
function untell(y) {
  const log = path.join(y.repo, '.git', 'slipway', 'auto.jsonl');
  writeFileSync(log, readFileSync(log, 'utf8').split('\n').filter((l) => !l.includes('"told"')).join('\n'));
}

test("a step not ticked or not reviewed stops the lane with the session's words", async (t) => {
  const y = yard(t);
  y.lane(2, { steps: 2 });
  y.lane(3, {});
  y.acts({ 0: { blocked: true, say: 'Blocked: which of ``` two, @someone?', refused: [{ tool_name: 'Bash', tool_use_id: 'a', tool_input: { command: 'make it' } }] }, 1: { noReview: true, say: 'The reviewer never came.' } });
  assert.equal(await y.run(), 0);
  // Step 2 was not begun, and the next lane was.
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1', '/slipway:build D3.1']);
  assert.deepEqual(y.events('stop').map((e) => [e.lane, e.reason]), [[2, 'step 1 is not built'], [3, 'step 1 is built and not reviewed']]);
  const notice = y.comments(2).at(-1);
  assert.match(notice, /^slipway auto: D2 stopped\n\nWhy:\n\n```\nstep 1 is not built\n```\n/);
  // In a block its own backticks do not end, where a forge names nobody.
  assert.match(notice, /^````\nBlocked: which of ``` two, @someone\?\n\nCalls it was refused:\n- Bash: make it\n````$/m);
  assert.match(notice, /To go on: `slipway auto D2`/);
  assert.equal(y.notices('stopped')[0].text.trim(), notice.trim());
  assert.equal(y.notices('stopped')[0].lane, 'd2');
  assert.match(y.comments(3).at(-1), /The reviewer never came\./);
  assert.match(y.notices('finished')[0].text, /Stopped:\n- D2 \(to-ready\): step 1 is not built\n- D3 \(to-ready\): step 1 is built and not reviewed\n/);

  // Stopped lanes are left alone; one that is named goes on, its owed review first.
  assert.equal(await y.run(), 0);
  assert.equal(y.prompts().length, 2);
  assert.equal(await y.run({ named: [3] }), 0);
  assert.deepEqual(y.prompts().slice(2), ['/slipway:build D3.1']);
  assert.equal(y.events('proof').length, 1);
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
