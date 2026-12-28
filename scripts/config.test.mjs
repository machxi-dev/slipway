import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ConfigError, loadConfig, normalize, laneFromBranch, laneBranch, laneWorktree, releaseTitle } from './config.mjs';
import { tempRepo } from './testing.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/config/${name}.json`, import.meta.url), 'utf8'));
const problemsOf = (raw) => {
  try {
    normalize(raw);
  } catch (err) {
    assert.ok(err instanceof ConfigError, err);
    return err.problems;
  }
  assert.fail('expected a ConfigError');
};
const minimal = () => ({ version: 1, tagPrefix: 'x', commands: { check: 'c', 'step-check': 's', gate: 'g' } });

test('the §3.3 monorepo config loads from a repository', (t) => {
  const repo = tempRepo(t);
  writeFileSync(path.join(repo, 'slipway.config.json'), JSON.stringify(fixture('monorepo')));
  const c = loadConfig(repo);
  assert.equal(c.tagPrefix, 'app');
  assert.equal(c.lane.setup, 'pnpm db:lane');
  assert.deepEqual(c.locks.tiers, ['step-check', 'gate']);
  assert.equal(c.ci.default, 'at-ship');
  assert.equal(c.release, null);
  assert.deepEqual(c.areas.frontend.skills, ['frontend-conventions']);
});

test("the §9 config (this repository's own) loads, with release in place of tagPrefix", () => {
  const c = normalize(fixture('slipway'));
  assert.equal(c.tagPrefix, null);
  assert.equal(c.docs.specs, null);
  assert.equal(c.lane.setup, null);
  assert.deepEqual(c.lane.copy, []);
  assert.deepEqual(c.locks.tiers, []);
  assert.deepEqual(c.release, { tag: 'v{version}', title: 'Slipway v{version}', versionFile: '.claude-plugin/plugin.json', also: [] });
  assert.deepEqual(c.areas.skills, { paths: ['skills/**'], skills: [] });
});

test('a minimal config takes every default', () => {
  const c = normalize(minimal());
  assert.equal(c.defaultBranch, 'main');
  assert.equal(c.forge, 'github');
  assert.deepEqual(c.docs, { records: 'docs/adr', plans: 'docs/plan', digests: 'docs/rules', specs: 'docs/specs' });
  assert.deepEqual(c.lane, { branch: 'lane/D{n}', worktree: '../{repo}-D{n}', copy: [], setup: null, start: null, teardown: null });
  assert.deepEqual(c.ci, { default: 'on', ask: true, workflow: null, main: 'on' });
  assert.equal(c.merge, 'merge-commit');
  assert.deepEqual(c.areas, {});
});

test('forge none defaults CI to off and refuses any other value', () => {
  assert.equal(normalize({ ...minimal(), forge: 'none' }).ci.default, 'off');
  assert.deepEqual(problemsOf({ ...minimal(), forge: 'none', ci: { default: 'at-ship' } }), [
    'ci.default: must be "off" when forge is "none" (§3.3)',
  ]);
});

test('lane.start and lane.teardown are optional commands', () => {
  const lane = (more) => ({ ...minimal(), lane: more });
  for (const raw of [minimal(), lane({ setup: 'make db' }), lane({ start: null, teardown: null })]) {
    const c = normalize(raw);
    assert.equal(c.lane.start, null);
    assert.equal(c.lane.teardown, null);
  }
  const c = normalize(lane({ start: 'make up', teardown: 'make down' }));
  assert.equal(c.lane.start, 'make up');
  assert.equal(c.lane.teardown, 'make down');
  assert.deepEqual(problemsOf(lane({ start: '', teardown: ['make down'] })), [
    'lane.start: must be a non-empty string or null',
    'lane.teardown: must be a non-empty string or null',
  ]);
});

