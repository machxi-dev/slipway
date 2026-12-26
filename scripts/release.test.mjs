import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { SHIPPED_HEADER, setRow, shippedLine } from './ledger.mjs';
import { parsePlan } from './plan.mjs';
import { bumpVersion, readVersion, shipProblems, tag, takenTags } from './release.mjs';
import { git, slipway, tempRepo } from './testing.mjs';

// This repository's own config (§9).
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/config/slipway.json', import.meta.url), 'utf8'));

test('versions are read from JSON, TOML-style lines or a plain file, and bumped by part', () => {
  assert.equal(readVersion('{\n  "name": "x",\n  "version": "0.1.0"\n}'), '0.1.0');
  assert.equal(readVersion('[package]\nversion = "1.2.3"\n'), '1.2.3');
  assert.equal(readVersion('2.0.0\n'), '2.0.0');
  assert.equal(readVersion('nothing'), null);
  assert.equal(bumpVersion('0.1.9', 'patch'), '0.1.10');
  assert.equal(bumpVersion('0.1.9', 'minor'), '0.2.0');
  assert.equal(bumpVersion('0.1.9', 'major'), '1.0.0');
  assert.throws(() => bumpVersion('0.1.0', 'huge'), /patch, minor, major/);
});

test('`slipway release bump` moves the version in every file the release block names', (t) => {
  const repo = tempRepo(t);
  const also = ['.claude-plugin/marketplace.json'];
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify({ ...FIXTURE, release: { ...FIXTURE.release, also } }));
  mkdirSync(path.join(repo, '.claude-plugin'));
  writeFileSync(path.join(repo, '.claude-plugin/plugin.json'), '{\n  "name": "slipway",\n  "version": "0.1.0"\n}\n');
  writeFileSync(path.join(repo, '.claude-plugin/marketplace.json'), '{ "plugins": [ { "name": "slipway", "version": "0.1.0" }, { "name": "other", "version": "0.1.0" } ] }\n');
  const r = slipway(repo, ['release', 'bump', 'minor']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^0\.1\.0 -> 0\.2\.0; tag v0\.2\.0$/m);
  assert.equal(readFileSync(path.join(repo, '.claude-plugin/plugin.json'), 'utf8'), '{\n  "name": "slipway",\n  "version": "0.2.0"\n}\n');
  assert.equal(
    readFileSync(path.join(repo, '.claude-plugin/marketplace.json'), 'utf8'),
    '{ "plugins": [ { "name": "slipway", "version": "0.2.0" }, { "name": "other", "version": "0.1.0" } ] }\n',
    'only the first version in a file is the project’s own',
  );
});

const CHANGES = '# Changelog\n\nIntro.\n\n## Unreleased\n\n### Added\n\n- Notes.\n\n## 0.1.0 — 2026-01-01\n\n### Added\n\n- The start.\n';

function releaseRepo(t, { changelog = CHANGES } = {}) {
  const repo = tempRepo(t);
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify(FIXTURE));
  mkdirSync(path.join(repo, '.claude-plugin'));
  writeFileSync(path.join(repo, '.claude-plugin/plugin.json'), '{ "version": "0.1.0" }\n');
  if (changelog !== null) writeFileSync(path.join(repo, 'CHANGELOG.md'), changelog);
  return repo;
}

