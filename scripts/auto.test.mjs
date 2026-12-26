import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { lines, plan, read, yard } from './fixtures/yard.mjs';
import { RUNNER_LOCK, lockPath } from './lock.mjs';
import { logEvent } from './queue.mjs';
import { git, slipway } from './testing.mjs';

const record = (n, rule) => `# ${n}. ${rule}\n\n- Status: accepted\n- Date: 2026-12-26\n- Supersedes: none\n\n## Context\n\nx\n\n## Rules\n\n- **${rule}.** Do it.\n`;

test('auto opens a lane, merges the default branch in and builds each step in its own session', async (t) => {
  const y = yard(t);
  y.lane(2, { steps: 2 });
  y.push('main', { 'src/other.txt': 'elsewhere\n' });
  assert.equal(await y.run(), 0, y.out.join('\n'));
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1', '/slipway:build D2.2']);
  // Each session is in the lane's worktree, which is on what origin has.
  for (const s of y.seen()) assert.equal(path.resolve(s.cwd), y.dir(2));
  assert.equal(git(y.dir(2), 'rev-parse', 'HEAD'), y.head(2));
  assert.deepEqual(y.subjects(2).slice(0, 5), ['feat(lane): D2.2 built', 'feat(lane): D2.1 built', "Merge branch 'main' into lane/D2", 'docs(plan): open D2', 'docs(plan): scope D2']);
  assert.match(git(y.dir(2), 'log', '--format=%B', '--grep=open D2'), /^\[skip ci\]$/m);
  assert.equal(read(y.dir(2), 'src/other.txt'), 'elsewhere\n');
  assert.match(read(y.dir(2), 'docs/plan/README.md'), /\| in progress/);
  // The operator's own checkout is as it was.
  assert.equal(git(y.repo, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git(y.repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(lockPath(y.repo, RUNNER_LOCK)), false);
});

test('a conflict in the ledger or a digest is regenerated, and any other goes to a session', async (t) => {
  const y = yard(t);
  y.lane(2, {}, { 'docs/adr/0011-two.md': record('0011', 'Two') });
  y.push('main', { 'docs/plan/D9.md': plan(9, { autonomy: 'off' }), 'docs/adr/0010-main.md': record('0010', 'Main') });
  assert.equal(await y.run(), 0);
  assert.deepEqual(y.prompts(), ['/slipway:build D2.1'], y.out.join('\n'));
  assert.ok(y.out.some((l) => /regenerated .*docs\/plan\/README\.md/.test(l) && l.includes('docs/rules/general.md')), y.out.join('\n'));
  const rules = read(y.dir(2), 'docs/rules/general.md');
  assert.ok(rules.includes('**Main.**') && rules.includes('**Two.**') && !rules.includes('<<<<'));
  assert.match(read(y.dir(2), 'docs/plan/README.md'), /\[D2\][\s\S]*\[D9\]/);
  assert.equal(slipway(y.dir(2), ['digest', '--check']).code, 0);
  assert.equal(slipway(y.dir(2), ['ledger', 'generate', '--check']).code, 0);

  // A file somebody has to read: the merge is a fix-forward, reviewed as one; and one no session could make.
  const z = yard(t);
  z.lane(2, {}, { 'src/shared.txt': 'lane\n' });
  z.lane(3, {}, { 'src/shared.txt': 'lane 3\n' });
  z.push('main', { 'src/shared.txt': 'main again\n' });
  z.acts({ 2: { noFix: true, say: 'The two cannot both hold.' } });
  assert.equal(await z.run(), 0);
  assert.deepEqual(z.prompts(), ['/slipway:build D2 --fix', '/slipway:build D2.1', '/slipway:build D3 --fix'], z.out.join('\n'));
  assert.match(z.seen()[0].fixText, /^Merge origin\/main into this branch\.[\s\S]*^- src\/shared\.txt$/m);
  assert.equal(read(z.dir(2), 'src/shared.txt'), 'both\n');
  assert.deepEqual(z.events('stop').map((e) => [e.lane, e.reason]), [[3, 'a fix-forward was asked for, and no commit was made']]);
  assert.equal(git(z.dir(3), 'status', '--porcelain'), '', 'no merge is left half done');
});

test('a to-ready lane ends with a comment and its proof, before any ship commit', async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.lane(3, { autonomy: 'to-merge' });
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
  assert.match(y.comments(3).at(-1), /The runner does not merge yet/);
  // No ship commit: no version, no shipped row, nothing on main.
  assert.match(read(y.dir(2), 'docs/plan/D2.md'), /- Status: in progress/);
  assert.equal(y.subjects(2)[0], 'feat(lane): D2.1 built');
  assert.equal(git(y.repo, 'rev-list', '--count', 'refs/remotes/origin/main'), '2');
  const [end] = y.notices('finished');
  assert.match(end.text, /^slipway auto ended: no lane left that can start\n\nReady:\n- D2 \(to-ready\): [^\n]*\n- D3 \(to-merge\): [^\n]*\n\nWaiting for another lane:\n- D4 \(to-ready\): for D2\n\nCost at list prices: \$2\.00 \(D2 \$1\.00, D3 \$1\.00\)\n$/);
  assert.equal(y.out.at(-1), end.text.trim());

  // Again: nothing is proved or told twice.
  const told = y.notices().length;
  assert.equal(await y.run(), 0);
  assert.equal(y.gates().length, 2);
  assert.equal(y.notices().length, told + 1, 'the end of the run alone');
});

test('with CI on the run on the pushed head is waited for, and a red one is fixed forward', async (t) => {
  const y = yard(t, { forge: 'github' });
  y.lane(2, { ci: 'on' });
  y.lane(3, { ci: 'at-ship' });
  // A forge whose runs start late, are red until the lane has a fix, and whose comments are kept in a file.
  const fake = path.join(y.parent, 'gh.mjs');
  writeFileSync(
    fake,
    `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [a, b, ...args] = process.argv.slice(2);
const at = (f) => ${JSON.stringify(`${y.parent}/`)} + f;
const has = (flag) => args[args.indexOf(flag) + 1];
const file = at('comments-' + (b === 'list' || b === 'create' ? 'x' : args[0]).replace(/\\W/g, '-'));
if (a === 'pr' && b === 'list') console.log(existsSync(at('pr-' + has('--head').replace(/\\W/g, '-'))) ? JSON.stringify([{ url: 'https://forge/pr/' + has('--head') }]) : '[]');
else if (a === 'pr' && b === 'create') { writeFileSync(at('pr-' + has('--head').replace(/\\W/g, '-')), ''); console.log('https://forge/pr/' + has('--head')); }
else if (a === 'pr' && b === 'comment') appendFileSync(file, JSON.stringify({ body: readFileSync(has('--body-file'), 'utf8'), viewerDidAuthor: true }) + '\\n');
else if (a === 'pr' && b === 'view' && has('--json') === 'comments') console.log(JSON.stringify({ comments: existsSync(file) ? readFileSync(file, 'utf8').trim().split('\\n').map((l) => JSON.parse(l)) : [] }));
else if (a === 'pr' && b === 'view') console.log(JSON.stringify({ number: 1, state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', url: 'https://forge/pr/' + args[0] }));
else if (a === 'run' && b === 'list') {
  const sha = has('--commit');
  const asked = at('run-' + sha);
  const n = existsSync(asked) ? readFileSync(asked, 'utf8').length : 0;
  appendFileSync(asked, '.');
  const fixed = execFileSync('git', ['log', '--format=%s', sha], { encoding: 'utf8' }).includes(' auto ');
  const run = (status, conclusion) => [{ headSha: sha, status, conclusion, url: 'https://forge/run/1', databaseId: 1 }];
  console.log(JSON.stringify(n === 0 ? [] : n === 1 ? run('in_progress', null) : run('completed', fixed ? 'success' : 'failure')));
} else if (a === 'run' && b === 'view') console.log('the failing log');
`,
  );
  process.env.SLIPWAY_GH = fake;
  t.after(() => delete process.env.SLIPWAY_GH);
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

test('auto goes on after being killed at any stage', async (t) => {
  const y = yard(t, { config: { lane: { setup: 'node ../setup.mjs' } } });
  writeFileSync(
    path.join(y.parent, 'setup.mjs'),
    `import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
const at = (f) => path.join(path.dirname(process.argv[1]), f);
appendFileSync(at('setups'), '.');
if (readFileSync(at('setups'), 'utf8').length === 1) process.kill(JSON.parse(readFileSync(at('repo/.git/slipway/auto.lock'), 'utf8')).pid, 'SIGKILL');
`,
  );
  // One lane, its runner killed again and again: a session killed counts as its whole cap, which the ship's share covers.
  y.lane(2, { steps: 3, header: ['- Spend: $1 per step, $50 for the ship'] });
  y.push('main', { 'src/other.txt': 'elsewhere\n' });
  y.acts({
    0: { half: 'src/d2/step1.txt', kill: 'start' }, // a file half written
    1: { kill: 'commit' }, // step 1 committed, not pushed
    3: { kill: 'push' }, // step 2 pushed, not reviewed
    5: { kill: 'end' }, // step 3 done, and nobody told the runner
    6: { kill: 'push' }, // the fix pushed, not reviewed
  });
  y.red(1);
  writeFileSync(path.join(y.parent, 'kill-gate'), '');
  let runs = 0;
  let killed = 0;
  while (y.notices('finished').length === 0 && runs < 200) {
    const r = slipway(y.repo, ['auto'], { env: y.env });
    // The lock names the session, which may have a moment to live.
    if (/another slipway auto runs/.test(r.stderr)) await sleep(100);
    else if (r.code !== 0) killed++;
    runs++;
  }
  assert.equal(killed, 7, 'in lane.setup, in five sessions and in the gate');
  assert.deepEqual(y.events('stop'), []);
  const [one, two, three] = [1, 2, 3].map((k) => `/slipway:build D2.${k}`);
  assert.deepEqual(y.prompts(), [one, one, one, two, two, three, '/slipway:build D2 --fix', '/slipway:build D2']);
  assert.equal(readFileSync(path.join(y.parent, 'setups'), 'utf8'), '..');
  // Each thing is done once, and told once.
  assert.deepEqual(y.subjects(2).slice(0, 7), ['fix(lane): D2 auto — what the output shows', ...[3, 2, 1].map((k) => `feat(lane): D2.${k} built`), "Merge branch 'main' into lane/D2", 'docs(plan): open D2', 'docs(plan): scope D2']);
  assert.deepEqual(y.comments(2).map((c) => c.split('\n')[0]), ['D2.1 reviewed: clean', 'D2.2 reviewed: clean', 'D2.3 reviewed: clean', 'D2 fix reviewed: clean', 'slipway auto: D2 is ready']);
  assert.deepEqual(y.events('proof').map((e) => e.head), [y.head(2)]);
  assert.equal(git(y.dir(2), 'status', '--porcelain'), '');
  assert.equal(y.events('session').length - y.events('session-end').length, 5);

  // Between the log and the notice.
  const log = path.join(y.repo, '.git', 'slipway', 'auto.jsonl');
  const gates = y.gates().length;
  writeFileSync(log, readFileSync(log, 'utf8').split('\n').filter((l) => !l.includes('"told"')).join('\n'));
  assert.equal(await y.run(), 0);
  assert.equal(y.notices('ready').length, 2);
  assert.equal(y.gates().length, gates);
});

test("a run cut off in the runner's own commits goes on from them", async (t) => {
  const y = yard(t);
  y.lane(2, {});
  y.lane(3, {});
  git(y.repo, 'fetch', '-q');
  for (const n of [2, 3]) {
    git(y.repo, 'worktree', 'add', '-q', '-b', `lane/D${n}`, y.dir(n), `origin/lane/D${n}`);
    assert.equal(slipway(y.dir(n), ['ledger', 'set', `D${n}`, 'in progress']).code, 0);
  }
  // D2 written and not committed, D3 committed and not pushed.
  git(y.dir(3), 'commit', '-q', '-a', '-m', 'docs(plan): open D3');
  for (const lane of [2, 3]) logEvent(y.repo, { lane, event: 'stage', stage: 'open', done: false });
  assert.equal(await y.run(), 0);
  for (const n of [2, 3]) assert.equal(y.subjects(n).filter((s) => s === `docs(plan): open D${n}`).length, 1, y.out.join('\n'));
  assert.deepEqual([y.events('stop').length, y.events('proof').length], [0, 2]);

  // A merge begun and not committed, on a branch the operator has moved.
  y.push('main', { 'src/more.txt': 'more\n' });
  y.push('lane/D3', { 'src/d3/note.txt': 'the operator\n' });
  git(y.dir(3), 'fetch', '-q', 'origin');
  git(y.dir(3), 'merge', '-q', '--ff-only', 'origin/lane/D3');
  git(y.dir(3), 'merge', '-q', '--no-ff', '--no-commit', 'origin/main');
  logEvent(y.repo, { lane: 3, event: 'stage', stage: 'merge-in', done: false });
  assert.equal(await y.run(), 0);
  assert.equal(y.events('proof').at(-1).head, y.head(3), y.out.join('\n'));
  assert.equal(y.subjects(3)[0], "Merge branch 'main' into lane/D3");
});

// On Windows what a process started ends with it, so no session outlives its runner there.
test('a session that outlives its runner keeps a second runner out', { skip: process.platform === 'win32' }, async (t) => {
  const y = yard(t);
  y.lane(2, {});
  const hold = path.join(y.parent, 'go');
  y.acts({ 0: { kill: 'start', hold } });
  assert.notEqual(slipway(y.repo, ['auto'], { env: y.env }).code, 0);
  await assert.rejects(y.run(), /another slipway auto runs in this clone/);
  writeFileSync(hold, '');
  for (let i = 0; ; i++) {
    try {
      assert.equal(await y.run(), 0);
      break;
    } catch (err) {
      if (err.code !== 'ELOCKED' || i > 100) throw err;
      await sleep(100);
    }
  }
  assert.equal(y.events('proof').length, 1);
});
