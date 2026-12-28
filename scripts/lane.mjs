// Lanes from branches, the ledger's rows, the overlap warning and a lane's stop check (docs/design.md §4.2, §4.7, §14).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { laneBranch, laneFromBranch, laneWorktree } from './config.mjs';
import { changedFiles, changedPaths, currentBranch, defaultRef, listFiles, mainRoot, remoteBranches, showFile } from './git.mjs';
import { matches } from './glob.mjs';
import { format } from './digest.mjs';
import { LEDGER_HEADER, SHIPPED_HEADER, conflictsOutside, ledgerRows, readRows, renderLedger, roadmapEntries, rowLine, sameRows, setRow, shippedLine } from './ledger.mjs';
import { CI_VALUES, branchOf, ciOf, contractOf, decisionsName, linkedRecords, listPlans, parseDecisions, parsePlan, planName, setHeader, statusWord } from './plan.mjs';
import { today } from './records.mjs';
import { fileStops, migrates, needStops, neededBy, planStops, sharedPaths, wideGlobs } from './stops.mjs';

const usage = (message) => Object.assign(new Error(message), { code: 'EUSAGE' });
const posix = (p) => p.split(path.sep).join('/');

/** `D45` or `D45.3` → { n: 45, k: 3 | null }; anything else throws. */
export function parseLaneArg(arg) {
  const m = /^D(\d+)(?:\.(\d+))?$/i.exec(arg ?? '');
  if (!m) throw usage(`"${arg}" is not a deliverable; name one as D<n> or D<n>.<step>`);
  return { n: Number(m[1]), k: m[2] === undefined ? null : Number(m[2]) };
}

/** Lane n's branch: the one its plan names, or lane.branch's where there is no plan or it has no `- Branch:` line. */
const namedBranch = (config, n, plan) => (plan && branchOf(plan)) || laneBranch(config, n);

/**
 * The lane: from the argument, else from the current branch through lane.branch, else from the plan whose
 * `- Branch:` line names the current branch (§14: a branch the pattern does not match).
 */
export function findLane(root, config, arg) {
  const plansDir = path.join(root, config.docs.plans);
  const branch = currentBranch(root);
  let n;
  let k = null;
  if (arg) ({ n, k } = parseLaneArg(arg));
  else {
    n = laneFromBranch(config, branch)?.n;
    if (n === undefined) {
      const named = listPlans(plansDir).filter((p) => branchOf(p.plan) === branch && statusWord(p.plan.header.Status) === 'in progress');
      if (named.length === 1) n = named[0].n;
      else throw usage(`the branch "${branch ?? '(detached)'}" is not a lane; name the lane as D<n>`);
    }
  }
  const planFile = path.join(plansDir, planName(n));
  const plan = existsSync(planFile) ? parsePlan(readFileSync(planFile, 'utf8')) : null;
  const laneBranchName = namedBranch(config, n, plan);
  const decisionsFile = path.join(plansDir, decisionsName(n));
  return {
    n,
    k,
    root,
    plan,
    planFile: posix(path.relative(root, planFile)),
    decisionsFile: posix(path.relative(root, decisionsFile)),
    decisions: existsSync(decisionsFile) ? parseDecisions(readFileSync(decisionsFile, 'utf8')) : [],
    branch: laneBranchName,
    current: branch,
    worktree: laneWorktree(config, mainRoot(root), n),
  };
}

export { branchOf };