test("release bump renames the changelog's Unreleased heading to the version and date", (t) => {
  const repo = releaseRepo(t);
  const r = slipway(repo, ['release', 'bump', 'minor', '--date', '2026-11-28']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^updated CHANGELOG\.md$/m, 'the changelog is among the files it wrote');
  assert.equal(readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), CHANGES.replace('## Unreleased', '## 0.2.0 — 2026-11-28'));
  // A changelog with no Unreleased heading is refused, and nothing is written.
  const again = slipway(repo, ['release', 'bump', 'patch']);
  assert.equal(again.code, 2);
  assert.match(again.stderr, /CHANGELOG\.md has no "## Unreleased" heading for 0\.2\.1/);
  assert.equal(readFileSync(path.join(repo, '.claude-plugin/plugin.json'), 'utf8'), '{ "version": "0.2.0" }\n');
  // A CRLF changelog keeps its line ends; no changelog at all is not one to rename.
  const crlf = releaseRepo(t, { changelog: CHANGES.replaceAll('\n', '\r\n') });
  assert.equal(slipway(crlf, ['release', 'bump', 'patch', '--date', '2026-11-28']).code, 0);
  assert.match(readFileSync(path.join(crlf, 'CHANGELOG.md'), 'utf8'), /\r\n## 0\.1\.1 — 2026-11-28\r\n/);
  // Keep a Changelog's bracketed headings keep their brackets, and the notes find them.
  const kac = releaseRepo(t, { changelog: '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Brackets.\n\n## [0.1.0] - 2026-01-01\n\n- Start.\n' });
  assert.equal(slipway(kac, ['release', 'bump', 'patch', '--date', '2026-11-28']).code, 0);
  assert.match(readFileSync(path.join(kac, 'CHANGELOG.md'), 'utf8'), /\n## \[0\.1\.1\] - 2026-11-28\n\n### Added\n\n- Brackets\.\n\n## \[0\.1\.0\]/);
  assert.equal(slipway(kac, ['release', 'notes']).stdout, 'Slipway v0.1.1\n\n### Added\n\n- Brackets.\n');
  const bare = releaseRepo(t, { changelog: null });
  const b = slipway(bare, ['release', 'bump', 'patch']);
  assert.equal(b.code, 0, b.stderr);
  assert.doesNotMatch(b.stdout, /CHANGELOG/);
});

test("release notes writes the version's changelog section to a file", (t) => {
  const repo = releaseRepo(t);
  assert.equal(slipway(repo, ['release', 'bump', 'minor', '--date', '2026-11-28']).code, 0);
  const out = path.join(path.dirname(repo), 'notes.md');
  const r = slipway(repo, ['release', 'notes', '--out', '../notes.md']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'Slipway v0.2.0', 'the release title comes first');
  assert.equal(readFileSync(out, 'utf8'), '### Added\n\n- Notes.\n');
  const shown = slipway(repo, ['release', 'notes']);
  assert.equal(shown.stdout, 'Slipway v0.2.0\n\n### Added\n\n- Notes.\n');
  // Unreleased notes are not the version's: before the bump there is no section for it.
  const before = releaseRepo(t, { changelog: '# Changelog\n\n## Unreleased\n\n- Notes.\n' });
  assert.match(slipway(before, ['release', 'notes']).stderr, /CHANGELOG\.md has no "## 0\.1\.0" section/);
  const bare = releaseRepo(t, { changelog: null });
  assert.equal(slipway(bare, ['release', 'notes']).stdout, 'Slipway v0.1.0\nno CHANGELOG.md: the release takes generated notes\n');
});

test('`slipway tag` tags the merge commit whose second parent is the lane head, and never moves a tag (§14)', (t) => {
  const repo = tempRepo(t);
  assert.equal(slipway(repo, ['init', '--check', 'x', '--tag-prefix', 'shop']).code, 0);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'checkout', '-q', '-b', 'lane/D3');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'feat: D3.1');
  const head = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', "Merge branch 'lane/D3'", 'lane/D3');
  const merge = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'later');
  const r = slipway(repo, ['tag', 'D3', '--head', head, '--pr', 'https://x/pull/3', '--title', 'Refunds']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), `shop-D3 ${merge}`);
  assert.equal(git(repo, 'rev-parse', 'shop-D3^{commit}'), merge);
  assert.equal(git(repo, 'tag', '-l', '--format=%(contents)', 'shop-D3'), 'D3. Refunds\n\nhttps://x/pull/3');
  const again = slipway(repo, ['tag', 'D3', '--head', head]);
  assert.equal(again.code, 2);
  assert.match(again.stderr, /already exists; a tag is never moved/);
  assert.match(slipway(repo, ['tag', 'D4', '--head', 'HEAD']).stderr, /no merge commit on main has HEAD as its second parent/);
});

