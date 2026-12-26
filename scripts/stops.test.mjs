import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize } from './config.mjs';
import { parseDecisions, parsePlan } from './plan.mjs';
import { FIXED_STOP_PATHS, contractChanges, decisionChanges, fileStops, meets, namedFiles, planStops, sharedPaths, stopPathOf, stopPaths } from './stops.mjs';

const PLAN = readFileSync(new URL('./fixtures/plan.md', import.meta.url), 'utf8');
const config = (own) => normalize({ version: 1, tagPrefix: 'x', commands: { check: 'c', 'step-check': 's', gate: 'g' }, ...(own ? { auto: { stopPaths: own } } : {}) });

test('the fixed stop paths are what proves or limits a lane; auto.stopPaths only adds to them', () => {
  assert.deepEqual(FIXED_STOP_PATHS, [
    'slipway.config.json',
    'slipway.budget.json',
    '.github/workflows/**',
    '.github/actions/**',
    'hooks/**',
    '.claude/hooks/**',
    '.claude/settings.json',
    '.claude/settings.local.json',
  ]);
  assert.deepEqual(stopPaths(config()), FIXED_STOP_PATHS);
  assert.deepEqual(stopPaths(config(['db/**'])), [...FIXED_STOP_PATHS, 'db/**']);
});

const CONTRACT = [
  ...['# D2. Two', '', '- Status: in progress', '- Records: [0003](../adr/0003-x.md)', '- Autonomy: to-ready', '- Spend: $5 per step, $2 for the ship', '', 'A goal.', ''],
  ...['## Done when', '', '- [ ] By hand: look at it', '', '## Steps', '', '### 1. One', '', '- [ ] Built', '- Done when: a test', '- Paths: `src/a.mjs`, `lib/**`', ''],
  ...['### 2. Two', '', '- [ ] Built', '- Records: [0004](../adr/0004-y.md)', '- Paths: `src/b.mjs`', ''],
].join('\n');

test("what limits a lane is its plan's header, its definition of done, its steps and their paths", () => {
  const changes = (from, to) => contractChanges(parsePlan(CONTRACT), parsePlan(CONTRACT.replace(from, to)));
  // What a step does to its plan: its box, and prose that limits nothing.
  for (const [from, to] of [['- [ ] Built', '- [x] Built'], ['A goal.', 'Another.'], ['a test', 'a test, and one more'], [/\n/g, '\r\n']]) assert.deepEqual(changes(from, to), [], String(from));
  for (const [from, to, what] of [
    ['to-ready', 'to-merge', 'its "- Autonomy:" line'],
    ['$5', '$50', 'its "- Spend:" line'],
    ['- Autonomy: to-ready\n', '', 'its "- Autonomy:" line'],
    ['- Autonomy: to-ready', '<!-- - Autonomy: to-ready -->', 'its "- Autonomy:" line'],
    ['\nA goal.', '- Needs: D9\n\nA goal.', 'its "- Needs:" line'],
    ['\nA goal.', '- Spend: $9 per step, $9 for the ship\n\nA goal.', 'a header line that stands twice'],
    ['- [ ] By hand: look at it', '<!-- - [ ] By hand: look at it -->', 'its "## Done when"'],
    ['- [ ] By hand', '- [x] By hand', 'its "## Done when"'],
    ['`lib/**`', '`**`', "step 1's Paths"],
    ['- Records: [0004](../adr/0004-y.md)', '- Records: [0002](../adr/0002-z.md)', "step 2's Records"],
    ['- Done when: a test\n', '- Done when: a test\n- Records: [0002](../adr/0002-z.md)\n', "step 1's Records"],
    ['### 2. Two', '### 3. Two', 'its list of steps'],
    [/$/, '\n### 3. Three\n\n- [ ] Built\n- Paths: `x`\n', 'its list of steps'],
  ]) {
    assert.deepEqual(changes(from, to), [what], String(to));
  }
  assert.ok(contractChanges(parsePlan(CONTRACT), parsePlan('')).length, 'a plan that is gone');
});

