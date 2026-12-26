// The reasons a lane must stop before its merge, decided by script and not by Claude (record 0005, docs/design.md §4.2).
import path from 'node:path';
import { digestFiles } from './config.mjs';
import { isGlob, matches } from './glob.mjs';
import { contractOf, headerValue, linkedRecords } from './plan.mjs';

/** What proves or limits a lane: no lane that changes one merges alone, and no config takes one out. */
export const FIXED_STOP_PATHS = [
  'slipway.config.json',
  'slipway.budget.json',
  '.github/workflows/**',
  '.github/actions/**',
  'hooks/**',
  '.claude/hooks/**',
  '.claude/settings.json',
  '.claude/settings.local.json',
];

/** The fixed stop paths and the repository's own, which only add to them. */
export const stopPaths = (config) => [...FIXED_STOP_PATHS, ...config.auto.stopPaths];

/** Without a wildcard, a path names a file or a folder: both readings, as globs. */
const readings = (glob) => (isGlob(glob) ? [glob] : [glob, `${glob}/**`]);

/** Paths a glob names, its wildcards filled at several lengths: `**` as 0 to 5 segments, `*` as 1 to 3 characters. */
function samples(glob) {
  const fill = (segments, length) =>
    glob.replace(/(?<=^|\/)\*\*(\/|$)|\*+|\?/g, (w, end) => {
      if (w === '?') return '~';
      const segment = '~'.repeat(length);
      if (end === undefined) return segment;
      return end ? `${segment}/`.repeat(segments) : Array(Math.max(segments, 1)).fill(segment).join('/');
    });
  return [fill(0, 1), fill(1, 1), fill(2, 2), fill(5, 3)];
}

/** Letter case aside, since Windows and macOS open the same file by either spelling. */
const holds = (stop, glob) => {
  const stops = readings(stop).map((s) => s.toLowerCase());
  return samples(glob.toLowerCase()).every((file) => stops.some((s) => matches(s, file)));
};

/** A path as git writes it: forward slashes, no `./` and no slash at the end. */
const plain = (p) => path.posix.normalize(p.replaceAll('\\', '/')).replace(/\/$/, '');

/**
 * The stop path that holds everything a path or glob names, or null: `hooks/*.mjs` is in `hooks/**`, and `.github/**`,
 * which only might reach a workflow, is in none.
 */
export function stopPathOf(config, glob) {
  return stopPaths(config).find((stop) => readings(plain(glob)).some((r) => holds(stop, r))) ?? null;
}

/** The stop path a changed file is on, or null. A link or a file in the place of a stop path's folder is on it too. */
function stopPathOfFile(config, file) {
  const f = file.toLowerCase();
  return stopPaths(config).find((stop) => readings(stop.toLowerCase()).some((s) => s === `${f}/**` || matches(s, f))) ?? null;
}

/** Whether two sequences with wildcards can stand for the same one: `many` says an element is any run, `same` that two may be equal. */
function meet(a, b, many, same) {
  const t = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(false));
  for (let i = a.length; i >= 0; i--) {
    for (let j = b.length; j >= 0; j--) {
      const inA = i < a.length;
      const inB = j < b.length;
      t[i][j] =
        (!inA && !inB) ||
        (inA && many(a[i]) && (t[i + 1][j] || (inB && t[i][j + 1]))) ||
        (inB && many(b[j]) && (t[i][j + 1] || (inA && t[i + 1][j]))) ||
        (inA && inB && same(a[i], b[j]) && t[i + 1][j + 1]);
    }
  }
  return t[0][0];
}
const segmentsMeet = (p, q) => meet([...p], [...q], (c) => c === '*', (c, d) => c === d || c === '?' || d === '?');
const globsMeet = (a, b) => meet(a.split('/'), b.split('/'), (s) => s === '**', segmentsMeet);

/** True when two paths or globs can name one file, letter case aside. */
export function meets(a, b) {
  const all = (p) => readings(plain(p).toLowerCase());
  return all(a).some((x) => all(b).some((y) => globsMeet(x, y)));
}

/** `a/{b,c}/**` as `a/b/**` and `a/c/**`; braces with no comma are part of a name. */
function unbrace(glob) {
  const m = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/.exec(glob);
  return m ? m[2].split(',').flatMap((x) => unbrace(`${m[1]}${x}${m[3]}`)) : [glob];
}

/**
 * What a step's `Paths:` value holds: { quoted, bare }, the entries in backticks and those outside them. A note in
 * brackets after an entry is left out, and braces name each path they stand for.
 */
function pathEntries(value = '') {
  const text = value.replace(/\s\([^)]*\)/g, '').replace(/\{[^{}]*\}/g, (g) => g.replace(/\s/g, ''));
  // Split at commas and semicolons, those inside braces aside.
  const entries = (s) =>
    (s.match(/(?:\{(?:[^{}]|\{[^{}]*\})*\}|[^,;])+/g) ?? [])
      .map((p) => p.trim())
      .filter(Boolean)
      .flatMap(unbrace);
  return { quoted: [...text.matchAll(/`([^`]+)`/g)].flatMap((m) => entries(m[1])), bare: entries(text.replace(/`[^`]*`/g, ',')) };
}