test('ci.ask is true by default', () => {
  const withCi = (ci) => ({ ...minimal(), ci });
  for (const raw of [minimal(), withCi({}), withCi({ default: 'at-ship' }), withCi({ ask: true })]) assert.equal(normalize(raw).ci.ask, true);
  assert.deepEqual(normalize(withCi({ default: 'off', ask: false })).ci, { default: 'off', ask: false, workflow: null, main: 'on' });
  for (const ask of ['false', 0, null]) assert.deepEqual(problemsOf(withCi({ ask })), ['ci.ask: must be one of true, false']);
});

test('the three commands the skills call are required', () => {
  assert.deepEqual(problemsOf({ ...minimal(), commands: { check: 'c' } }), ['commands.step-check: required', 'commands.gate: required']);
  assert.match(problemsOf({ version: 1, tagPrefix: 'x' })[0], /^commands: required/);
});

test('every problem is reported at once, with its path', () => {
  const problems = problemsOf({
    version: 2,
    forge: 'gitlab',
    tagPrefix: 'x',
    docs: { records: '', plans: 'docs/x', digests: 'docs/x/' },
    lane: { branch: 'lane/D', setup: 3 },
    commands: { check: 'c', 'step-check': 's', gate: 'g', Bad: 'x' },
    locks: { tiers: ['nope', 'toString'] },
    ci: { default: 'sometimes' },
    merge: 'rebase',
    defaultBranch: 5,
    areas: { web: { skills: ['x'] }, general: { paths: ['x/**'] } },
    extra: true,
  });
  assert.deepEqual(problems, [
    'extra: unknown key',
    'version: must be 1',
    'defaultBranch: must be a non-empty string',
    'forge: must be one of "github", "none"',
    'docs.records: must be a non-empty string',
    'docs.digests: must differ from docs.plans',
    'lane.setup: must be a non-empty string or null',
    'lane.branch: must contain {n} exactly once',
    'commands.Bad: a command name is lower-case letters, digits and hyphens',
    'locks.tiers: "nope" is not a command',
    'locks.tiers: "toString" is not a command',
    'ci.default: must be one of "on", "at-ship", "off"',
    'merge: must be one of "merge-commit", "squash"',
    'areas.web.paths: required',
    'areas.general: "general" is the digest for the whole repository; name the area otherwise',
  ]);
});

test('a tag needs either tagPrefix or a release block', () => {
  const { tagPrefix, ...noPrefix } = minimal();
  assert.deepEqual(problemsOf(noPrefix), ['tagPrefix: required unless release is set (§4.5 step 8)']);
  assert.deepEqual(problemsOf({ ...noPrefix, release: { tag: 'v1' } }), [
    'release.versionFile: required when release is set',
    'release.tag: must contain {version}',
  ]);
});

test('release.title defaults to the tag and fills {version} and {tag}', () => {
  const release = (extra) => normalize({ ...minimal(), release: { versionFile: 'v.txt', ...extra } });
  assert.equal(release({}).release.title, '{tag}');
  assert.equal(releaseTitle(release({}), '1.2.0'), 'v1.2.0');
  assert.equal(releaseTitle(release({ tag: 'rel-{version}', title: 'Shop {version} ({tag})' }), '1.2.0'), 'Shop 1.2.0 (rel-1.2.0)');
  assert.equal(releaseTitle(normalize(fixture('slipway')), '0.3.0'), 'Slipway v0.3.0');
  assert.deepEqual(problemsOf({ ...minimal(), release: { versionFile: 'v.txt', title: '' } }), ['release.title: must be a non-empty string']);
  // The ship quotes the title on a command line, so nothing in it may end the quotes or expand.
  for (const title of ['Say "hi" {version}', 'Cost $HOME', 'Run `x`', 'Back\\slash', 'Two\nlines']) {
    assert.deepEqual(
      problemsOf({ ...minimal(), release: { versionFile: 'v.txt', title } }),
      ['release.title: must not hold ", `, $, \\ or a line break: the ship quotes it on a command line'],
      title,
    );
  }
});