/** A repository with a release block whose lane D3 is merged and pushed to a bare origin beside it. */
function shippedRelease(t, { plugin, release = {} } = {}) {
  const repo = tempRepo(t);
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify({ ...FIXTURE, release: { ...FIXTURE.release, versionFile: 'package.json', ...release } }));
  writeFileSync(path.join(repo, 'package.json'), '{ "name": "shop", "version": "1.2.0" }\n');
  if (plugin) {
    mkdirSync(path.join(repo, '.claude-plugin'));
    writeFileSync(path.join(repo, '.claude-plugin/plugin.json'), JSON.stringify(plugin));
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'checkout', '-q', '-b', 'lane/D3');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'feat: D3.1');
  const head = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', "Merge branch 'lane/D3'", 'lane/D3');
  const origin = path.join(path.dirname(repo), 'origin.git');
  git(repo, 'init', '-q', '--bare', '-b', 'main', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  return { repo, origin, merge: git(repo, 'rev-parse', 'HEAD'), run: () => slipway(repo, ['tag', 'D3', '--head', head, '--pr', 'https://x/pull/3', '--title', 'Refunds']) };
}

test('tag also makes <plugin>--v<version> on the same commit for a plugin repository', (t) => {
  const { repo, origin, merge, run } = shippedRelease(t, { plugin: { name: 'shop-tools', version: '1.2.0' } });
  const r = run();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `v1.2.0 ${merge}\nshop-tools--v1.2.0 ${merge}\n`, 'the release tag comes first: it is the one a GitHub Release takes');
  for (const where of [repo, origin]) {
    assert.equal(git(where, 'tag', '-l'), 'shop-tools--v1.2.0\nv1.2.0');
    for (const name of ['v1.2.0', 'shop-tools--v1.2.0']) {
      assert.equal(git(where, 'rev-parse', `${name}^{commit}`), merge);
      assert.equal(git(where, 'tag', '-l', '--format=%(contents)', name), 'D3. Refunds\n\nhttps://x/pull/3');
    }
  }
  // A release.tag that is already the plugin's name is made once.
  const same = shippedRelease(t, { plugin: { name: 'shop-tools', version: '1.2.0' }, release: { tag: 'shop-tools--v{version}' } });
  assert.equal(same.run().stdout, `shop-tools--v1.2.0 ${same.merge}\n`);
});

test('tag makes one tag where there is no plugin manifest', (t) => {
  const { repo, origin, merge, run } = shippedRelease(t);
  const r = run();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `v1.2.0 ${merge}\n`);
  for (const where of [repo, origin]) assert.equal(git(where, 'tag', '-l'), 'v1.2.0');
});

test('tag makes no plugin tag, and says so, where plugin.json holds another version', (t) => {
  const { origin, merge, run } = shippedRelease(t, { plugin: { name: 'shop-tools', version: '0.9.0' } });
  const r = run();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `v1.2.0 ${merge}\nno shop-tools--v1.2.0: .claude-plugin/plugin.json holds version 0.9.0\n`);
  assert.equal(git(origin, 'tag', '-l'), 'v1.2.0');
});

test('tag makes the plugin tag where plugin.json holds no version', (t) => {
  const { origin, merge, run } = shippedRelease(t, { plugin: { name: 'shop-tools' } });
  const r = run();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `v1.2.0 ${merge}\nshop-tools--v1.2.0 ${merge}\n`);
  assert.equal(git(origin, 'tag', '-l'), 'shop-tools--v1.2.0\nv1.2.0');
});

test('tag stops before making either tag when one exists', (t) => {
  const names = ['v1.2.0', 'shop-tools--v1.2.0'];
  for (const taken of names) {
    for (const where of ['here', 'on origin']) {
      const { repo, origin, run } = shippedRelease(t, { plugin: { name: 'shop-tools', version: '1.2.0' } });
      git(where === 'here' ? repo : origin, 'tag', taken, 'main');
      const r = run();
      assert.equal(r.code, 2, `${taken} ${where}`);
      assert.ok(r.stderr.includes(`tag ${taken} already exists${where === 'here' ? '' : ' on origin'}; a tag is never moved`), r.stderr);
      assert.equal(git(repo, 'tag', '-l'), where === 'here' ? taken : '', 'nothing is made here');
      assert.equal(git(origin, 'tag', '-l'), where === 'here' ? '' : taken, 'nothing is pushed');
    }
  }
});

