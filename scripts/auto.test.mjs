// How `slipway auto` opens a lane, merges the default branch in and builds its steps, in the yard of fixtures/yard.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { plan, read, yard } from './fixtures/yard.mjs';
import { RUNNER_LOCK, lockPath } from './lock.mjs';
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
