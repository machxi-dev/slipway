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