/**
 * Every path a step may name, for finding stop paths: prose is read as paths too, since a word too many there only adds
 * a reason. An entry with prose after its first word counts by that word alone.
 */
function stepGlobs(step) {
  const { quoted, bare } = pathEntries(step.fields.Paths);
  const all = [...new Set([...quoted, ...bare.flatMap((p) => [p, p.split(/\s/)[0]])].map(plain))];
  return all.filter((g) => !/\s/.test(g) || !all.includes(plain(g.split(/\s/)[0])));
}

/**
 * The paths a plan's steps surely name, for clearing a changed file and for sharing: a word of prose read as a folder
 * would clear every file in it. Where a step has backticks they hold its paths; else each entry is one, or, with prose
 * after it, its first word when that is written as a path.
 */
function claimedGlobs(plan) {
  const claimed = plan.steps.flatMap((step) => {
    const { quoted, bare } = pathEntries(step.fields.Paths);
    if (quoted.length) return quoted;
    return bare.map((p) => (/\s/.test(p) ? p.split(/\s/)[0] : p)).filter((word, i) => word === bare[i] || /[/\\*]|\.\w/.test(word));
  });
  return [...new Set(claimed.filter((p) => !/^none\.?$/i.test(p)).map(plain))];
}

/** Whether a plan adds migrations. Any answer but a plain no is read as a yes. */
export const migrates = (plan) => !/^(no|none)$/i.test(headerValue(plan, 'Migrations') ?? 'no');

/** The reasons to stop that a plan's own text shows: [{ line, reason }], line 1-based. */
export function planStops(plan, config) {
  const stops = [];
  const header = (key) => plan.headerLines[key] + 1;
  if (/^major\b/i.test(headerValue(plan, 'Release') ?? '')) stops.push({ line: header('Release'), reason: 'a major release' });
  // A lane is not merged alone on a value nobody can read.
  if (migrates(plan)) {
    const migrations = headerValue(plan, 'Migrations');
    stops.push({ line: header('Migrations'), reason: /^yes\b/i.test(migrations) ? 'migrations' : `Migrations "${migrations}", which is not "no"` });
  }
  for (const line of plan.byHand) stops.push({ line: line + 1, reason: 'a "By hand" item, which only a person can do' });
  for (const step of plan.steps) {
    for (const glob of stepGlobs(step)) {
      const stop = stopPathOf(config, glob);
      if (stop) stops.push({ line: step.fieldLines.Paths + 1, reason: `step ${step.k}'s path ${glob}${stop === glob ? '' : ` (in ${stop})`}, a stop path` });
    }
  }
  return stops;
}

/**
 * Before anything is built, a step's globs that only may reach a stop path: [{ line, warning }]. Once a step is built,
 * the changed files show what was reached.
 */
export function wideGlobs(plan, config) {
  if (plan.steps.some((s) => s.built)) return [];
  return plan.steps.flatMap((step) =>
    stepGlobs(step).flatMap((glob) => {
      const reached = stopPathOf(config, glob) ? [] : stopPaths(config).filter((stop) => meets(stop, glob));
      return reached.length ? [{ line: step.fieldLines.Paths + 1, warning: `step ${step.k}'s path ${glob} may reach a stop path: ${reached.join(', ')}` }] : [];
    }),
  );
}

/**
 * The reasons to stop among the files a lane changes: one on a stop path, and one that no step's `Paths:` names. The
 * lane's own documents need no step to name them: the plans folder, the records the plan links and their index, and
 * what `slipway digest` writes. A path is compared with `Paths:` letter for letter, since git's paths are exact.
 */
export function fileStops(plan, config, files) {
  const named = claimedGlobs(plan).flatMap(readings);
  const plans = plain(config.docs.plans);
  const records = plain(config.docs.records);
  const links = [plan.header.Records, ...plan.steps.map((s) => s.fields.Records)].flatMap((r) => linkedRecords(r));
  const own = new Set([...['README.md', ...links].map((f) => `${records}/${f}`), ...digestFiles(config)]);
  return files.flatMap((file) => {
    const stop = stopPathOfFile(config, file);
    if (stop) return [`${file} is changed, and is ${stop === file ? '' : `in ${stop}, `}a stop path`];
    if (own.has(file) || file.startsWith(`${plans}/`) || named.some((g) => matches(g, file))) return [];
    return [notNamed(file)];
  });
}

/** The reason of a changed file no step names, which a ship commit's own files are no longer one for. */
export const notNamed = (file) => `${file} is changed, and no step's Paths names it`;

/** Which of these files a plan names, in a step's `Paths:` or as a record it links. */
export function namedFiles(plan, config, files) {
  const named = claimedGlobs(plan).flatMap(readings);
  const links = [plan.header.Records, ...plan.steps.map((s) => s.fields.Records)].flatMap((r) => linkedRecords(r));
  const records = new Set(links.map((f) => `${plain(config.docs.records)}/${f}`));
  return files.filter((file) => records.has(file) || named.some((g) => matches(g, file)));
}