test('a session may add an open decision line, and close, change or remove none', () => {
  const open = '- Provisional (D2.1): took X; declined Y; overturning costs Z.';
  const owed = '- Owed (D2.1): a thing, before the ship.';
  const changes = (before, after) => decisionChanges(parseDecisions(before.join('\n')), parseDecisions(after.join('\n')));
  assert.deepEqual(changes([open], ['# moved', '', open, owed]), []);
  assert.deepEqual(changes([open, open], [open]), ['the Provisional line of D2.1, which was closed, changed or removed']);
  assert.deepEqual(changes([open], [`<!-- ${open} -->`]), ['the Provisional line of D2.1, which was closed, changed or removed']);
  assert.deepEqual(changes([owed], [`${owed} Paid D2.2`]), ['the Owed line of D2.1, which was closed, changed or removed', 'the Owed line of D2.1, which was written as closed']);
  assert.deepEqual(changes([], [`${open} Ratified 2026-12-26`]), ['the Provisional line of D2.1, which was written as closed']);
  assert.deepEqual(changes(['- what is this'], []), ['a line in no known shape, which was closed, changed or removed']);
});

test('a plan names the files its paths hold and the records it links', () => {
  const files = ['docs/adr/0003-x.md', 'docs/adr/0004-y.md', 'docs/adr/0005-z.md', 'docs/adr/README.md', 'lib/x/y.mjs', 'src/a.mjs', 'src/c.mjs'];
  assert.deepEqual(namedFiles(parsePlan(CONTRACT), config(), files), ['docs/adr/0003-x.md', 'docs/adr/0004-y.md', 'lib/x/y.mjs', 'src/a.mjs']);
});

test('a path is a stop path when a stop glob holds all of it; a wider glob is not', () => {
  const c = config(['db/*', '**/*.sql', 'lib/?.js']);
  for (const [glob, stop] of [
    ['slipway.config.json', 'slipway.config.json'],
    ['./slipway.budget.json', 'slipway.budget.json'],
    ['.github/workflows/**', '.github/workflows/**'],
    ['.github/workflows/test.yml', '.github/workflows/**'],
    ['hooks/*.json', 'hooks/**'],
    ['hooks', 'hooks/**'],
    ['hooks/', 'hooks/**'],
    ['.claude\\settings.json', '.claude/settings.json'],
    ['db/*', 'db/*'],
    ['src/**/*.sql', '**/*.sql'],
    ['lib/?.js', 'lib/?.js'],
  ]) {
    assert.equal(stopPathOf(c, glob), stop, glob);
  }
  for (const glob of ['**', '.github/**', '.claude/**', '*.json', 'db/**', 'src/hooks/**', 'hooks.md', '.claude/settings.md']) assert.equal(stopPathOf(c, glob), null, glob);
});

test('a stop path that holds only some of a glob does not hold it, at whatever depth or length', () => {
  for (const [stop, glob] of [
    ['db/*/*', 'db/**'],
    ['db/*', 'db/**'],
    ['db/??.sql', 'db/*.sql'],
    ['db/?.sql', 'db/*.sql'],
    ['db/*/*.sql', 'db/**/*.sql'],
    ['db/*/**', 'db/**/*.sql'],
  ]) {
    assert.equal(stopPathOf(config([stop]), glob), null, `${stop} holds ${glob}`);
  }
  for (const [stop, glob] of [
    ['db/**', 'db/**/*.sql'],
    ['db/**/*.sql', 'db/*/*.sql'],
    ['db/*.sql', 'db/??.sql'],
  ]) {
    assert.equal(stopPathOf(config([stop]), glob), stop, `${stop} holds ${glob}`);
  }
});

test('a stop path without a wildcard is a file or a folder; letter case is no matter', () => {
  const c = config(['db']);
  for (const p of ['db', 'db/', 'db/schema.sql', 'db/a/**', 'DB/schema.sql']) assert.equal(stopPathOf(c, p), 'db', p);
  assert.equal(stopPathOf(c, 'dbx/schema.sql'), null);
  assert.equal(stopPathOf(c, '.claude/Settings.json'), '.claude/settings.json');
});

