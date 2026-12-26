// The version bump, the release notes and the tag (docs/design.md §4.5 step 8, §14).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digestFiles, releaseTag, releaseTitle } from './config.mjs';
import { SHIPPED_HEADER, readRows, setRow } from './ledger.mjs';
import { RELEASE_PARTS, headerValue, linkedRecords, planName } from './plan.mjs';
import { acceptedTexts, today } from './records.mjs';

export const CHANGELOG = 'CHANGELOG.md';
const PLUGIN_MANIFEST = '.claude-plugin/plugin.json';

const usage = (message) => Object.assign(new Error(message), { code: 'EUSAGE' });
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How to read the repository's files, by path from the root: as the checkout has them, or as the commit `ref` does. Null for none. */
const reader = (root, ref) => (file) => {
  if (ref) {
    const r = git(root, ['show', `${ref}:${file}`]);
    return r.status === 0 ? r.stdout : null;
  }
  const abs = path.join(root, file);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
};

/** The version a file holds: a JSON "version", a `version = "…"` line, or the whole of a plain file. */
export function readVersion(text) {
  const m = /"version"\s*:\s*"([^"]+)"/.exec(text) ?? /^\s*version\s*=\s*"([^"]+)"/m.exec(text);
  if (m) return m[1];
  const plain = text.trim();
  if (/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(plain)) return plain;
  return null;
}

export function bumpVersion(version, part) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) throw usage(`"${version}" is not a semver version`);
  const [maj, min, pat] = m.slice(1).map(Number);
  if (part === 'major') return `${maj + 1}.0.0`;
  if (part === 'minor') return `${maj}.${min + 1}.0`;
  if (part === 'patch') return `${maj}.${min}.${pat + 1}`;
  throw usage(`the part is one of ${RELEASE_PARTS.join(', ')}`);
}

/** Replace the first `from` written as a version value in a file's text: the file's own, not a dependency's. */
function replaceVersion(text, from, to) {
  const json = new RegExp(`("version"\\s*:\\s*")${escape(from)}(")`);
  const toml = new RegExp(`^(\\s*version\\s*=\\s*")${escape(from)}(")`, 'm');
  if (json.test(text)) return text.replace(json, (m, a, b) => `${a}${to}${b}`);
  if (toml.test(text)) return text.replace(toml, (m, a, b) => `${a}${to}${b}`);
  if (text.trim() === from) return text.replace(from, to);
  return null;
}

// `## Unreleased`, or Keep a Changelog's `## [Unreleased]`.
const UNRELEASED = /^## (?:\[Unreleased\]|Unreleased)[ \t]*(?=\r?$)/m;

/**
 * Bump the release version in versionFile and every file under also, and rename a root CHANGELOG.md's
 * `## Unreleased` heading to `## <version> — <date>`, or a bracketed `## [Unreleased]` to Keep a Changelog's
 * `## [<version>] - <date>`. Nothing is written unless every file can be.
 * Returns { from, to, tag, title, files }.
 */
export function bump(root, config, part, { date = today() } = {}) {
  if (!config.release) throw usage('slipway.config.json has no release block; the tag is <tagPrefix>-D<n>');
  const files = [config.release.versionFile, ...config.release.also];
  const from = readVersion(readFileSync(path.join(root, config.release.versionFile), 'utf8'));
  if (!from) throw usage(`${config.release.versionFile} holds no version`);
  const to = bumpVersion(from, part);
  const updated = files.map((f) => {
    const abs = path.join(root, f);
    if (!existsSync(abs)) throw usage(`${f} does not exist`);
    const text = replaceVersion(readFileSync(abs, 'utf8'), from, to);
    if (text === null) throw usage(`${f} does not hold version ${from}`);
    return [abs, text];
  });
  const changelog = path.join(root, CHANGELOG);
  if (existsSync(changelog)) {
    const text = readFileSync(changelog, 'utf8');
    const m = UNRELEASED.exec(text);
    if (!m) throw usage(`${CHANGELOG} has no "## Unreleased" heading for ${to}`);
    const heading = m[0].includes('[') ? `## [${to}] - ${date}` : `## ${to} — ${date}`;
    updated.push([changelog, text.replace(UNRELEASED, heading)]);
    files.push(CHANGELOG);
  }
  for (const [abs, text] of updated) writeFileSync(abs, text);
  return { from, to, tag: releaseTag(config, to), title: releaseTitle(config, to), files };
}