test('a tag that a run cut off has made on the same commit counts as made, and one elsewhere does not', (t) => {
  const { repo, origin, merge } = shippedRelease(t, { plugin: { name: 'shop-tools', version: '1.2.0' } });
  const config = loadConfig(repo);
  // The checkout has moved on: the version is read from the commit that merged.
  writeFileSync(path.join(repo, 'package.json'), '{ "name": "shop", "version": "9.9.9" }\n');
  const names = ['v1.2.0', 'shop-tools--v1.2.0'];
  const finish = () => tag(repo, config, 3, { commit: merge, ref: merge, again: true });
  assert.deepEqual(takenTags(repo, config, 3, merge), []);
  git(repo, 'tag', '-a', '-m', 'x', 'v1.2.0', merge); // made here, not pushed
  assert.deepEqual(takenTags(repo, config, 3, merge), ['v1.2.0']);
  assert.deepEqual(finish().names, names);
  assert.deepEqual(finish().names, names, 'and again, with both on origin');
  for (const name of names) assert.equal(git(origin, 'rev-parse', `${name}^{commit}`), merge);
  git(origin, 'tag', '-f', 'v1.2.0', `${merge}^1`);
  assert.throws(finish, /tag v1\.2\.0 already exists on origin; a tag is never moved/);
});

test('a ship commit is one commit, of the ship’s own files, each version file with its version alone changed', (t) => {
  const repo = tempRepo(t);
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
  };
  const release = { versionFile: 'package.json', also: ['lib/x.toml'], tag: 'v{version}' };
  const text = '# D3. Refunds\n\n- Status: in progress\n- Records: [0004](../adr/0004-x.md)\n- Release: minor\n\n## Steps\n';
  const plan = parsePlan(text);
  const row = (table, n) => setRow(table, { n, title: `Lane ${n}`, date: '2026-12-26', pr: '', link: `D${n}.md` }, SHIPPED_HEADER, shippedLine);
  const shipped = row(`# Shipped\n\n${SHIPPED_HEADER}\n| --- | --- | --- | --- |\n`, 1);
  const record = (status, more = '') => `# 1. X\n\n- Status: ${status}\n${more}\n## Decision\n\nX.\n`;
  const supersedes = '- Supersedes: [0002](0002-w.md)\n';
  write({
    'slipway.config.json': JSON.stringify({ ...FIXTURE, docs: undefined, release }),
    'package.json': '{ "version": "1.2.0" }\n',
    'lib/x.toml': 'version = "1.2.0"\n',
    'CHANGELOG.md': '# Changelog\n\n## Unreleased\n\n- X.\n',
    'docs/plan/D3.md': text,
    'docs/plan/SHIPPED.md': shipped,
    'docs/adr/0002-w.md': record('accepted'),
    'docs/adr/0004-x.md': record('proposed', supersedes),
    'docs/adr/0005-y.md': record('proposed'),
    'src/a.txt': 'a\n',
  });
  const commit = (message) => {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', message);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const base = commit('base');
  const config = loadConfig(repo);
  const good = {
    'package.json': '{ "version": "1.3.0" }\n',
    'lib/x.toml': 'version = "1.3.0"\n',
    'CHANGELOG.md': '# Changelog\n\n## 1.3.0 — 2026-12-26\n\n- X.\n',
    'docs/plan/D3.md': text.replace('in progress', 'shipped 2026-12-26'),
    'docs/plan/SHIPPED.md': row(shipped, 3),
    'docs/adr/0002-w.md': record('superseded by [0004](0004-x.md)'),
    'docs/adr/0004-x.md': record('accepted', supersedes),
  };
  const problems = (files, before = () => {}) => {
    git(repo, 'checkout', '-q', '-f', '--detach', base);
    write({ ...good, ...files });
    before();
    return shipProblems(repo, config, { plan, base, head: commit('chore(ship): D3') });
  };
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({ 'src/a.txt': 'b\n' }), ['it changes src/a.txt, which is no file of a ship']);
  assert.deepEqual(problems({ 'docs/adr/0005-y.md': 'z\n', 'docs/plan/D4.md': 'x\n', 'slipway.config.json': '{}' }).length, 3, 'a record it does not link, another plan, the config');
  assert.deepEqual(problems({}, () => rmSync(path.join(repo, 'docs/adr/0004-x.md'))), ['it does more to docs/adr/0004-x.md than change its text']);
  // A record it links, and one that supersedes, change by their Status and nothing else; one that is accepted already, not at all.
  for (const [file, content] of [
    ['docs/adr/0004-x.md', record('accepted', supersedes).replace('X.\n', 'Y.\n')],
    ['docs/adr/0004-x.md', record('superseded by [0005](0005-y.md)', supersedes)],
    ['docs/adr/0002-w.md', record('superseded by [0004](0004-x.md)').replace('X.\n', 'Y.\n')],
    ['docs/adr/0002-w.md', record('rejected')],
  ]) {
    assert.deepEqual(problems({ [file]: content }), [`it does more to ${file} than change its Status as accepting a record does`]);
  }
  const linksOld = parsePlan(text.replace('[0004](../adr/0004-x.md)', '[0002](../adr/0002-w.md)'));
  assert.deepEqual(shipProblems(repo, config, { plan: linksOld, base, head: git(repo, 'rev-parse', 'HEAD') }), ['docs/adr/0002-w.md', 'docs/adr/0004-x.md'].map((f) => `it changes ${f}, which is no file of a ship`));
  // SHIPPED.md gains this lane's row: not another's, not none, and no other line of it changes.
  for (const content of [row(row(shipped, 3), 9), row(shipped, 9), shipped, row(shipped, 3).replace('Lane 1', 'Lane one'), `${row(shipped, 3)}more\n`, '']) {
    assert.deepEqual(problems({ 'docs/plan/SHIPPED.md': content }), ["docs/plan/SHIPPED.md is not what it was with one row more, D3's"], content);
  }
  assert.deepEqual(problems({ 'lib/x.toml': 'version = "1.3.0"\nrun = "x"\n' }), ['lib/x.toml is not what it was with version 1.2.0 made 1.3.0']);
  // A larger bump than the plan's, and none.
  assert.equal(problems({ 'package.json': '{ "version": "2.0.0" }\n' }).length, 1);
  assert.equal(problems({ 'lib/x.toml': 'version = "1.2.0"\n' }).length, 1);
  assert.deepEqual(problems({ 'CHANGELOG.md': '# Changelog\n' }), ['CHANGELOG.md has no "## 1.3.0" section']);
  const two = problems({}, () => {
    commit('one more');
    write({ 'docs/plan/README.md': 'the table\n' });
  });
  assert.deepEqual(two, [`it is not one commit on ${base.slice(0, 12)}, which was proved`]);
  // A file's mode is no text. Set in the index, so that it does not rest on the file system.
  git(repo, 'checkout', '-q', '-f', '--detach', base);
  write(good);
  git(repo, 'add', '-A');
  git(repo, 'update-index', '--chmod=+x', 'CHANGELOG.md');
  git(repo, 'commit', '-q', '-m', 'ship');
  assert.deepEqual(shipProblems(repo, config, { plan, base, head: git(repo, 'rev-parse', 'HEAD') }), ['it does more to CHANGELOG.md than change its text']);
});