test("a step's paths are read past the prose beside them", () => {
  const reasons = (paths) => planStops(parsePlan(PLAN.replace('- Paths: src/api/**, web/refunds/**', `- Paths: ${paths}`)), config()).map((s) => s.reason);
  const stop = ["step 2's path slipway.config.json, a stop path"];
  for (const paths of ['`slipway.config.json` (the auto key)', 'slipway.config.json (the auto key), src/**', '`src/**` and `slipway.config.json`', 'slipway.config.json for the auto key', '`src/**, slipway.config.json`']) {
    assert.deepEqual(reasons(paths), stop, paths);
  }
  assert.deepEqual(reasons('`src/config.mjs` (it reads `slipway.config.json`), `app/(shop)/page.tsx`'), []);
});

test("braces in a step's paths name each path they stand for", () => {
  const planOf = (paths) => parsePlan(PLAN.replace('- Paths: src/api/**, web/refunds/**', `- Paths: ${paths}`));
  const at = (paths) => planStops(planOf(paths), config()).map((s) => s.reason);
  const both = ['workflows', 'actions'].map((d) => `step 2's path .github/${d}/**, a stop path`);
  for (const paths of ['`.github/{workflows,actions}/**`', '`.github/{workflows, actions}/**`, `src/**`', '.github/{workflows,actions}/** for CI']) assert.deepEqual(at(paths), both, paths);
  assert.deepEqual(at('`{src,.claude/{settings,rules}}.json`'), ["step 2's path .claude/settings.json, a stop path"]);
  const files = (paths, ...names) => fileStops(planOf(paths), config(), names);
  assert.deepEqual(files('`src/{a,b}/*.mjs`', 'src/a/x.mjs', 'src/b/x.mjs'), []);
  assert.equal(files('`src/{a,b}/*.mjs`', 'src/c/x.mjs').length, 1);
  assert.equal(files('`src/**`', 'Src/x.mjs').length, 1, "a path outside is compared letter for letter");
  assert.deepEqual(files('`app/{id}/page.tsx`', 'app/{id}/page.tsx'), [], 'braces with no comma are a name');
});

/** The fixture plan with these paths in both its steps. */
const pathsPlan = (paths) => parsePlan(PLAN.replace(/^- Paths: .*$/gm, () => `- Paths: ${paths}`));

test("prose in a step's paths clears no changed file", () => {
  const outside = (paths, ...names) => fileStops(pathsPlan(paths), config(), names).map((s) => s.split(' ')[0]);
  for (const paths of ['`src/api/**`; web stays as it is', '`src/api/**`, web for it', '`src/api/**` and web', 'src/api/**; web stays as it is', 'src/api/** and web', '`src/api/**` (web)']) {
    assert.deepEqual(outside(paths, 'src/api/x.mjs', 'web/x.mjs'), ['web/x.mjs'], paths);
  }
  assert.deepEqual(outside('src/api/**, web, README.md', 'src/api/x.mjs', 'web/x.mjs', 'README.md'), [], 'a bare word alone is a folder');
  assert.deepEqual(outside('none', 'none/x.mjs'), ['none/x.mjs']);
  // For a stop path, prose is still read: a word too many there only adds a reason.
  assert.equal(planStops(pathsPlan('`src/api/**`, hooks for it'), config()).length, 2);
});

test("prose in two plans' paths is not a path they share", () => {
  const shared = (a, b) => sharedPaths(pathsPlan(a), pathsPlan(b));
  assert.deepEqual(shared('`src/a/**` and `src/b/**`', '`lib/x/**` and `lib/y/**`'), []);
  assert.deepEqual(shared('src/a/**, tests for it', 'lib/x/**, tests for it'), []);
  for (const none of ['none', '`none`', 'None.']) assert.deepEqual(shared(none, none), [], none);
  assert.deepEqual(shared('`src/a/**` and `src/b/**`', 'src/b/x.mjs for it'), ['src/b/** with src/b/x.mjs']);
});

