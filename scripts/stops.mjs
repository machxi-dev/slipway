// The reasons a lane must stop before its merge, decided by script and not by Claude (record 0005, docs/design.md §4.2).
import path from 'node:path';
import { isGlob, matches } from './glob.mjs';
import { headerValue } from './plan.mjs';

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

/**
 * The stop path that holds everything a path or glob names, or null: `hooks/*.mjs` is in `hooks/**`, and `.github/**`,
 * which only might reach a workflow, is in none.
 */
export function stopPathOf(config, glob) {
  const plain = path.posix.normalize(glob.replaceAll('\\', '/')).replace(/\/$/, '');
  return stopPaths(config).find((stop) => readings(plain).some((r) => holds(stop, r))) ?? null;
}

/**
 * The paths a step's `Paths:` value names, prose aside: what stands in backticks, and outside them each entry and its
 * first word. A note in brackets after an entry names none.
 */
function namedPaths(value = '') {
  const text = value.replace(/\s\([^)]*\)/g, '');
  const entries = (s) => s.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
  const quoted = [...text.matchAll(/`([^`]+)`/g)].flatMap((m) => entries(m[1]));
  const bare = entries(text.replace(/`[^`]*`/g, ',')).flatMap((p) => [p, p.split(/\s/)[0]]);
  return [...new Set([...quoted, ...bare])];
}

/** The reasons to stop that a plan's own text shows: [{ line, reason }], line 1-based. */
export function planStops(plan, config) {
  const stops = [];
  const header = (key) => plan.headerLines[key] + 1;
  if (/^major\b/i.test(headerValue(plan, 'Release') ?? '')) stops.push({ line: header('Release'), reason: 'a major release' });
  // Any answer but a plain no is read as a yes: a lane is not merged alone on a value nobody can read.
  const migrations = headerValue(plan, 'Migrations');
  if (migrations !== null && !/^(no|none)$/i.test(migrations)) {
    stops.push({ line: header('Migrations'), reason: /^yes\b/i.test(migrations) ? 'migrations' : `Migrations "${migrations}", which is not "no"` });
  }
  for (const line of plan.byHand) stops.push({ line: line + 1, reason: 'a "By hand" item, which only a person can do' });
  for (const step of plan.steps) {
    for (const glob of namedPaths(step.fields.Paths)) {
      const stop = stopPathOf(config, glob);
      if (stop) stops.push({ line: step.fieldLines.Paths + 1, reason: `step ${step.k}'s path ${glob}${stop === glob ? '' : ` (in ${stop})`}, a stop path` });
    }
  }
  return stops;
}
