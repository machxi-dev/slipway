import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize } from './config.mjs';
import { parsePlan } from './plan.mjs';
import { FIXED_STOP_PATHS, planStops, stopPathOf, stopPaths } from './stops.mjs';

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