test('two globs meet when one file can have both names', () => {
  for (const [a, b] of [
    ['src/**', 'src/a.mjs'],
    ['src', 'src/a/b.mjs'],
    ['**/*.sql', 'db/**'],
    ['src/*.test.mjs', 'src/lane.*'],
    ['a/**/z', 'a/z'],
    ['src/?.js', 'SRC/a.js'],
    ['./src/a.js', 'src\\a.js'],
  ]) {
    assert.ok(meets(a, b), `${a} ${b}`);
    assert.ok(meets(b, a), `${b} ${a}`);
  }
  for (const [a, b] of [
    ['src/lane.mjs', 'src/lane.mjsx'],
    ['src/build', 'src/build-more/a.mjs'],
    ['src/*.mjs', 'src/a/b.mjs'],
    ['src/**/*.mjs', 'src/**/*.sql'],
    ['src/?.js', 'src/ab.js'],
  ]) {
    assert.ok(!meets(a, b), `${a} ${b}`);
    assert.ok(!meets(b, a), `${b} ${a}`);
  }
});

test('a changed file is on a stop path by that file alone, in any letter case', () => {
  const plan = parsePlan(PLAN.replace('- Paths: src/api/**, web/refunds/**', '- Paths: `**`'));
  const on = (file, own) => fileStops(plan, config(own), [file]);
  assert.deepEqual(on('.claude/Settings.json'), ['.claude/Settings.json is changed, and is in .claude/settings.json, a stop path']);
  assert.deepEqual(on('.claude/hooks'), ['.claude/hooks is changed, and is in .claude/hooks/**, a stop path'], 'a link in the folder’s place');
  assert.deepEqual(on('db/schema.sql', ['db']), ['db/schema.sql is changed, and is in db, a stop path']);
  assert.deepEqual(on('src/a.js', ['src/*/**']), [], 'the glob is for files a folder deeper');
  assert.deepEqual(on('docs/plan/D4.md', ['docs/plan/**']), ['docs/plan/D4.md is changed, and is in docs/plan/**, a stop path'], "a stop path holds the lane's own documents too");
});

test('a Migrations value that is not a plain no is a stop, and so is a By hand item in any list shape', () => {
  const stopsOf = (value) => planStops(parsePlan(PLAN.replace('- CI: at-ship\n', `- CI: at-ship\n- Migrations: ${value}\n`)), config());
  for (const v of ['no', 'none', 'No', 'no <!-- none here -->']) assert.deepEqual(stopsOf(v), [], v);
  for (const v of ['true', 'adds a table', 'not sure', '']) assert.deepEqual(stopsOf(v), [{ line: 6, reason: `Migrations "${v}", which is not "no"` }], v);
  assert.deepEqual(stopsOf('yes, one table'), [{ line: 6, reason: 'migrations' }]);
  for (const item of ['  - [ ] By hand: x', '* [ ] By hand: x', '- [x] **By hand**: x', '1. By hand, x', '- by hand: x']) {
    const plan = parsePlan(PLAN.replace('is green.\n', `is green.\n${item}\n`));
    assert.deepEqual(planStops(plan, config()), [{ line: 13, reason: 'a "By hand" item, which only a person can do' }], item);
  }
});

test("a plan's text shows a major release, migrations, By hand items and stop paths, each with its line", () => {
  assert.deepEqual(planStops(parsePlan(PLAN), config()), []);
  const text = PLAN.replace('- CI: at-ship\n', '- CI: at-ship\n- Release: major\n- Migrations: yes\n')
    .replace('is green.\n', 'is green.\n- [ ] By hand: a refund in the browser.\n- [ ] The page says "By hand".\n')
    .replace('- Paths: src/api/**, web/refunds/**', '- Paths: `src/api/**`, `hooks/hooks.json`, `db/schema.sql`, `.github/**`');
  assert.deepEqual(planStops(parsePlan(text), config(['db/**'])), [
    { line: 6, reason: 'a major release' },
    { line: 7, reason: 'migrations' },
    { line: 15, reason: 'a "By hand" item, which only a person can do' },
    { line: 31, reason: "step 2's path hooks/hooks.json (in hooks/**), a stop path" },
    { line: 31,reason: "step 2's path db/schema.sql (in db/**), a stop path" },
  ]);
  const none = PLAN.replace('- CI: at-ship\n', '- CI: at-ship\n- Release: minor\n- Migrations: no\n');
  assert.deepEqual(planStops(parsePlan(none), config()), []);
});