test('auto.stopPaths is a list of globs, empty by default', () => {
  const withAuto = (auto) => ({ ...minimal(), auto });
  assert.deepEqual(normalize(minimal()).auto.stopPaths, []);
  assert.deepEqual(normalize(withAuto({})).auto.stopPaths, []);
  assert.deepEqual(normalize(withAuto({ stopPaths: ['db/**', '**/*.sql', '.env.example'] })).auto.stopPaths, ['db/**', '**/*.sql', '.env.example']);
  assert.deepEqual(problemsOf(withAuto(['db/**'])), ['auto: must be an object']);
  assert.deepEqual(problemsOf(withAuto({ stopPaths: 'db/**' })), ['auto.stopPaths: must be a list of non-empty strings']);
  assert.deepEqual(problemsOf(withAuto({ stopPaths: ['db/**', ''] })), ['auto.stopPaths: must be a list of non-empty strings']);
  assert.deepEqual(problemsOf(withAuto({ merge: true })), ['auto.merge: unknown key']);
  // A glob no repository path can match would be a stop that never holds.
  const never = ['/db/**', './db/**', '../db/**', '!db/**', 'C:/db/**', 'db\\**', 'db/'];
  never.push('{db,migrations}/**', '**/*.{sql,prisma}', ' db/**', 'db/** ', 'db//x', 'db/./x', 'db/../infra/**', 'db/..', '.');
  for (const glob of never) {
    assert.deepEqual(problemsOf(withAuto({ stopPaths: [glob] })), [
      `auto.stopPaths: "${glob}" is not a glob relative to the repository, such as "db/**", with **, * and ? as its only wildcards`,
    ]);
  }
  // `[` and `]` are literals, as in a route's folder.
  assert.deepEqual(normalize(withAuto({ stopPaths: ['app/[id]/page.tsx', 'db'] })).auto.stopPaths, ['app/[id]/page.tsx', 'db']);
});

test('proof.documents is a list of globs, empty by default', () => {
  const withProof = (proof) => ({ ...minimal(), proof });
  for (const raw of [minimal(), withProof({}), withProof({ documents: [] })]) assert.deepEqual(normalize(raw).proof, { documents: [] });
  const documents = ['docs/**', '**/*.md', 'guide', 'app/[id]/notes.md'];
  assert.deepEqual(normalize(withProof({ documents })).proof, { documents });
  assert.deepEqual(problemsOf(withProof(['docs/**'])), ['proof: must be an object']);
  assert.deepEqual(problemsOf(withProof({ documents: 'docs/**' })), ['proof.documents: must be a list of non-empty strings']);
  assert.deepEqual(problemsOf(withProof({ documents: ['docs/**', ''] })), ['proof.documents: must be a list of non-empty strings']);
  assert.deepEqual(problemsOf(withProof({ docs: ['docs/**'] })), ['proof.docs: unknown key']);
  for (const glob of ['/docs/**', './docs/**', '../docs/**', '!docs/**', 'C:/docs/**', 'docs\\**', 'docs/', '{docs,guide}/**', ' docs/**', 'docs//x', '.']) {
    assert.deepEqual(problemsOf(withProof({ documents: [glob] })), [
      `proof.documents: "${glob}" is not a glob relative to the repository, such as "docs/**", with **, * and ? as its only wildcards`,
    ]);
  }
});

