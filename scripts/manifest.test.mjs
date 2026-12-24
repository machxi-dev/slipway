// The plugin manifest and the marketplace entry; the version is the manifest's alone (§13.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const plugin = read('.claude-plugin/plugin.json');
const market = read('.claude-plugin/marketplace.json');

test('plugin and marketplace are both named slipway', () => {
  assert.equal(plugin.name, 'slipway');
  assert.equal(market.name, 'slipway');
  assert.deepEqual(market.plugins.map((p) => p.name), ['slipway']);
});

test('the marketplace entry points at the repository root', () => {
  assert.equal(market.plugins[0].source, './');
});

test('the marketplace entry carries no version', () => {
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.ok(!('version' in market.plugins[0]), 'Claude Code reads plugin.json first, so a second version can only drift from it');
});