const literalPrefix = (glob) => glob.replaceAll('\\', '/').split(/[*?[]/)[0];

/** True when two path globs can name a common file: one's literal prefix starts the other's. */
export function overlaps(a, b) {
  const pa = literalPrefix(a);
  const pb = literalPrefix(b);
  // A glob with no literal prefix (`**/*.sql`) is tested against the other with its wildcards filled in.
  const sample = (g) => g.replaceAll('\\', '/').replace(/\*\*\/?/g, '').replace(/[*?]/g, 'x');
  if (!pa || !pb) return matches(a, sample(b)) || matches(b, sample(a));
  return pa.startsWith(pb) || pb.startsWith(pa);
}

/** A step's `Paths:` value as globs. */
export const pathGlobs = (paths = '') =>
  paths
    .split(/[,;]/)
    .map((p) => p.replace(/`/g, '').trim())
    .filter(Boolean);

/** The conventions skills the config names for the areas a step's paths reach (§4.4). */
export function skillsFor(config, paths) {
  const globs = pathGlobs(paths);
  const skills = [];
  for (const area of Object.values(config.areas)) {
    if (area.paths.some((a) => globs.some((g) => overlaps(a, g)))) for (const s of area.skills) if (!skills.includes(s)) skills.push(s);
  }
  return skills;
}

/** The SKILL.md of a conventions skill the repository keeps, relative to root, or null (a plugin's or a user's skill). */
export function skillFile(root, name) {
  const file = `.claude/skills/${name}/SKILL.md`;
  return existsSync(path.join(root, file)) ? file : null;
}

/** A plan's `## Constraints` section, heading included and comments out, or [] when it has none or it is empty. */
export function constraintLines(plan) {
  const start = plan.lines.findIndex((l) => /^## Constraints\s*$/i.test(l));
  if (start < 0) return [];
  const end = plan.lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const body = plan.lines.slice(start + 1, end < 0 ? plan.lines.length : end).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim();
  return body ? [plan.lines[start], '', ...body.split('\n')] : [];
}

/**
 * What `slipway lane --step <k>` prints for the builder (§4.4): the plan's header, its constraints and the step's
 * section, the lane branch, the decisions file, and each conventions skill with its SKILL.md path, which the builder
 * reads, or that the repository does not keep it, from the checkout the lane was found in. Returns
 * { text, step, skills: [{ name, file | null }] }, or null with no such step.
 */
export function stepBrief(config, lane, k) {
  const { plan } = lane;
  const step = plan.steps.find((s) => s.k === k);
  if (!step) return null;
  const head = plan.lines.slice(0, plan.lines.findIndex((l) => l.startsWith('## ')));
  const constraints = constraintLines(plan);
  const text = [...head, ...(constraints.length ? [...constraints, ''] : []), ...plan.lines.slice(step.start, step.end)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  const skills = skillsFor(config, step.fields.Paths ?? '').map((name) => ({ name, file: skillFile(lane.root, name) }));
  const lines = [
    text,
    '',
    `Lane branch: ${lane.branch}${lane.current === lane.branch ? '' : ` (checked out: ${lane.current ?? 'detached'})`}`,
    `Decisions file: ${lane.decisionsFile}`,
    `Conventions skills:${skills.length ? '' : ' none'}`,
    ...skills.map((s) => `- ${s.name}: ${s.file ?? 'not found in .claude/skills'}`),
  ];
  return { text: lines.join('\n'), step, skills };
}

const originRef = (branch) => `refs/remotes/origin/${branch}`;
const plansPath = (config) => posix(path.normalize(config.docs.plans));
const planNumbers = (files) => files.map((f) => /^D(\d+)\.md$/.exec(f)).filter(Boolean).map((m) => Number(m[1]));

/**
 * The lane branches on origin, fetched first: [{ ref, n, patterned }]. None when there is no origin (§4.1: a planned
 * or open row reaches the default branch only with its lane). A branch the lane.branch pattern matches is lane n's;
 * any other is a lane where a plan it adds or changes since the default branch names it in `- Branch:` (§14), as
 * findLane reads a checkout. `branches` is what remoteBranches gave a caller that has fetched already.
 */
export function remoteLanes(root, config, branches = remoteBranches(root)) {
  const dir = plansPath(config);
  const base = `refs/remotes/origin/${config.defaultBranch}`;
  const lanes = [];
  for (const branch of branches) {
    if (branch === 'HEAD' || branch === config.defaultBranch) continue;
    const ref = originRef(branch);
    const n = laneFromBranch(config, branch)?.n;
    if (n !== undefined) {
      lanes.push({ ref, n, patterned: true });
      continue;
    }
    for (const m of planNumbers(changedFiles(root, base, ref, dir) ?? listFiles(root, ref, dir))) {
      const text = showFile(root, ref, `${dir}/${planName(m)}`);
      if (text !== null && branchOf(parsePlan(text)) === branch) lanes.push({ ref, n: m, patterned: false });
    }
  }
  return lanes;
}

/** The plan a lane branch on origin holds for its own lane, as { n, plan }, or null. */
function remotePlan(root, config, lane) {
  const text = showFile(root, lane.ref, `${plansPath(config)}/${planName(lane.n)}`);
  return text === null ? null : { n: lane.n, file: planName(lane.n), plan: parsePlan(text), ref: lane.ref };
}

/**
 * Every lane there is to see, from the checked-out tree, the default branch and the lane branches on origin (`lanes`):
 * { plans, rows, shipped, own }, with `plans` a Map of n → { n, plan, status }, `rows` the numbers a ledger row or a
 * roadmap entry names, `shipped` those that have merged: SHIPPED.md's on the default branch, since a lane's ship commit
 * writes its row before the merge; the checked-out one's only where there is no default branch to read. A lane's plan is
 * the one its own branch holds, the branch it names where two do, since a copy elsewhere is as old as that branch's cut;
 * `own` is a Map of those alone, n → { n, plan, ref, claims }, `claims` the branches whose plan for the lane names that
 * same branch: with two of them nothing says which is the lane's. Lane `mine.n`'s plan is `mine.plan`, where `mine` is given.
 */
function knownLanes(root, config, lanes, mine) {
  const dir = plansPath(config);
  const files = ledgerFiles(root, config);
  const base = defaultRef(root, config.defaultBranch);
  const at = (ref, name) => showFile(root, ref, `${dir}/${name}`) ?? '';
  const refs = [...new Set([...(base ? [base] : []), ...lanes.map((l) => l.ref)])];
  const rows = new Set([
    ...[readIf(files.readme), ...refs.map((r) => at(r, 'README.md'))].flatMap((text) => readRows(text)),
    ...[readIf(files.roadmap), ...refs.map((r) => at(r, 'ROADMAP.md'))].flatMap(roadmapEntries),
  ].map((r) => r.n));
  const shipped = new Set(readRows(base ? at(base, 'SHIPPED.md') : readIf(files.shipped), SHIPPED_HEADER).map((r) => r.n));
  const own = new Map();
  for (const lane of lanes) {
    const p = remotePlan(root, config, lane);
    if (!p) continue;
    const before = own.get(lane.n);
    const branch = namedBranch(config, p.n, p.plan);
    const claims = [...(before?.claims ?? []), ...(p.ref === originRef(branch) ? [branch] : [])];
    own.set(lane.n, { ...(!before || p.ref === originRef(branch) ? p : before), claims });
  }
  const plans = new Map();
  for (const { n, plan } of [...listPlans(files.dir), ...own.values(), ...(mine ? [mine] : [])]) plans.set(n, { n, plan, status: statusWord(plan.header.Status) });
  return { plans, rows, shipped, own };
}

/**
 * The lanes origin's branches hold a plan for and that have not merged, for the queue of `slipway auto` (record 0007):
 * { found, known, lanes }, `found` in number order, each a lane as findLane gives it, read from its branch and from no
 * checkout, with `ref`, `status`, `names`, the branch its plan is for, and `claims` (knownLanes) beside. `known` and
 * `lanes` go to laneStops, so that it reads nothing twice.
 */
export function openLanes(root, config, branches) {
  const lanes = remoteLanes(root, config, branches);
  const known = knownLanes(root, config, lanes);
  const dir = plansPath(config);
  const found = [...known.own.values()]
    .filter(({ n }) => !known.shipped.has(n))
    .sort((a, b) => a.n - b.n)
    .map(({ n, plan, ref, claims }) => ({
      n,
      plan,
      names: namedBranch(config, n, plan),
      claims,
      status: statusWord(plan.header.Status),
      ref,
      branch: ref.slice(originRef('').length),
      current: null,
      planFile: `${dir}/${planName(n)}`,
      decisionsFile: `${dir}/${decisionsName(n)}`,
    }));
  return { found, known, lanes };
}

/**
 * §4.2: the plans, open or scoped and not yet open, that name a record or a path this one names, or that add
 * migrations as it does. A pair where one needs the other, itself or through another lane, never runs at once and is
 * not named.
 */
export function overlapWarnings(root, config, n) {
  const mine = listPlans(path.join(root, config.docs.plans)).find((p) => p.n === n);
  if (!mine) throw usage(`no plan D${n}`);
  const known = knownLanes(root, config, remoteLanes(root, config), mine);
  const needed = neededBy(known, n);
  const warnings = [];
  const myRecords = linkedRecords(mine.plan.header.Records);
  for (const o of [...known.plans.values()].sort((a, b) => a.n - b.n)) {
    if (o.n === n || known.shipped.has(o.n) || !['planned', 'in progress'].includes(o.status)) continue;
    if (needed.has(o.n) || neededBy(known, o.n).has(n)) continue;
    const pair = `D${n} and D${o.n} (${o.status})`;
    const records = linkedRecords(o.plan.header.Records).filter((r) => myRecords.includes(r));
    if (records.length) warnings.push(`${pair} both name ${records.join(', ')}`);
    const paths = sharedPaths(mine.plan, o.plan);
    if (paths.length) warnings.push(`${pair} share paths: ${paths.join(', ')}`);
    if (migrates(mine.plan) && migrates(o.plan)) warnings.push(`${pair} both add migrations`);
  }
  return warnings;
}

/**
 * Where a lane is read for its stops: the checkout when it has the lane's branch, uncommitted changes with it; else the
 * branch on origin, or the local one where origin has none. { plan, decisions, head, tree }, with `head` null when only
 * a copy of the plan is here; null with no plan anywhere.
 */
function laneSource(root, lane, lanes) {
  if (lane.plan && lane.current === lane.branch) return { plan: lane.plan, decisions: lane.decisions, head: 'HEAD', tree: true };
  const named = `refs/remotes/origin/${lane.branch}`;
  const refs = lanes.filter((l) => l.n === lane.n).map((l) => l.ref).sort((a, b) => (b === named) - (a === named));
  for (const head of [...refs, `refs/heads/${lane.branch}`]) {
    const text = showFile(root, head, lane.planFile);
    if (text !== null) return { plan: parsePlan(text), decisions: parseDecisions(showFile(root, head, lane.decisionsFile) ?? ''), head, tree: false };
  }
  return lane.plan ? { plan: lane.plan, decisions: lane.decisions, head: null, tree: false } : null;
}

/**
 * The reasons a lane must stop before its merge (record 0005, §4.2): { stops, warnings, refused }, the first two as
 * lines of text; null when the lane has no plan. What cannot be read is a reason. `refused` is a reason in a lane that
 * is to-merge, or whose `Autonomy:` cannot be read and may be. `lanes` and `known` are openLanes's, where it was read.
 */
export function laneStops(root, config, lane, { lanes = remoteLanes(root, config), known } = {}) {
  const source = laneSource(root, lane, lanes);
  if (!source) return null;
  const { plan, head, tree } = source;
  const contract = contractOf(plan);
  const at = (line, text) => `${lane.planFile}:${line}: ${text}`;
  const stops = [...contract.problems.map((p) => at(p.line, p.message)), ...planStops(plan, config).map((s) => at(s.line, s.reason))];
  for (const d of source.decisions) {
    if (d.malformed || d.open) stops.push(`${lane.decisionsFile}:${d.line}: ${d.malformed ? 'a line in no known shape' : 'an open decision line'}: ${d.text}`);
  }
  const base = defaultRef(root, config.defaultBranch);
  const files = head && base ? changedPaths(root, base, head, { tree }) : null;
  if (files) stops.push(...fileStops(plan, config, files));
  else stops.push(`the files it changes cannot be read: ${head ? `it has no merge base with ${config.defaultBranch}` : `its branch ${lane.branch} is neither here nor on origin`}`);
  const needs = needStops(known ?? knownLanes(root, config, lanes, { n: lane.n, plan }), lane.n);
  const needsLine = (plan.headerLines.Needs ?? 0) + 1;
  stops.push(...needs.stops.map((s) => at(needsLine, s)));
  const warnings = [...wideGlobs(plan, config).map((w) => at(w.line, w.warning)), ...needs.warnings.map((w) => at(needsLine, w))];
  const mayMerge = contract.autonomy === 'to-merge' || contract.problems.some((p) => p.key === 'Autonomy');
  return { stops, warnings, refused: mayMerge && stops.length > 0 };
}

// ---- the ledger's rows -------------------------------------------------------------------------------------

const ledgerFiles = (root, config) => {
  const dir = path.join(root, config.docs.plans);
  return { dir, readme: path.join(dir, 'README.md'), shipped: path.join(dir, 'SHIPPED.md'), roadmap: path.join(dir, 'ROADMAP.md') };
};
const readIf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

const roadmapNumbers = (text) => [...text.matchAll(/\bD(\d+)\b/g)].map((m) => Number(m[1]));

/**
 * The number after every deliverable the ledger, the shipped rows, the roadmap and the plans name, in the
 * checked-out tree and on each lane branch on origin: a row planned or scoped there is not on the default branch yet.
 * A branch the pattern does not match gives its own plan's number and its roadmap's, not the plans it carries.
 */
export function nextDeliverable(root, config) {
  const f = ledgerFiles(root, config);
  const nums = [
    ...readRows(readIf(f.readme)).map((r) => r.n),
    ...readRows(readIf(f.shipped), SHIPPED_HEADER).map((r) => r.n),
    ...roadmapNumbers(readIf(f.roadmap)),
    ...listPlans(f.dir).map((p) => p.n),
  ];
  const dir = plansPath(config);
  for (const lane of remoteLanes(root, config)) {
    nums.push(lane.n, ...(lane.patterned ? planNumbers(listFiles(root, lane.ref, dir)) : []), ...roadmapNumbers(showFile(root, lane.ref, `${dir}/ROADMAP.md`) ?? ''));
  }
  return Math.max(0, ...nums) + 1;
}

const rel = (root, p) => posix(path.relative(root, p));

/**
 * The ledger as its sources make it (§4.7): the plans' headers and the roadmap's planned entries. `edits` stands
 * in for files about to be written — `status` ({ [n]: status } for plans), `roadmap` and `shipped` texts.
 * Returns { text, rows, current, problems }; text is null when the table already holds the rows.
 */
export function generatedLedger(root, config, { status = {}, roadmap, shipped } = {}) {
  const f = ledgerFiles(root, config);
  const current = readFileSync(f.readme, 'utf8');
  const plans = planSources(f.dir).map((p) => ({ ...p, status: status[p.n] ?? p.status }));
  const shippedRows = readRows(shipped ?? readIf(f.shipped), SHIPPED_HEADER).map((r) => r.n);
  const rows = ledgerRows(plans, roadmapEntries(roadmap ?? readIf(f.roadmap)), shippedRows);
  const where = `${config.docs.plans}/README.md`;
  // A row with no source is refused, not dropped: it would be the only place its title is written.
  const kept = new Set([...rows.map((r) => r.n), ...shippedRows]);
  const problems = readRows(current)
    .filter((r) => !kept.has(r.n))
    .map((r) => {
      const plan = plans.find((p) => p.n === r.n);
      const why = plan ? `its plan's Status is "${plan.status}", not planned or in progress,` : 'has no plan';
      return `${where}:${r.line + 1}: D${r.n} ${why} and no "### D${r.n} — <title>" entry under "## Planned" in ROADMAP.md; add one, or remove the row`;
    });
  for (const line of conflictsOutside(current)) problems.push(`${where}:${line}: a merge conflict outside the table's rows; resolve it by hand, then run slipway ledger generate`);
  return { text: sameRows(current, rows) ? null : renderLedger(current, rows), rows, current, problems };
}

/** Write the generated ledger, through commands.format. Returns the paths written. */
function writeLedger(root, config, gen) {
  if (gen.problems.length) throw usage(gen.problems.join('\n'));
  if (gen.text === null) return [];
  const file = ledgerFiles(root, config).readme;
  writeFileSync(file, gen.text);
  try {
    format(root, config, [rel(root, file)]);
  } catch (err) {
    writeFileSync(file, gen.current);
    throw err;
  }
  return [rel(root, file)];
}

/** `slipway ledger generate [--check]`: write the table from the plans' headers, or say it is stale. */
export function generateLedger(root, config, { check = false } = {}) {
  const gen = generatedLedger(root, config);
  if (check || gen.problems.length) return { written: [], stale: gen.text !== null, problems: gen.problems };
  return { written: writeLedger(root, config, gen), stale: false, problems: [] };
}

/** The roadmap with an entry added after the `## Planned` heading's entries. */
export function addEntry(text, entry) {
  const crlf = /\r\n/.test(text ?? '');
  let roadmap = (text || '# Roadmap\n').replace(/\r\n/g, '\n');
  // The heading roadmapEntries reads, exactly: "## Planned work" is another section.
  const planned = /^##\s+Planned\s*$/m.exec(roadmap)?.index ?? -1;
  if (planned >= 0) {
    // Before the next "## " heading, or at the end.
    const next = roadmap.indexOf('\n## ', planned + 1);
    const at = next >= 0 ? next + 1 : roadmap.length;
    roadmap = `${roadmap.slice(0, at).trimEnd()}\n\n${entry}${next >= 0 ? `\n${roadmap.slice(at)}` : ''}`;
  } else roadmap = `${roadmap.trimEnd()}\n\n## Planned\n\n${entry}`;
  roadmap = roadmap.replace(/\n*$/, '\n');
  return crlf ? roadmap.replace(/\n/g, '\r\n') : roadmap;
}

/** The roadmap without D<n>'s entry: the one under `## Planned` when it has one, else the first anywhere. */
export function removeEntry(text, n) {
  const entry = new RegExp(`^### D${n}\\b[^\\n]*\\n[\\s\\S]*?(?=^##|(?![\\s\\S]))`, 'm');
  const start = /^##\s+Planned\s*$/m.exec(text);
  if (start) {
    const next = text.slice(start.index + start[0].length).search(/^## /m);
    const end = next < 0 ? text.length : start.index + start[0].length + next;
    const section = text.slice(start.index, end);
    if (entry.test(section)) return text.slice(0, start.index) + section.replace(entry, '') + text.slice(end);
  }
  return entry.test(text) ? text.replace(entry, '') : null;
}

/** The plans as the ledger reads them: [{ n, file, title, status }]. */
export const planSources = (dir) => listPlans(dir).map(({ n, file, plan }) => ({ n, file, title: plan.title, status: statusWord(plan.header.Status), statusText: plan.header.Status ?? '' }));

/** Add a planned row: its roadmap entry, and the table regenerated. Returns n. */
export function addRow(root, config, title, scope) {
  const f = ledgerFiles(root, config);
  const n = nextDeliverable(root, config);
  const roadmap = addEntry(readIf(f.roadmap), `### D${n} — ${title}\n\n${scope ? `${scope}\n` : ''}`);
  const gen = generatedLedger(root, config, { roadmap });
  if (gen.problems.length) throw usage(gen.problems.join('\n'));
  if (!gen.rows.some((r) => r.n === n)) throw new Error(`D${n}'s roadmap entry would not make a row; ROADMAP.md needs a "## Planned" heading`);
  // The table first: it alone goes through the formatter, and it is put back when that fails.
  writeLedger(root, config, gen);
  writeFileSync(f.roadmap, roadmap);
  return n;
}

/** A row as its sources make it, or a usage error naming where it would come from. */
function sourceRow(root, config, n) {
  const row = generatedLedger(root, config).rows.find((r) => r.n === n);
  if (!row) throw usage(`no row D${n}: no open plan ${config.docs.plans}/${planName(n)} and no "### D${n} — <title>" entry under "## Planned" in ROADMAP.md`);
  return row;
}

/** Set a plan header's Status, and regenerate the table. Returns the paths written. */
export function setStatus(root, config, n, status) {
  if (!['planned', 'in progress'].includes(status)) throw usage('a ledger row is "planned" or "in progress"; /slipway:ship moves it to SHIPPED.md');
  const f = ledgerFiles(root, config);
  sourceRow(root, config, n);
  const planFile = path.join(f.dir, planName(n));
  if (!existsSync(planFile) && status !== 'planned') throw usage(`D${n} has no plan yet; /slipway:scope writes ${config.docs.plans}/${planName(n)} first`);
  // Every new text is made before any file is written, so a failure leaves both as they were.
  const old = existsSync(planFile) ? readFileSync(planFile, 'utf8') : null;
  const plan = old !== null ? setHeader(old, 'Status', status) : null;
  const gen = generatedLedger(root, config, { status: { [n]: status } });
  if (gen.problems.length) throw usage(gen.problems.join('\n'));
  const written = writeLedger(root, config, gen);
  if (plan !== null && plan !== old) {
    writeFileSync(planFile, plan);
    written.push(rel(root, planFile));
  }
  return written;
}

/**
 * Write the CI value of a lane, as findLane gives it, to its plan's `- CI:` line (record 0009). Only in the lane's own
 * checkout, since another branch's copy of the plan is not the one its steps read, and only while nothing else in the plan
 * waits to be committed, since the caller then commits the whole file. Returns { file, written, uncommitted }: `written`
 * false when the line has the value already, `uncommitted` when the value is not the last commit's, as also after a run
 * that was cut off before it committed.
 */
export function setCi(root, config, lane, value) {
  if (!CI_VALUES.includes(value)) throw usage(`--ci must be one of ${CI_VALUES.join(', ')}`);
  if (config.forge === 'none' && value !== 'off') throw usage('--ci must be off when forge is none (§4.6)');
  if (lane.current !== lane.branch) throw usage(`${lane.branch} is not checked out here; run it in the checkout of D${lane.n}: ${lane.worktree}`);
  if (!lane.plan) throw usage(`D${lane.n} has no plan at ${lane.planFile}; /slipway:scope writes it`);
  if (statusWord(lane.plan.header.Status) === 'shipped') throw usage(`D${lane.n} is shipped; its CI value stays as it was`);
  if (!('CI' in lane.plan.header)) throw usage(`${lane.planFile} has no "- CI:" line; add one to its header`);
  const file = lane.planFile;
  const planFile = path.join(root, file);
  const text = readFileSync(planFile, 'utf8');
  const committed = showFile(root, 'HEAD', file) ?? '';
  // Git may change the line ends, and showFile trims.
  const lines = (t) => t.trim().split(/\r?\n/);
  const withoutCi = (t) => lines(t).toSpliced(parsePlan(t.trim()).headerLines.CI ?? Infinity, 1).join('\n');
  if (withoutCi(text) !== withoutCi(committed)) throw usage(`${file} has changes beside its "- CI:" line that are not committed; commit them or take them out first`);
  const written = ciOf(lane.plan) !== value;
  const next = written ? setHeader(text, 'CI', value) : text;
  if (written) writeFileSync(planFile, next);
  return { file, written, uncommitted: lines(next).join('\n') !== lines(committed).join('\n') };
}

/** Move a row to SHIPPED.md with its date and pull request, mark the plan shipped, regenerate (§4.5 step 4). */
export function shipRow(root, config, n, { pr = '', date = today() } = {}) {
  const f = ledgerFiles(root, config);
  const row = sourceRow(root, config, n);
  if (!existsSync(f.shipped)) throw usage(`${config.docs.plans}/SHIPPED.md is missing; run slipway init`);
  // Every new text is made before any file is written, so a failure never loses the row.
  const shipped = setRow(readFileSync(f.shipped, 'utf8'), { n, title: row.title, date, pr, link: row.link }, SHIPPED_HEADER, shippedLine);
  const planFile = path.join(f.dir, planName(n));
  const plan = existsSync(planFile) ? setHeader(readFileSync(planFile, 'utf8'), 'Status', `shipped ${date}`) : null;
  // The row's roadmap entry is done with: SHIPPED.md and the plan carry it from here (§4.7).
  const oldRoadmap = readIf(f.roadmap);
  const roadmap = removeEntry(oldRoadmap, n);
  const gen = generatedLedger(root, config, { status: { [n]: 'shipped' }, roadmap: roadmap ?? oldRoadmap, shipped });
  if (gen.problems.length) throw usage(gen.problems.join('\n'));
  // The table first: it alone goes through the formatter, and it is put back when that fails.
  const ledger = writeLedger(root, config, gen);
  writeFileSync(f.shipped, shipped);
  const written = [rel(root, f.shipped), ...ledger];
  if (plan !== null) writeFileSync(planFile, plan);
  if (roadmap !== null) writeFileSync(f.roadmap, roadmap);
  return [...written, ...(plan !== null ? [rel(root, planFile)] : []), ...(roadmap !== null ? [rel(root, f.roadmap)] : [])];
}

export { LEDGER_HEADER, rowLine };