/** The part of the version a plan's `- Release:` line says the ship bumps, or null. */
export const releasePart = (plan) => RELEASE_PARTS.find((p) => p === (headerValue(plan, 'Release') ?? '').split(/\s/)[0]) ?? null;

const plainPath = (p) => path.posix.normalize(p.replaceAll('\\', '/'));

/** The files that hold the release's version, or none without a release block. */
export const versionFiles = (config) => (config.release ? [config.release.versionFile, ...config.release.also].map(plainPath) : []);

/**
 * What is wrong with a ship commit that a script merges with nobody there (record 0007), as text. It is the one commit
 * on `base`, the commit that was proved, and `plan` is the lane's plan there, since the one in the commit is the
 * session's own. It changes only the lane's documents, which are the ledger, the lane's plan, the records' index and what
 * `slipway digest` writes; the changelog; and three kinds of file that have to hold exactly what a ship makes of them:
 * SHIPPED.md, which gains the lane's row; a proposed record the plan links, which is accepted, with those it supersedes;
 * and each version file, its version bumped as the plan says.
 */
export function shipProblems(root, config, { plan, base, head }) {
  const parents = git(root, ['rev-list', '--parents', '-n', '1', head]).stdout.trim().split(' ').slice(1);
  if (parents.length !== 1 || parents[0] !== base) return [`it is not one commit on ${base.slice(0, 12)}, which was proved`];
  const diff = git(root, ['diff-tree', '-r', '-z', '--raw', '--no-renames', base, head]);
  if (diff.status !== 0) throw new Error(`git diff-tree: ${diff.stderr.trim()}`);

  const plans = plainPath(config.docs.plans);
  const records = plainPath(config.docs.records);
  const [was, is] = [reader(root, base), reader(root, head)];
  const links = [plan.header.Records, ...plan.steps.map((s) => s.fields.Records)].flatMap((r) => linkedRecords(r));
  const inRecords = (f) => path.posix.join(records, f);
  const accepted = new Map(links.flatMap((f) => acceptedTexts(f, (x) => was(inRecords(x)))).map(([f, text]) => [inRecords(f), text]));
  const shippedFile = path.posix.join(plans, 'SHIPPED.md');
  const documents = [
    ...['README.md', 'ROADMAP.md', planName(plan.n)].map((f) => path.posix.join(plans, f)),
    shippedFile,
    inRecords('README.md'),
    ...accepted.keys(),
    ...digestFiles(config).map(plainPath),
  ];
  const versions = versionFiles(config);
  const problems = [];
  const fields = diff.stdout.split('\0').filter(Boolean);
  for (let i = 0; i < fields.length; i += 2) {
    const [before, after, , , change] = fields[i].slice(1).split(' ');
    const file = fields[i + 1];
    if (![...documents, CHANGELOG, ...versions].includes(file)) problems.push(`it changes ${file}, which is no file of a ship`);
    // A link in a document's place would make a later write to it land elsewhere.
    else if (!(change === 'M' && before === after) && !(change === 'A' && after === '100644')) problems.push(`it does more to ${file} than change its text`);
    else if (accepted.has(file) && is(file) !== accepted.get(file)) problems.push(`it does more to ${file} than change its Status as accepting a record does`);
  }
  // Every other lane's needs are read from these rows.
  const [rowsBefore, rowsAfter] = [was(shippedFile) ?? '', is(shippedFile) ?? ''];
  const row = readRows(rowsAfter, SHIPPED_HEADER).find((r) => r.n === plan.n);
  const had = readRows(rowsBefore, SHIPPED_HEADER).some((r) => r.n === plan.n);
  const gained = row && !had && setRow(rowsBefore, { n: plan.n }, SHIPPED_HEADER, () => rowsAfter.split('\n')[row.line]) === rowsAfter;
  if (!gained) problems.push(`${shippedFile} is not what it was with one row more, D${plan.n}'s`);
  if (!versions.length) return problems;

  const from = readVersion(was(versions[0]) ?? '');
  const part = releasePart(plan);
  if (!from || !part) return [...problems, from ? 'its plan does not say which part of the version it bumps' : `${versions[0]} held no version`];
  const to = bumpVersion(from, part);
  for (const file of versions) {
    const wanted = replaceVersion(was(file) ?? '', from, to);
    if (wanted === null || is(file) !== wanted) problems.push(`${file} is not what it was with version ${from} made ${to}`);
  }
  const changelog = is(CHANGELOG);
  if (changelog !== null && changelogSection(changelog, to) === null) problems.push(`${CHANGELOG} has no "## ${to}" section`);
  return problems;
}

