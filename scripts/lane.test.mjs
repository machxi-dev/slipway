import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { addEntry, findLane, laneStops, openLanes, overlapWarnings, overlaps, removeEntry, skillsFor } from './lane.mjs';
import { git, slipway, tempRepo } from './testing.mjs';

const PLAN = readFileSync(new URL('./fixtures/plan.md', import.meta.url), 'utf8');
/** The fixture plan's paths. */
const PATHS = 'src/refunds/**, src/api/**, web/refunds/**';
const read = (repo, p) => readFileSync(path.join(repo, p), 'utf8');
function ready(t) {
  const repo = tempRepo(t);
  assert.equal(slipway(repo, ['init', '--check', 'x']).code, 0);
  return repo;
}
const write = (repo, p, text) => {
  mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
  writeFileSync(path.join(repo, p), text);
};

/** ready(t), committed, with a bare origin that has main. */
function withOrigin(t) {
  const repo = ready(t);
  const origin = path.join(path.dirname(repo), 'origin.git');
  git(path.dirname(repo), 'init', '-q', '--bare', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', 'origin', 'main');
  return repo;
}

/** Commit files on a new branch from main and push it to origin, leaving neither the branch nor its remote ref here. */
function pushBranch(repo, branch, files) {
  git(repo, 'checkout', '-q', '-b', branch, 'main');
  for (const [p, text] of Object.entries(files)) write(repo, p, text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', branch);
  git(repo, 'push', '-q', 'origin', branch);
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'branch', '-q', '-D', branch);
  git(repo, 'update-ref', '-d', `refs/remotes/origin/${branch}`);
}

const planD = (n, status = 'in progress') => PLAN.replace('# D4.', `# D${n}.`).replace('in progress', status).replace('lane/D4', `lane/D${n}`);

test('globs overlap when one literal prefix starts the other; skills come from the areas a step reaches', (t) => {
  assert.ok(overlaps('apps/api/**', 'apps/api/src/x.ts'));
  assert.ok(overlaps('apps/**', 'apps/api/**'));
  assert.ok(!overlaps('apps/api/**', 'apps/web/**'));
  const config = { areas: { api: { paths: ['apps/api/**'], skills: ['api-conventions'] }, web: { paths: ['apps/web/**'], skills: ['web', 'api-conventions'] } } };
  assert.deepEqual(skillsFor(config, '`apps/web/x/**`, apps/api/y.ts'), ['api-conventions', 'web']);
  assert.deepEqual(skillsFor(config, 'docs/**'), []);
  const sql = { areas: { sql: { paths: ['**/*.sql'], skills: ['sql-conventions'] } } };
  assert.deepEqual(skillsFor(sql, 'src/ui/button.tsx'), []);
  assert.deepEqual(skillsFor(sql, 'db/migrations/**/*.sql'), ['sql-conventions']);
});

test('the lane comes from the branch, else from a plan whose Branch line names it (§14)', (t) => {
  const repo = ready(t);
  const config = loadConfig(repo);
  writeFileSync(path.join(repo, 'docs/plan/D4.md'), PLAN.replace('`lane/D4`', '`claude/given-branch`'));
  assert.throws(() => findLane(repo, config), /is not a lane; name the lane as D<n>/);
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  assert.equal(findLane(repo, config).n, 4);
  git(repo, 'checkout', '-q', '-b', 'claude/given-branch');
  const lane = findLane(repo, config);
  assert.equal(lane.n, 4);
  assert.equal(lane.branch, 'claude/given-branch');
  assert.equal(lane.planFile, 'docs/plan/D4.md');
  assert.equal(findLane(repo, config, 'D4.2').k, 2);
  assert.throws(() => findLane(repo, config, 'four'), /not a deliverable/);
});

test('the step brief prints each conventions skill\'s SKILL.md path, or that it is not found', (t) => {
  const repo = ready(t);
  const cfg = JSON.parse(read(repo, 'slipway.config.json'));
  cfg.areas = { api: { paths: ['src/api/**'], skills: ['api-conventions', 'plugin:elsewhere'] } };
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify(cfg));
  writeFileSync(path.join(repo, 'docs/plan/D4.md'), PLAN);
  mkdirSync(path.join(repo, '.claude/skills/api-conventions'), { recursive: true });
  writeFileSync(path.join(repo, '.claude/skills/api-conventions/SKILL.md'), '---\nname: api-conventions\n---\n\nHandlers are thin.\n');
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  let r = slipway(repo, ['lane', '--step', 'next']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /### 2\. The refund endpoint/);
  assert.match(r.stdout, /^Conventions skills:\n- api-conventions: \.claude\/skills\/api-conventions\/SKILL\.md\n- plugin:elsewhere: not found in \.claude\/skills$/m);
  assert.match(r.stdout, /^Decisions file: docs\/plan\/D4\.decisions\.md$/m);
  assert.match(slipway(repo, ['lane', '--step', '1']).stdout, /^Conventions skills: none$/m, 'a step that reaches no area');
  r = slipway(repo, ['lane']);
  assert.match(r.stdout, /^steps: 1 of 2 built; next: 2\. The refund endpoint$/m);
  assert.match(r.stdout, /^status: in progress; CI: at-ship$/m);
});

test('the step brief prints the plan\'s constraints', (t) => {
  const repo = ready(t);
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  write(repo, 'docs/plan/D4.md', PLAN.replace('## Done when', '## Constraints\n\n- No ceiling rises in this lane.\n- Amounts are cents ([0003](../adr/0003-money.md)).\n\n## Done when'));
  let r = slipway(repo, ['lane', '--step', '2']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Refund part of an order\.\n\n## Constraints\n\n- No ceiling rises in this lane\.\n- Amounts are cents \(\[0003\]\(\.\.\/adr\/0003-money\.md\)\)\.\n\n### 2\. The refund endpoint\n/m, 'after the header, before the step');
  assert.doesNotMatch(r.stdout, /## Done when|### 1\./, 'and nothing else of the plan');
  // The template's section, left as a comment, is not printed.
  write(repo, 'docs/plan/D4.md', PLAN.replace('## Done when', '## Constraints\n\n<!-- One bullet each, citing the record it comes from. -->\n\n## Done when'));
  r = slipway(repo, ['lane', '--step', '2']);
  assert.doesNotMatch(r.stdout, /Constraints|One bullet/);
  assert.match(r.stdout, /^Refund part of an order\.\n\n### 2\. The refund endpoint\n/m);
});

/** ready(t), committed, with lane/D4 checked out and the fixture plan, `change`d, on it. */
function laneWithPlan(t, change = (text) => text) {
  const repo = ready(t);
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  write(repo, 'docs/plan/D4.md', change(PLAN));
  commit(repo, 'plan');
  return repo;
}

test("lane --ci writes the plan's CI line and nothing else", (t) => {
  const repo = laneWithPlan(t, (text) => text.replaceAll('\n', '\r\n'));
  const before = read(repo, 'docs/plan/D4.md');
  const head = git(repo, 'rev-parse', 'HEAD');
  let r = slipway(repo, ['lane', 'D4', '--ci', 'on']);
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, 'wrote docs/plan/D4.md\nnot committed: docs/plan/D4.md\n', '']);
  // The plan also says "- CI: at-ship." under "Asked at scope": that is the answer then, and stays.
  assert.equal(read(repo, 'docs/plan/D4.md'), before.replace('- CI: at-ship\r\n- Branch', '- CI: on\r\n- Branch'));
  assert.equal(git(repo, 'status', '--porcelain').trim(), 'M docs/plan/D4.md', 'no other file, and nothing staged');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head, 'it commits nothing');
  assert.match(slipway(repo, ['lane']).stdout, /; CI: on$/m);
  r = slipway(repo, ['lane', '--ci', 'at-ship']);
  assert.equal(r.stdout, 'wrote docs/plan/D4.md\n', 'the lane from the branch; the value is the last commit\'s again');
  assert.equal(read(repo, 'docs/plan/D4.md'), before);
  r = slipway(repo, ['lane', '--ci=at-ship']);
  assert.deepEqual([r.code, r.stdout], [0, 'unchanged docs/plan/D4.md: CI is at-ship already\n']);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('lane --ci says what a run that was cut off left to commit, and keeps a note', (t) => {
  const repo = laneWithPlan(t);
  const ci = (value) => {
    const { code, stdout, stderr } = slipway(repo, ['lane', '--ci', value]);
    assert.equal(code, 0, stderr);
    return stdout;
  };
  const same = 'unchanged docs/plan/D4.md: CI is off already\n';
  ci('off');
  assert.equal(ci('off'), `${same}not committed: docs/plan/D4.md\n`);
  commit(repo, 'docs(plan): D4 CI off');
  assert.equal(ci('off'), same);
  // As docs-check reads the line: its first word.
  write(repo, 'docs/plan/D4.md', PLAN.replace('- CI: at-ship\n- Branch', '- CI: off (runs cost money)\n- Branch'));
  commit(repo, 'a note');
  assert.equal(ci('off'), same);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('lane --ci refuses a plan with another change that is not committed', (t) => {
  const repo = laneWithPlan(t);
  const ticked = PLAN.replace('- [ ] Built', '- [x] Built');
  // Also with the value there already, since the caller would commit the file.
  for (const text of [ticked, ticked.replace('- CI: at-ship\n- Branch', '- CI: off\n- Branch'), PLAN.replace('- CI: at-ship\n', '- CI: at-ship\n- Autonomy: to-merge\n')]) {
    write(repo, 'docs/plan/D4.md', text);
    for (const stage of [false, true]) {
      if (stage) git(repo, 'add', '-A');
      const r = slipway(repo, ['lane', '--ci', 'off']);
      assert.deepEqual([r.code, r.stdout], [2, '']);
      assert.match(r.stderr, /docs\/plan\/D4\.md has changes beside its "- CI:" line that are not committed/);
      assert.equal(read(repo, 'docs/plan/D4.md'), text);
    }
  }
  // One that no commit has yet is all such a change.
  git(repo, 'rm', '-q', '--cached', 'docs/plan/D4.md');
  git(repo, 'commit', '-q', '-m', 'no plan');
  assert.equal(slipway(repo, ['lane', '--ci', 'off']).code, 2);
});

test('lane --ci refuses an unknown value, a shipped lane, and anything but off under forge none', (t) => {
  const repo = laneWithPlan(t);
  const refuses = (why, ...args) => {
    const before = read(repo, 'docs/plan/D4.md');
    const r = slipway(repo, ['lane', ...args]);
    assert.equal(r.code, 2, args.join(' '));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, why);
    assert.equal(read(repo, 'docs/plan/D4.md'), before);
  };
  for (const value of ['sometimes', 'ON', '']) refuses(/--ci must be one of on, at-ship, off/, `--ci=${value}`);
  refuses(/--ci needs a value/, '--ci');
  for (const other of [['--stops'], ['--overlap'], ['--step', '2']]) refuses(/--ci goes with no other option/, '--ci', 'off', ...other);
  refuses(/--ci is of a whole lane; name it as D4/, 'D4.2', '--ci', 'off');
  // Another checkout's copy of the plan is not the one the lane's steps read.
  git(repo, 'checkout', '-q', '-b', 'elsewhere');
  refuses(/lane\/D4 is not checked out here; run it in the checkout of D4: .*-D4/, 'D4', '--ci', 'off');
  git(repo, 'checkout', '-q', 'lane/D4');
  write(repo, 'docs/plan/D4.md', PLAN.replace('- CI: at-ship\n- Branch', '- Branch'));
  refuses(/docs\/plan\/D4\.md has no "- CI:" line/, '--ci', 'off');
  write(repo, 'docs/plan/D4.md', PLAN.replace('in progress', 'shipped 2026-12-01'));
  refuses(/D4 is shipped/, '--ci', 'off');
  write(repo, 'docs/plan/D4.md', PLAN);
  const config = JSON.parse(read(repo, 'slipway.config.json'));
  write(repo, 'slipway.config.json', JSON.stringify({ ...config, forge: 'none', ci: { default: 'off' } }));
  for (const value of ['on', 'at-ship']) refuses(/--ci must be off when forge is none/, '--ci', value);
  assert.equal(slipway(repo, ['lane', '--ci', 'off']).code, 0);
  assert.match(read(repo, 'docs/plan/D4.md'), /^- CI: off$/m);
});

test('the next deliverable counts the plans on the remote\'s lane branches', (t) => {
  const repo = withOrigin(t);
  assert.equal(slipway(repo, ['ledger', 'next']).stdout.trim(), 'D1');
  const roadmap = read(repo, 'docs/plan/ROADMAP.md').replace('## Candidates', '### D5 — Five\n\n## Candidates');
  pushBranch(repo, 'lane/D2', { 'docs/plan/D2.md': planD(2, 'planned'), 'docs/plan/ROADMAP.md': roadmap });
  pushBranch(repo, 'lane/D3', {});
  pushBranch(repo, 'topic/D40', { 'docs/plan/D40.md': planD(40) });
  assert.equal(git(repo, 'branch', '--list', '-r', 'origin/lane/*'), '', 'nothing here before the fetch');
  assert.equal(slipway(repo, ['ledger', 'next']).stdout.trim(), 'D6', 'the roadmap entry on lane/D2; D40 on topic/D40 names lane/D40, not it');
  // A branch the pattern does not match is a lane when a plan on it names it (§14).
  pushBranch(repo, 'claude/given', { 'docs/plan/D7.md': planD(7).replace('`lane/D7`', '`claude/given`') });
  assert.equal(slipway(repo, ['ledger', 'next']).stdout.trim(), 'D8');
  pushBranch(repo, 'lane/D9', {});
  git(repo, 'remote', 'set-url', 'origin', path.join(path.dirname(repo), 'gone.git'));
  assert.equal(slipway(repo, ['ledger', 'next']).stdout.trim(), 'D8', 'a failed fetch reads the refs already here');
  // The remote goes and its refs stay: nothing is read without an origin.
  git(repo, 'config', '--remove-section', 'remote.origin');
  assert.notEqual(git(repo, 'branch', '--list', '-r', 'origin/lane/*'), '');
  assert.equal(slipway(repo, ['ledger', 'next']).stdout.trim(), 'D1', 'no remote, nothing read');
});

test('the ledger verbs add, open and ship a row, and the plan’s Status follows', (t) => {
  const repo = ready(t);
  assert.equal(slipway(repo, ['ledger', 'add', 'Refunds', '--scope', 'Refund part of an order.']).stdout.trim(), 'D1');
  assert.match(read(repo, 'docs/plan/ROADMAP.md'), /## Planned\n\n<!--[^]*-->\n\n### D1 — Refunds\n\nRefund part of an order\.\n\n## Candidates/);
  writeFileSync(path.join(repo, 'docs/plan/D1.md'), PLAN.replace('# D4.', '# D1.').replace('in progress', 'planned'));
  assert.equal(slipway(repo, ['ledger', 'set', 'D1', 'in progress']).stdout, 'wrote docs/plan/README.md\nwrote docs/plan/D1.md\n', 'names each file to commit');
  assert.match(read(repo, 'docs/plan/README.md'), /^\| \[D1\]\(D1\.md\) \| Refunds \| in progress \|$/m);
  assert.match(read(repo, 'docs/plan/D1.md'), /^- Status: in progress$/m);
  assert.equal(slipway(repo, ['ledger', 'set', 'D1', 'shipped']).code, 2);
  assert.equal(slipway(repo, ['ledger', 'ship', 'D1', '--pr', 'https://x/pull/3', '--date', '2026-11-27']).stdout, 'wrote docs/plan/SHIPPED.md\nwrote docs/plan/README.md\nwrote docs/plan/D1.md\nwrote docs/plan/ROADMAP.md\n');
  assert.doesNotMatch(read(repo, 'docs/plan/README.md'), /Refunds/);
  assert.match(read(repo, 'docs/plan/SHIPPED.md'), /^\| \[D1\]\(D1\.md\) \| Refunds \| 2026-11-27 \| https:\/\/x\/pull\/3 \|$/m);
  assert.match(read(repo, 'docs/plan/D1.md'), /^- Status: shipped 2026-11-27$/m);
  assert.match(read(repo, 'docs/plan/ROADMAP.md'), /## Planned\n\n<!--[^]*-->\n\n## Candidates/, 'the shipped row leaves the roadmap');
  assert.equal(slipway(repo, ['ledger', 'next']).stdout.trim(), 'D2');
});

test('scope warns when an open lane names the same record, or both add migrations (§4.2)', (t) => {
  const repo = ready(t);
  const config = loadConfig(repo);
  writeFileSync(path.join(repo, 'docs/plan/D4.md'), PLAN.replace('- CI:', '- Migrations: yes\n- CI:'));
  writeFileSync(path.join(repo, 'docs/plan/D6.md'), PLAN.replace('# D4.', '# D6.').replace('in progress', 'planned').replace('- CI:', '- Migrations: yes\n- CI:'));
  assert.deepEqual(overlapWarnings(repo, config, 6), [
    'D6 and D4 (in progress) both name 0003-money.md, 0005-queue.md',
    `D6 and D4 (in progress) share paths: ${PATHS}`,
    'D6 and D4 (in progress) both add migrations',
  ]);
  // Any answer but a plain no is read as a yes, as the stop check reads it (record 0005).
  writeFileSync(path.join(repo, 'docs/plan/D4.md'), PLAN.replace('- CI:', '- Migrations: adds a table\n- CI:'));
  assert.equal(overlapWarnings(repo, config, 6).at(-1), 'D6 and D4 (in progress) both add migrations');
  writeFileSync(path.join(repo, 'docs/plan/D4.md'), PLAN.replace('- CI:', '- Migrations: no\n- CI:'));
  assert.doesNotMatch(overlapWarnings(repo, config, 6).join('\n'), /migrations/);
});

test('the overlap warning reads open plans on the remote\'s lane branches', (t) => {
  const repo = withOrigin(t);
  const config = loadConfig(repo);
  const migrating = (text) => text.replace('- CI:', '- Migrations: yes\n- CI:');
  pushBranch(repo, 'lane/D4', { 'docs/plan/D4.md': migrating(planD(4)) });
  pushBranch(repo, 'lane/D5', { 'docs/plan/D5.md': planD(5, 'planned') });
  // A copy of another lane's plan on a lane branch is not that lane's: lane/D7's own plan is.
  pushBranch(repo, 'lane/D7', { 'docs/plan/D7.md': planD(7, 'shipped 2026-11-27'), 'docs/plan/D8.md': planD(8) });
  // A branch the pattern does not match: its plan that names it is read, its plan that names another branch is not.
  pushBranch(repo, 'claude/given', { 'docs/plan/D9.md': planD(9).replace('`lane/D9`', '`claude/given`'), 'docs/plan/D10.md': planD(10) });
  write(repo, 'docs/plan/D6.md', migrating(planD(6, 'planned')));
  const expected = [
    'D6 and D4 (in progress) both name 0003-money.md, 0005-queue.md',
    `D6 and D4 (in progress) share paths: ${PATHS}`,
    'D6 and D4 (in progress) both add migrations',
    'D6 and D5 (planned) both name 0003-money.md, 0005-queue.md',
    `D6 and D5 (planned) share paths: ${PATHS}`,
    'D6 and D9 (in progress) both name 0003-money.md, 0005-queue.md',
    `D6 and D9 (in progress) share paths: ${PATHS}`,
  ];
  assert.deepEqual(overlapWarnings(repo, config, 6), expected);
  write(repo, 'docs/plan/D4.md', migrating(planD(4)));
  assert.deepEqual(overlapWarnings(repo, config, 6), expected, 'found here and on its branch, it counts once');
  const r = slipway(repo, ['lane', 'D6', '--overlap']);
  assert.equal(r.stdout, expected.map((w) => `warning: ${w}\n`).join(''));
});

/** D<n>'s plan, planned, with its own header lines, no records and one unbuilt step on these paths. */
const scoped = (n, paths, ...lines) =>
  [`# D${n}. Lane ${n}`, '', '- Status: planned', '- Records: none', '- CI: off', `- Branch: \`lane/D${n}\``, ...lines, '', 'A goal.', '', '## Steps', '', '### 1. Build', '', '- [ ] Built', '- Done when: a test passes', `- Paths: ${paths}`, ''].join('\n');

test('lane --overlap names scoped lanes that share a path, and is quiet when one needs the other', (t) => {
  const repo = withOrigin(t);
  pushBranch(repo, 'lane/D2', { 'docs/plan/D2.md': scoped(2, '`src/api/**`, `lib/{a,b}.mjs`') });
  pushBranch(repo, 'lane/D3', { 'docs/plan/D3.md': scoped(3, '`src/web/**`') });
  pushBranch(repo, 'lane/D4', { 'docs/plan/D4.md': scoped(4, '`src/api/**`', '- Needs: D5') });
  pushBranch(repo, 'lane/D5', { 'docs/plan/D5.md': scoped(5, '`src/api/**`', '- Needs: D6') });
  pushBranch(repo, 'lane/D7', { 'docs/plan/D7.md': scoped(7, '`src/api/**`').replace('planned', 'shipped 2026-12-01') });
  const overlap = (...lines) => {
    write(repo, 'docs/plan/D6.md', scoped(6, '`src/api/refund.mjs`, `lib/*.mjs`, `README.md`', ...lines));
    const r = slipway(repo, ['lane', 'D6', '--overlap']);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  // D5 needs D6, and so D4 does; a shipped lane is no overlap.
  assert.equal(overlap(), 'warning: D6 and D2 (planned) share paths: src/api/refund.mjs with src/api/**, lib/*.mjs with lib/a.mjs, lib/*.mjs with lib/b.mjs\n');
  assert.equal(overlap('- Needs: D2'), '');
});

/** withOrigin, on lane/D4 with a plan of these header lines and paths, committed; `src/a.mjs` changed. */
function laneD4(t, paths, ...lines) {
  const repo = withOrigin(t);
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  write(repo, 'docs/plan/D4.md', scoped(4, paths, ...lines));
  write(repo, 'src/a.mjs', 'a\n');
  commit(repo, 'step 1');
  return repo;
}
const commit = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
};
const stops = (repo, ...lane) => {
  const { code, stdout, stderr } = slipway(repo, ['lane', ...lane, '--stops']);
  assert.equal(stderr, '');
  return { code, lines: stdout.split('\n').filter(Boolean) };
};

test("lane --stops names an open decision line, a file outside the plan's paths and a stop path", (t) => {
  const repo = laneD4(t, '`src/**`', '- Autonomy: to-merge');
  assert.deepEqual(stops(repo), { code: 0, lines: [] });
  write(repo, 'docs/plan/D4.decisions.md', '# D4 decisions\n\n- Provisional (D4.1): took A; declined B; overturning costs C.\n- Owed (D4.1): a page. Paid D4.2\n- A note.\n');
  write(repo, 'lib/x y.mjs', 'x\n');
  write(repo, 'hooks/hooks.json', '{}\n');
  commit(repo, 'step 2');
  const found = [
    'stop: docs/plan/D4.decisions.md:3: an open decision line: - Provisional (D4.1): took A; declined B; overturning costs C.',
    'stop: docs/plan/D4.decisions.md:5: a line in no known shape: - A note.',
    'stop: hooks/hooks.json is changed, and is in hooks/**, a stop path',
    "stop: lib/x y.mjs is changed, and no step's Paths names it",
  ];
  assert.deepEqual(stops(repo), { code: 1, lines: found });
  // From a checkout of another branch, the lane is read from its branch.
  git(repo, 'checkout', '-q', 'main');
  assert.deepEqual(stops(repo, 'D4'), { code: 1, lines: found });
});

test('lane --stops reads what is moved, deleted, not committed or not in the checkout', (t) => {
  const repo = withOrigin(t);
  write(repo, 'hooks/old.mjs', 'a file long enough to be seen as moved\n');
  write(repo, 'lib/gone.mjs', 'x\n');
  commit(repo, 'files');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-q', '-b', 'lane/D4');
  write(repo, 'docs/plan/D4.md', scoped(4, 'src/**', '- Autonomy: to-merge'));
  mkdirSync(path.join(repo, 'src'));
  git(repo, 'mv', 'hooks/old.mjs', 'src/old.mjs');
  git(repo, 'rm', '-q', 'lib/gone.mjs');
  commit(repo, 'move');
  const moved = ['stop: hooks/old.mjs is changed, and is in hooks/**, a stop path', "stop: lib/gone.mjs is changed, and no step's Paths names it"];
  assert.deepEqual(stops(repo), { code: 1, lines: moved });
  write(repo, 'slipway.budget.json', '{}\n');
  write(repo, 'new.txt', 'x\n');
  assert.deepEqual(stops(repo).lines, [...moved, "stop: new.txt is changed, and no step's Paths names it", 'stop: slipway.budget.json is changed, and is a stop path']);
  git(repo, 'checkout', '-q', '--', 'slipway.budget.json');
  rmSync(path.join(repo, 'new.txt'));
  // Where origin has the branch, that is what would merge, and a session elsewhere reads it.
  git(repo, 'push', '-q', 'origin', 'lane/D4');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'branch', '-q', '-D', 'lane/D4');
  assert.deepEqual(stops(repo, 'D4'), { code: 1, lines: moved });
  // A copy of the plan with no branch to read its changes from is no proof that there are none.
  git(repo, 'push', '-q', 'origin', '--delete', 'lane/D4');
  write(repo, 'docs/plan/D4.md', scoped(4, 'src/**', '- Autonomy: to-merge'));
  assert.deepEqual(stops(repo, 'D4'), { code: 1, lines: ['stop: the files it changes cannot be read: its branch lane/D4 is neither here nor on origin'] });
  const none = slipway(repo, ['lane', 'D5', '--stops']);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /D5 has no plan at docs\/plan\/D5\.md/);
  assert.equal(slipway(repo, ['lane', 'D4', '--stops', '--overlap']).code, 2);
});

test("lane --stops leaves out the lane's own documents and what a merge of the default branch brought", (t) => {
  const repo = laneD4(t, '`src/**`', '- Autonomy: to-merge');
  write(repo, 'docs/plan/D4.md', read(repo, 'docs/plan/D4.md').replace('- Records: none', '- Records: [0003](../adr/0003-money.md)'));
  for (const f of ['docs/plan/D4.decisions.md', 'docs/plan/README.md', 'docs/adr/0003-money.md', 'docs/adr/README.md', 'docs/rules/general.md']) write(repo, f, '# Changed\n');
  commit(repo, 'documents');
  git(repo, 'checkout', '-q', 'main');
  write(repo, 'hooks/hooks.json', '{}\n');
  write(repo, 'lib/theirs.mjs', 'x\n');
  commit(repo, 'another lane');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-q', 'lane/D4');
  assert.deepEqual(stops(repo), { code: 0, lines: [] }, 'behind the default branch');
  git(repo, 'merge', '-q', '--no-edit', 'main');
  assert.deepEqual(stops(repo), { code: 0, lines: [] }, 'and after merging it in');
  // A record the plan does not name is not its own; what the lane does to a merged file is.
  write(repo, 'docs/adr/0009-other.md', '# 0009. Other\n');
  write(repo, 'hooks/hooks.json', '{ }\n');
  commit(repo, 'more');
  assert.deepEqual(stops(repo).lines, ["stop: docs/adr/0009-other.md is changed, and no step's Paths names it", 'stop: hooks/hooks.json is changed, and is in hooks/**, a stop path']);
});

test('lane --stops exits 1 for a to-merge lane with a reason and 0 for a to-ready one', (t) => {
  const repo = laneD4(t, '`src/**`, `.github/**`', '- Migrations: yes', '- Autonomy: to-merge');
  const reason = 'stop: docs/plan/D4.md:7: migrations';
  const wide = "warning: docs/plan/D4.md:18: step 1's path .github/** may reach a stop path: .github/workflows/**, .github/actions/**";
  const text = read(repo, 'docs/plan/D4.md');
  const as = (from, to) => {
    write(repo, 'docs/plan/D4.md', text.replace(from, to));
    return stops(repo);
  };
  assert.deepEqual(stops(repo), { code: 1, lines: [reason, wide] });
  assert.deepEqual(as('to-merge', 'to-ready'), { code: 0, lines: [reason, wide] });
  assert.deepEqual(as('to-merge', 'off'), { code: 0, lines: [reason, wide] });
  assert.deepEqual(as('- Migrations: yes', '- Migrations: no'), { code: 0, lines: [wide] }, 'a warning alone');
  assert.deepEqual(as('- [ ] Built', '- [x] Built'), { code: 1, lines: [reason] }, 'once a step is built, its files tell');
  // A value that cannot be read may have been meant as to-merge.
  assert.deepEqual(as('Autonomy: to-merge', 'Autonomy: to-main'), { code: 1, lines: ['stop: docs/plan/D4.md:8: Autonomy must be one of off, to-ready, to-merge', reason, wide] });
});

test('lane --stops names a need that is unknown, circular or not to-merge', (t) => {
  const repo = laneD4(t, '`src/**`', '- Autonomy: to-merge', '- Needs: D2, D3, D5, D6, D8, D9');
  const at = 'docs/plan/D4.md:8:';
  assert.deepEqual(stops(repo), { code: 1, lines: ['D2', 'D3', 'D5', 'D6', 'D8', 'D9'].map((d) => `stop: ${at} it needs ${d}, which no ledger row, plan or shipped row names`) });
  // main has moved on since the lane was cut: D2 has shipped there. D8 is a row on another lane's branch.
  git(repo, 'checkout', '-q', 'main');
  write(repo, 'docs/plan/SHIPPED.md', `${read(repo, 'docs/plan/SHIPPED.md').trimEnd()}\n| D2 | Two | 2026-12-01 | |\n`);
  commit(repo, 'ship D2');
  git(repo, 'push', '-q', 'origin', 'main');
  const roadmap = read(repo, 'docs/plan/ROADMAP.md').replace('## Candidates', '### D8 — Eight\n\n## Candidates');
  pushBranch(repo, 'lane/D3', { 'docs/plan/D3.md': scoped(3, 'a', '- Autonomy: to-ready'), 'docs/plan/ROADMAP.md': roadmap });
  pushBranch(repo, 'lane/D5', { 'docs/plan/D5.md': scoped(5, 'a') });
  pushBranch(repo, 'lane/D6', { 'docs/plan/D6.md': scoped(6, 'a', '- Autonomy: to-merge') });
  pushBranch(repo, 'lane/D9', { 'docs/plan/D9.md': scoped(9, 'a', '- Autonomy: to-merge') });
  git(repo, 'checkout', '-q', 'lane/D4');
  const waits = [
    `warning: ${at} it needs D3, which is to-ready; this lane waits until the operator ships that one`,
    `warning: ${at} it needs D5, which is off; this lane waits until the operator ships that one`,
    `warning: ${at} it needs D8, which has no plan yet; this lane waits until that one has shipped`,
  ];
  assert.deepEqual(stops(repo), { code: 0, lines: waits });
  // A circle, through another lane, on the branches origin has.
  pushBranch(repo, 'lane/D10', { 'docs/plan/D10.md': scoped(10, 'a', '- Autonomy: to-merge', '- Needs: D4') });
  git(repo, 'checkout', '-q', 'lane/D4');
  write(repo, 'docs/plan/D4.md', read(repo, 'docs/plan/D4.md').replace(/- Needs: .*/, '- Needs: D9, D10'));
  assert.deepEqual(stops(repo), { code: 1, lines: [`stop: ${at} its needs go in a circle: D4, D10, D4`] });
});

/** The files of D<n>'s ship commit: its plan marked shipped, and its row in SHIPPED.md. */
const shipCommit = (repo, n, plan) => ({
  [`docs/plan/D${n}.md`]: plan.replace('Status: planned', 'Status: shipped 2026-12-26'),
  'docs/plan/SHIPPED.md': `${read(repo, 'docs/plan/SHIPPED.md').trimEnd()}\n| D${n} | Lane ${n} | 2026-12-26 | |\n`,
});

test('lane --stops takes a lane as merged by the default branch, not by its ship commit', (t) => {
  const repo = laneD4(t, '`src/**`', '- Autonomy: to-merge', '- Needs: D5, D99');
  const at = 'docs/plan/D4.md:8:';
  const unknown = `stop: ${at} it needs D99, which no ledger row, plan or shipped row names`;
  const waits = `warning: ${at} it needs D5, which is to-ready; this lane waits until the operator ships that one`;
  git(repo, 'checkout', '-q', 'main');
  pushBranch(repo, 'lane/D5', shipCommit(repo, 5, scoped(5, 'a', '- Autonomy: to-ready')));
  git(repo, 'checkout', '-q', 'lane/D4');
  assert.deepEqual(stops(repo), { code: 1, lines: [unknown, waits] }, "D5's ship commit is pushed and not merged");
  // The lane's own ship commit takes none of its reasons away, in its checkout or from elsewhere.
  const plan = read(repo, 'docs/plan/D4.md');
  for (const [p, text] of Object.entries(shipCommit(repo, 4, plan))) write(repo, p, text);
  commit(repo, 'ship D4');
  assert.deepEqual(stops(repo), { code: 1, lines: [unknown, waits] }, 'after its own ship commit');
  git(repo, 'checkout', '-q', 'main');
  assert.deepEqual(stops(repo, 'D4'), { code: 1, lines: [unknown, waits] });
  // Once D5's row is on the default branch it has merged.
  for (const [p, text] of Object.entries(shipCommit(repo, 5, scoped(5, 'a', '- Autonomy: to-ready')))) write(repo, p, text);
  commit(repo, 'merge D5');
  git(repo, 'push', '-q', 'origin', 'main');
  assert.deepEqual(stops(repo, 'D4'), { code: 1, lines: [unknown] });
  // A circle stands after the ship commit too.
  pushBranch(repo, 'lane/D6', { 'docs/plan/D6.md': scoped(6, 'a', '- Autonomy: to-merge', '- Needs: D4') });
  git(repo, 'checkout', '-q', 'lane/D4');
  write(repo, 'docs/plan/D4.md', read(repo, 'docs/plan/D4.md').replace('D5, D99', 'D6'));
  assert.deepEqual(stops(repo), { code: 1, lines: [`stop: ${at} its needs go in a circle: D4, D6, D4`] });
});

test("the open lanes are read from origin's branches, not from the checkout", (t) => {
  const repo = laneD4(t, '`src/**`', '- Autonomy: to-merge');
  const config = loadConfig(repo);
  git(repo, 'push', '-q', 'origin', 'lane/D4');
  write(repo, 'docs/plan/D4.decisions.md', '- Provisional (D4.1): took A; declined B; overturning costs C.\n');
  write(repo, 'docs/plan/D5.md', scoped(5, 'a', '- Autonomy: to-merge'));
  commit(repo, 'not pushed');
  // Two branches hold a plan for D6: the one the plan names is the lane's.
  const six = scoped(6, 'a').replace('lane/D6', 'topic/six');
  git(repo, 'checkout', '-q', 'main');
  pushBranch(repo, 'lane/D6', { 'docs/plan/D6.md': six.replace('A goal.', 'An old goal.') });
  pushBranch(repo, 'topic/six', { 'docs/plan/D6.md': six });
  git(repo, 'checkout', '-q', 'lane/D4');
  const { found, known, lanes } = openLanes(repo, config);
  assert.deepEqual(found.map((l) => [l.n, l.branch, l.status]), [[4, 'lane/D4', 'planned'], [6, 'topic/six', 'planned']]);
  assert.deepEqual(laneStops(repo, config, found[0], { lanes, known }).stops, []);
  assert.equal(laneStops(repo, config, findLane(repo, config)).stops.length, 1, 'the checkout has an open line');
});

test('a row is never lost when SHIPPED.md cannot take it', (t) => {
  const repo = ready(t);
  slipway(repo, ['ledger', 'add', 'Refunds']);
  writeFileSync(path.join(repo, 'docs/plan/SHIPPED.md'), '# Shipped, by hand\n');
  const r = slipway(repo, ['ledger', 'ship', 'D1']);
  assert.equal(r.code, 1);
  assert.match(read(repo, 'docs/plan/README.md'), /\| D1 \| Refunds \| planned \|/);
});

test('the table follows the plans: scope links a row, a row with no plan cannot open (§4.7)', (t) => {
  const repo = ready(t);
  slipway(repo, ['ledger', 'add', 'Refunds']);
  let r = slipway(repo, ['ledger', 'set', 'D1', 'in progress']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /D1 has no plan yet; \/slipway:scope writes docs\/plan\/D1\.md first/);
  assert.match(slipway(repo, ['ledger', 'set', 'D9', 'planned']).stderr, /no row D9: no open plan docs\/plan\/D9\.md and no "### D9 — <title>" entry/);
  writeFileSync(path.join(repo, 'docs/plan/D1.md'), PLAN.replace('# D4. Refunds', '# D1. Partial refunds').replace('in progress', 'planned'));
  assert.equal(slipway(repo, ['docs-check']).code, 1, 'a plan the table does not show yet is stale');
  assert.equal(slipway(repo, ['ledger', 'set', 'D1', 'planned']).stdout, 'wrote docs/plan/README.md\n', 'the plan was already planned');
  assert.match(read(repo, 'docs/plan/README.md'), /^\| \[D1\]\(D1\.md\) \| Partial refunds \| planned \|$/m, 'the plan’s title wins over the roadmap’s');
});

test('two lanes that open on their branches conflict only in the table, and regenerating resolves it (§4.5 step 2)', (t) => {
  const repo = ready(t);
  for (const title of ['One', 'Two', 'Three']) slipway(repo, ['ledger', 'add', title]);
  for (const n of [1, 2]) writeFileSync(path.join(repo, `docs/plan/D${n}.md`), PLAN.replace('# D4. Refunds', `# D${n}. ${['One', 'Two'][n - 1]}`).replace('in progress', 'planned').replace('lane/D4', `lane/D${n}`));
  for (const n of [1, 2]) slipway(repo, ['ledger', 'set', `D${n}`, 'planned']);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'scope D1 and D2');
  for (const n of [1, 2]) {
    git(repo, 'checkout', '-q', '-b', `lane/D${n}`, 'main');
    assert.equal(slipway(repo, ['ledger', 'set', `D${n}`, 'in progress']).code, 0);
    git(repo, 'commit', '-q', '-am', `open D${n}`);
  }
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'ship D1', 'lane/D1');
  git(repo, 'checkout', '-q', 'lane/D2');
  assert.throws(() => git(repo, 'merge', '-q', 'main'), 'adjacent rows conflict');
  assert.deepEqual(git(repo, 'diff', '--name-only', '--diff-filter=U').split('\n'), ['docs/plan/README.md']);
  assert.equal(slipway(repo, ['ledger', 'generate']).stdout, 'wrote docs/plan/README.md\n');
  assert.match(read(repo, 'docs/plan/README.md'), /\| --- \| --- \| --- \|\n\| \[D1\]\(D1\.md\) \| One \| in progress \|\n\| \[D2\]\(D2\.md\) \| Two \| in progress \|\n\| D3 \| Three \| planned \|\n$/);
  assert.equal(slipway(repo, ['ledger', 'generate', '--check']).code, 0);
});

test('with commands.format, the table is written through it and its padding is read back as the same rows', (t) => {
  const repo = ready(t);
  // A formatter that pads the table's cells, and pads them further each run, as no real one would.
  writeFileSync(path.join(repo, 'pad.mjs'), "import { readFileSync, writeFileSync } from 'node:fs';\nfor (const f of process.argv.slice(2)) writeFileSync(f, readFileSync(f, 'utf8').replace(/^\\|.*$/gm, (l) => l.replaceAll(' | ', '  |  ')));\n");
  const cfg = JSON.parse(read(repo, 'slipway.config.json'));
  cfg.commands.format = 'node pad.mjs';
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify(cfg));
  slipway(repo, ['ledger', 'add', 'Refunds']);
  assert.match(read(repo, 'docs/plan/README.md'), /^\| D1  \|  Refunds  \|  planned \|$/m);
  assert.equal(slipway(repo, ['ledger', 'generate', '--check']).code, 0);
  slipway(repo, ['ledger', 'add', 'Returns']);
  assert.equal(slipway(repo, ['ledger', 'generate', '--check']).code, 0);
  assert.equal(slipway(repo, ['docs-check']).code, 0, slipway(repo, ['docs-check']).stderr);
});

test('roadmap entries go under "## Planned" exactly, in the file’s line ends, and leave from there at ship', () => {
  const roadmap = '# Roadmap\n\n## Planned work\n\n### D1 — Track note\n\n## Planned\n\n### D1 — One\n\n## Candidates\n';
  assert.equal(addEntry(roadmap, '### D2 — Two\n'), '# Roadmap\n\n## Planned work\n\n### D1 — Track note\n\n## Planned\n\n### D1 — One\n\n### D2 — Two\n\n## Candidates\n');
  assert.equal(addEntry(roadmap.replace(/\n/g, '\r\n'), '### D2 — Two\n'), addEntry(roadmap, '### D2 — Two\n').replace(/\n/g, '\r\n'));
  assert.equal(removeEntry(roadmap, 1), '# Roadmap\n\n## Planned work\n\n### D1 — Track note\n\n## Planned\n\n## Candidates\n');
  assert.equal(removeEntry('# Roadmap\n\n## Tracks\n\n### D3 — X\n\n## Planned\n', 3), '# Roadmap\n\n## Tracks\n\n## Planned\n', 'else the first anywhere, as before');
  assert.equal(removeEntry(roadmap, 9), null);
});

test('a failing formatter leaves every file as it was', (t) => {
  const repo = ready(t);
  slipway(repo, ['ledger', 'add', 'Refunds']);
  const before = ['README.md', 'ROADMAP.md', 'SHIPPED.md'].map((f) => read(repo, `docs/plan/${f}`));
  const cfg = JSON.parse(read(repo, 'slipway.config.json'));
  cfg.commands.format = 'node -e "process.exit(3)"';
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify(cfg));
  for (const args of [['ledger', 'add', 'Returns'], ['ledger', 'ship', 'D1']]) {
    const r = slipway(repo, args);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /commands\.format failed on docs\/plan\/README\.md/);
    assert.deepEqual(['README.md', 'ROADMAP.md', 'SHIPPED.md'].map((f) => read(repo, `docs/plan/${f}`)), before);
  }
});

test('a number in SHIPPED.md never comes back as a planned row', (t) => {
  const repo = ready(t);
  slipway(repo, ['ledger', 'add', 'Refunds']);
  assert.equal(slipway(repo, ['ledger', 'ship', 'D1', '--date', '2026-11-27']).code, 0);
  const roadmap = path.join(repo, 'docs/plan/ROADMAP.md');
  writeFileSync(roadmap, read(repo, 'docs/plan/ROADMAP.md').replace('## Candidates', '### D1 — Refunds, again\n\n## Candidates'));
  assert.equal(slipway(repo, ['ledger', 'generate', '--check']).code, 0);
  assert.doesNotMatch(read(repo, 'docs/plan/README.md'), /Refunds/);
});
