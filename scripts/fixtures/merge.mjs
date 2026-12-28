// What the tests of a to-merge lane share: its plan's options, a repository with versions, and how one stops at its ship.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { git } from '../testing.mjs';

export const RELEASE = { tagPrefix: undefined, release: { versionFile: 'version.json', also: ['other.json'], tag: 'v{version}' } };
export const VERSIONED = { 'version.json': '{\n  "name": "x",\n  "version": "0.1.0"\n}\n', 'other.json': '{ "version": "0.1.0" }\n', 'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n- A thing.\n' };
export const toMerge = { autonomy: 'to-merge', decided: true };
export const released = { ...toMerge, header: ['- Release: minor', '- Spend: $4 per step, $6 for the ship'] };
export const BUILT = ['/slipway:build D2.1', '/slipway:ship D2 --prepare'];

/** Asserts that D2 stopped at its ship, for this, and that nothing of it reached main. */
export function stopped(y, reason, main) {
  const [stop, ...more] = y.events('stop');
  assert.match(stop?.reason ?? '', reason, y.out.join('\n'));
  assert.deepEqual(more, []);
  assert.equal(y.main(), main);
  assert.equal(git(y.repo, 'tag'), '');
  assert.ok(existsSync(y.dir(2)));
  assert.match(y.notices('stopped')[0].text, /or `\/slipway:ship D2` to take the lane over/);
}