/** The version release.versionFile holds: now, or at the commit `ref`. */
function currentVersion(root, config, ref) {
  const v = readVersion(reader(root, ref)(config.release.versionFile) ?? '');
  if (!v) throw usage(`${config.release.versionFile} holds no version`);
  return v;
}

/** A changelog's section for one version: the lines under its `## <version>` (or `## [<version>]`) heading, up to the next. */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const v = escape(version);
  const head = new RegExp(`^## (?:\\[${v}\\]|${v})(?:\\s|$)`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return `${lines.slice(start + 1, end).join('\n').trim()}\n`;
}

/**
 * The current version's release: { version, tag, title, notes }, where notes is the version's section of a
 * root CHANGELOG.md, or null when there is no changelog. `out` is written with the notes. `ref` is a commit to read
 * them from in the checkout's place.
 */
export function notes(root, config, { out, ref } = {}) {
  if (!config.release) throw usage('slipway.config.json has no release block; a <tagPrefix>-D<n> tag has no release');
  const version = currentVersion(root, config, ref);
  const changelog = reader(root, ref)(CHANGELOG);
  let section = null;
  if (changelog !== null) {
    section = changelogSection(changelog, version);
    if (section === null) throw usage(`${CHANGELOG} has no "## ${version}" section; slipway release bump writes it`);
    if (out) writeFileSync(out, section);
  }
  return { version, tag: releaseTag(config, version), title: releaseTitle(config, version), notes: section };
}

/** The tag a shipped deliverable gets: `<tagPrefix>-D<n>`, or the release tag of the current version, or of `ref`'s. */
export function tagName(root, config, n, ref) {
  if (!config.release) return `${config.tagPrefix}-D${n}`;
  return releaseTag(config, currentVersion(root, config, ref));
}

/**
 * The second tag of a release in a plugin repository: `<plugin name>--v<version>`, the name Claude Code resolves a
 * plugin dependency's version range against. Claude Code takes the version from the tag, not from plugin.json, so a
 * tag over a plugin.json that holds another version would pass a plugin off as a release it says it is not: that one
 * is skipped, as `claude plugin tag` refuses it. A plugin.json that holds none gets the tag, its version being the
 * marketplace entry's. Returns { name } or { skipped: <why> }, or {} where there is no release block or no plugin.json.
 */
function pluginTag(root, config, ref) {
  const manifest = config.release ? reader(root, ref)(PLUGIN_MANIFEST) : null;
  if (manifest === null) return {};
  const plugin = JSON.parse(manifest);
  if (!plugin.name) throw usage(`${PLUGIN_MANIFEST} holds no name`);
  const version = currentVersion(root, config, ref);
  const name = `${plugin.name}--v${version}`;
  if (!plugin.version || plugin.version === version) return { name };
  return { skipped: `no ${name}: ${PLUGIN_MANIFEST} holds version ${plugin.version}` };
}

/** The names a lane's merge commit is tagged with, the release tag first: { names, skipped }, `skipped` as pluginTag's. */
function tagNames(root, config, n, ref) {
  const plugin = pluginTag(root, config, ref);
  return { names: [...new Set([tagName(root, config, n, ref), plugin.name].filter(Boolean))], skipped: plugin.skipped };
}

const hasOrigin = (root) => git(root, ['remote', 'get-url', 'origin']).status === 0;

/** The commit each of these tags is on in this clone, by name; one that is not there has none. */
function tagsHere(root, names) {
  const there = names.filter((name) => git(root, ['rev-parse', '-q', '--verify', `refs/tags/${name}`]).status === 0);
  return new Map(there.map((name) => [name, git(root, ['rev-parse', '-q', '--verify', `refs/tags/${name}^{commit}`]).stdout.trim()]));
}