test('auto.allow and auto.notify are checked, and absent by default', () => {
  const withAuto = (auto) => ({ ...minimal(), auto });
  for (const raw of [minimal(), withAuto({}), withAuto({ notify: null })]) {
    assert.deepEqual(normalize(raw).auto, { stopPaths: [], allow: [], notify: null });
  }
  const allow = ['pnpm', 'gh api', 'pnpm exec', './scripts/seed.mjs', 'docker compose', 'npm run test:unit', 'git merge-base', 'cargo'];
  const auto = normalize(withAuto({ allow, notify: 'node tell.mjs | tee log' })).auto;
  assert.deepEqual(auto.allow, allow);
  assert.equal(auto.notify, 'node tell.mjs | tee log');
  assert.deepEqual(problemsOf(withAuto({ allow: 'pnpm' })), ['auto.allow: must be a list of non-empty strings']);
  assert.deepEqual(problemsOf(withAuto({ allow: ['pnpm', ''] })), ['auto.allow: must be a list of non-empty strings']);
  assert.deepEqual(problemsOf(withAuto({ notify: '' })), ['auto.notify: must be a non-empty string or null']);
  assert.deepEqual(problemsOf(withAuto({ notify: ['tell'] })), ['auto.notify: must be a non-empty string or null']);
  const refused = (command, why) => {
    const problems = problemsOf(withAuto({ allow: [command] }));
    assert.equal(problems.length, 1, command);
    assert.ok(problems[0].startsWith(`auto.allow: "${command}" `), problems[0]);
    assert.match(problems[0], why, command);
  };
  // Everything, or an entry that could end the permission rule or hold a second command.
  for (const c of ['*', 'pnpm *', 'Bash(*)', 'pnpm)', 'a,b', 'a && b', 'a;b', 'a|b', '$X', '`x`', '"x"', 'a\nb', ' pnpm', 'pnpm ', 'a  b', '-x']) refused(c, /not a command's first words/);
  for (const c of ['bash', 'sh -c', '/bin/zsh', 'Bash', 'cmd.exe', 'pwsh', 'docker exec web bash', 'env', 'sudo pnpm', 'xargs', '.', '/']) refused(c, /names a shell/);
  for (const c of ['gh pr merge', 'GH pr merge', 'gh pr merge 3', 'gh -R o/r pr merge', 'git merge', 'gh pr ready', 'git tag', 'slipway tag', 'slipway forge merge', 'gh.exe release create']) {
    refused(c, /merges, marks ready or tags/);
  }
  for (const c of ['gh', 'glab', 'gh pr', 'gh release', 'glab mr', 'gh -R o/r', 'gh pr -R o/r', 'gh.exe']) refused(c, /opens commands that merge/);
  const narrow = ['gh api', 'gh pr checkout', 'gh pr comment', 'gh label', 'glab api', 'gh release download'];
  assert.deepEqual(normalize(withAuto({ allow: narrow })).auto.allow, narrow);
});

test('a missing file says to run init; broken JSON names the file', (t) => {
  const repo = tempRepo(t);
  assert.throws(() => loadConfig(repo), { code: 'ENOENT', message: /run \/slipway:init/ });
  writeFileSync(path.join(repo, 'slipway.config.json'), '{ nope');
  assert.throws(() => loadConfig(repo), (err) => err instanceof ConfigError && err.message.includes('not valid JSON'));
});

test('lanes are read from branch names through the lane.branch pattern', () => {
  const c = normalize(minimal());
  assert.deepEqual(laneFromBranch(c, 'lane/D45'), { n: 45, id: 'd45' });
  assert.equal(laneFromBranch(c, 'main'), null);
  assert.equal(laneFromBranch(c, 'lane/D45-x'), null);
  assert.equal(laneFromBranch(c, 'lane/D045'), null);
  assert.deepEqual(laneFromBranch(c, 'lane/D0'), { n: 0, id: 'd0' });
  assert.equal(laneFromBranch(c, 'xlane/D45'), null);
  assert.equal(laneBranch(c, 7), 'lane/D7');
  const dotted = normalize({ ...minimal(), lane: { branch: 'work.{n}+x' } });
  assert.deepEqual(laneFromBranch(dotted, 'work.3+x'), { n: 3, id: 'd3' });
  assert.equal(laneFromBranch(dotted, 'workX3+x'), null);
});

test('a lane worktree resolves beside the repository', () => {
  const c = normalize(minimal());
  const root = path.resolve('/tmp', 'shop');
  assert.equal(laneWorktree(c, root, 12), path.resolve('/tmp', 'shop-D12'));
});