/** The text of a plan's `## Done when`, as it stands, comments with it. */
function doneWhen(plan) {
  let inside = false;
  const lines = plan.lines.filter((l) => {
    if (l.startsWith('## ')) inside = /^## done when\s*$/i.test(l);
    return inside;
  });
  return lines.map((l) => l.trimEnd()).join('\n').trim();
}

/**
 * What differs between two readings of a plan in what limits its lane (record 0007): its header lines, its
 * `## Done when`, and its steps with their `Paths:` and `Records:`, which say what files are the lane's. Its steps'
 * number is part of what the lane may spend. As text.
 */
export function contractChanges(before, after) {
  const keys = [...new Set([...Object.keys(before.header), ...Object.keys(after.header)])];
  const changes = keys.filter((k) => before.header[k] !== after.header[k]).map((k) => `its "- ${k}:" line`);
  const twice = (plan) => plan.repeated.map((r) => plan.lines[r.line].trim()).join('\n');
  if (twice(before) !== twice(after)) changes.push('a header line that stands twice');
  if (doneWhen(before) !== doneWhen(after)) changes.push('its "## Done when"');
  const steps = (plan) => plan.steps.map((s) => s.k).join(',');
  if (steps(before) !== steps(after)) changes.push('its list of steps');
  else {
    for (const [i, s] of before.steps.entries()) {
      for (const key of ['Paths', 'Records']) if (s.fields[key] !== after.steps[i].fields[key]) changes.push(`step ${s.k}'s ${key}`);
    }
  }
  return changes;
}

/**
 * What a session may not do to a decisions file, as text: close, change or remove a line, or write one that is closed
 * already. `before` and `after` are parseDecisions's. A line is named by its kind and step, never by what it says.
 */
export function decisionChanges(before, after) {
  const left = [...after];
  const changes = [];
  const name = (d) => (d.malformed ? 'a line in no known shape' : `the ${d.kind} line of ${d.step}`);
  for (const d of before) {
    const i = left.findIndex((x) => x.text === d.text);
    if (i >= 0) left.splice(i, 1);
    else changes.push(`${name(d)}, which was closed, changed or removed`);
  }
  for (const d of left) if (!d.malformed && !d.open) changes.push(`${name(d)}, which was written as closed`);
  return changes;
}

/** The paths two plans both name, as text: the glob, or the two globs that can name one file. */
export function sharedPaths(a, b) {
  const theirs = claimedGlobs(b);
  return claimedGlobs(a).flatMap((x) => (theirs.includes(x) ? [x] : theirs.filter((y) => meets(x, y)).map((y) => `${x} with ${y}`)));
}

/**
 * The lanes a lane needs that have not merged. `known` is { plans: Map of n → { plan, status }, rows, shipped }. The
 * lane's own status says nothing here: its ship commit writes `shipped` before the merge.
 */
const openNeeds = (known, n) => {
  const p = known.plans.get(n);
  return p ? contractOf(p.plan).needs.filter((m) => !known.shipped.has(m)) : [];
};

/** Every lane that must ship before lane n does, through the lanes it needs. */
export function neededBy(known, n) {
  const seen = new Set();
  const walk = (m) => {
    for (const need of openNeeds(known, m)) {
      if (seen.has(need)) continue;
      seen.add(need);
      walk(need);
    }
  };
  walk(n);
  return seen;
}

/** The first circle a lane's needs run into, as its lanes in order with the first again at the end, or null. */
function circle(known, n) {
  const done = new Set();
  const walk = (m, trail) => {
    if (trail.includes(m)) return [...trail.slice(trail.indexOf(m)), m];
    if (done.has(m)) return null;
    for (const need of openNeeds(known, m)) {
      const found = walk(need, [...trail, m]);
      if (found) return found;
    }
    done.add(m);
    return null;
  };
  return walk(n, []);
}

/**
 * What lane n's `Needs:` shows: { stops, warnings }, as text. A need nothing names and a circle are reasons to stop,
 * since neither ever ships; one that waits for the operator is a warning.
 */
export function needStops(known, n) {
  const stops = [];
  const warnings = [];
  for (const m of openNeeds(known, n)) {
    const need = known.plans.get(m);
    if (!need) {
      if (known.rows.has(m)) warnings.push(`it needs D${m}, which has no plan yet; this lane waits until that one has shipped`);
      else stops.push(`it needs D${m}, which no ledger row, plan or shipped row names`);
      continue;
    }
    const { autonomy } = contractOf(need.plan);
    if (autonomy !== 'to-merge') warnings.push(`it needs D${m}, which is ${autonomy}; this lane waits until the operator ships that one`);
  }
  const round = circle(known, n);
  if (round) stops.push(`its needs go in a circle: ${round.map((m) => `D${m}`).join(', ')}`);
  return { stops, warnings };
}