test('tag leaves nothing behind when the second tag cannot be made', (t) => {
  const { repo, origin, run } = shippedRelease(t, { plugin: { name: 'not a ref', version: '1.2.0' } });
  const r = run();
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /git tag not a ref--v1\.2\.0: /);
  for (const where of [repo, origin]) assert.equal(git(where, 'tag', '-l'), '');
});

test('tag leaves neither tag, here or on origin, when origin refuses one, and a rerun finishes', (t) => {
  const { repo, origin, merge, run } = shippedRelease(t, { plugin: { name: 'shop-tools', version: '1.2.0' } });
  const hook = path.join(origin, 'hooks', 'update');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/tags/shop-tools--*) echo "protected tag" >&2; exit 1;; esac\n', { mode: 0o755 });
  const r = run();
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /git push --atomic origin refs\/tags\/v1\.2\.0 refs\/tags\/shop-tools--v1\.2\.0: [^]*protected tag/);
  assert.equal(git(origin, 'tag', '-l'), '', 'the tag origin would take does not land alone');
  assert.equal(git(repo, 'tag', '-l'), '', 'a tag left here would stop the rerun');
  rmSync(hook);
  const again = run();
  assert.equal(again.code, 0, again.stderr);
  assert.equal(again.stdout, `v1.2.0 ${merge}\nshop-tools--v1.2.0 ${merge}\n`);
  for (const where of [repo, origin]) assert.equal(git(where, 'tag', '-l'), 'shop-tools--v1.2.0\nv1.2.0');
});