/** The same on origin; throws when it cannot be read. */
function tagsOnOrigin(root, names) {
  const remote = git(root, ['ls-remote', '--tags', 'origin', ...names.flatMap((name) => [`refs/tags/${name}`, `refs/tags/${name}^{}`])]);
  if (remote.status !== 0) throw new Error(`git ls-remote --tags origin: ${remote.stderr.trim()}`);
  const shas = new Map(remote.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t').reverse()));
  // An annotated tag is an object of its own, and `^{}` is what it is on.
  return new Map(names.filter((name) => shas.has(`refs/tags/${name}`)).map((name) => [name, shas.get(`refs/tags/${name}^{}`) ?? shas.get(`refs/tags/${name}`)]));
}

/** Which of the tags the merge of `ref` would get are there already, here or on origin. */
export function takenTags(root, config, n, ref) {
  const { names } = tagNames(root, config, n, ref);
  const taken = [tagsHere(root, names), ...(hasOrigin(root) ? [tagsOnOrigin(root, names)] : [])];
  return names.filter((name) => taken.some((tags) => tags.has(name)));
}

/** The merge commit on `ref` whose second parent is `head`, or null. */
export function mergeCommitOf(root, ref, head) {
  const out = git(root, ['rev-list', '--merges', '--parents', '-n', '200', ref]).stdout ?? '';
  return (
    out
      .split('\n')
      .map((l) => l.split(' '))
      .find((p) => p[2] === head)?.[0] ?? null
  );
}

/**
 * Tag the merge commit of a lane: the commit on the default branch whose second parent is the lane's head
 * (§14). `commit` overrides the search (a squash merge has no second parent). Never moves a tag.
 * A plugin repository's release gets its second tag on the same commit; every name is checked before one is made,
 * and a run that fails leaves no tag, here or on origin, so that the next one can finish.
 * For a script, `ref` is the commit to read the version from in the checkout's place, and `again`, with `commit`, says
 * that a run before this one may have been cut off here: a tag that is on that same commit already is then that run's.
 * Returns { names, sha, skipped }, the release tag first.
 */
export function tag(root, config, n, { head, commit, title = '', pr = '', ref, again = false } = {}) {
  const { names, skipped } = tagNames(root, config, n, ref);
  const origin = hasOrigin(root);
  const refuse = (tags, where) => {
    for (const name of names) if (tags.has(name) && !(again && tags.get(name) === commit)) throw usage(`tag ${name} already exists${where}; a tag is never moved`);
  };
  const here = tagsHere(root, names);
  refuse(here, '');
  const there = origin ? tagsOnOrigin(root, names) : new Map();
  refuse(there, ' on origin');
  if (origin) git(root, ['fetch', '-q', 'origin', config.defaultBranch]);
  let sha = commit;
  if (!sha) {
    if (!head) throw usage('tag needs --head <the lane head that was merged>, or --commit for a squash merge');
    const on = origin ? `origin/${config.defaultBranch}` : config.defaultBranch;
    sha = mergeCommitOf(root, on, git(root, ['rev-parse', head]).stdout.trim());
    if (!sha) throw usage(`no merge commit on ${on} has ${head} as its second parent`);
  }
  const made = [];
  const untag = () => made.forEach((name) => git(root, ['tag', '-d', name]));
  const dir = mkdtempSync(path.join(tmpdir(), 'slipway-tag-'));
  try {
    const msg = path.join(dir, 'message');
    writeFileSync(msg, `D${n}. ${title}`.trim() + (pr ? `\n\n${pr}\n` : '\n'));
    for (const name of names.filter((x) => !here.has(x) && !there.has(x))) {
      const t = git(root, ['tag', '-a', '--cleanup=verbatim', '-F', msg, name, sha]);
      if (t.status !== 0) {
        untag();
        throw new Error(`git tag ${name}: ${t.stderr.trim()}`);
      }
      made.push(name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const refs = names.filter((name) => !there.has(name)).map((name) => `refs/tags/${name}`);
  if (origin && refs.length) {
    // Both tags land or neither does. One tag needs no --atomic, which not every server supports.
    const args = ['push', ...(refs.length > 1 ? ['--atomic'] : []), 'origin', ...refs];
    const p = git(root, args);
    if (p.status !== 0) {
      untag();
      throw new Error(`git ${args.join(' ')}: ${p.stderr.trim()}`);
    }
  }
  return { names, sha, skipped };
}
