// The reasons a lane must stop before its merge, decided by script and not by Claude (record 0005, docs/design.md §4.2).
import path from 'node:path';
import { matches } from './glob.mjs';
import { pathGlobs } from './lane.mjs';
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

/**
 * The stop path that holds everything a plan's path names, or null. A glob is judged by a sample path with its
 * wildcards filled in, so `hooks/*.mjs` is in `hooks/**` and `.github/**`, which only might reach a workflow, is in none.
 */
export function stopPathOf(config, glob) {
  const plain = path.posix.normalize(glob.replaceAll('\\', '/'));
  const sample = plain.replace(/\*\*|[*?]/g, (w) => (w === '**' ? '~~/~~' : '~~'));
  // A folder named without its `/**` is the folder's files.
  return stopPaths(config).find((stop) => stop === plain || matches(stop, sample) || (stop.endsWith('/**') && matches(stop, `${sample}/`))) ?? null;
}

/** The reasons to stop that a plan's own text shows: [{ line, reason }], line 1-based. */
export function planStops(plan, config) {
  const stops = [];
  const header = (key) => plan.headerLines[key] + 1;
  if (/^major\b/i.test(headerValue(plan, 'Release') ?? '')) stops.push({ line: header('Release'), reason: 'a major release' });
  if (/^yes\b/i.test(headerValue(plan, 'Migrations') ?? '')) stops.push({ line: header('Migrations'), reason: 'migrations' });
  for (const item of plan.dod) {
    if (/^[*_]*by hand\b/i.test(item.text)) stops.push({ line: item.line + 1, reason: 'a "By hand" item, which only a person can do' });
  }
  for (const step of plan.steps) {
    for (const glob of pathGlobs(step.fields.Paths)) {
      const stop = stopPathOf(config, glob);
      if (stop) stops.push({ line: step.fieldLines.Paths + 1, reason: `step ${step.k}'s path ${glob}${stop === glob ? '' : ` (in ${stop})`}, a stop path` });
    }
  }
  return stops;
}
