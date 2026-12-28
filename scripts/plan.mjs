// Plans and decisions files: reading their shape (docs/design.md §4.1, §4.3, §4.6, §14).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const CI_VALUES = ['on', 'at-ship', 'off'];
export const RELEASE_PARTS = ['patch', 'minor', 'major'];
export const AUTONOMY_VALUES = ['off', 'to-ready', 'to-merge'];
/** US dollars at list prices, where a plan has no `- Spend:` line (record 0005). */
export const DEFAULT_SPEND = { step: 8, ship: 3 };

const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
/** The text with its comments blanked, line numbers kept; a `<!--` quoted in a code span opens none. */
const maskComments = (text) => text.replace(/`[^`\n]*`|<!--[\s\S]*?-->/g, (m) => (m[0] === '`' ? m : m.replace(/[^\r\n]/g, ' ')));
const HEADER = /^- ([A-Z][A-Za-z ]*):[ \t]*(.*)$/;
const FIELD = /^- (Done when|Records|Paths|Parts):[ \t]*(.*)$/;
const BY_HAND = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?[*_]*by hand\b/i;

export const planName = (n) => `D${n}.md`;

/** The branch a plan's `- Branch:` line names, or null. */
export const branchOf = (plan) => (plan.header.Branch ?? '').replace(/`/g, '').trim() || null;
export const decisionsName = (n) => `D${n}.decisions.md`;

/** A plan's status word: planned, in progress, shipped, or the line's text when it is none of those. */
export function statusWord(value = '') {
  const v = value.trim().toLowerCase();
  if (v.startsWith('in progress')) return 'in progress';
  if (v.startsWith('shipped')) return 'shipped';
  if (v.startsWith('planned')) return 'planned';
  return v;
}

/** The record files a `Records:` value links, by base name. */
export const linkedRecords = (value = '') => [...value.matchAll(/\]\(([^)\s]+\.md)\)/g)].map((m) => path.posix.basename(m[1].replaceAll('\\', '/')));

/** A header line's value without backticks, or null when the plan has no such line. */
export const headerValue = (plan, key) => (key in plan.header ? plan.header[key].replace(/`/g, '').trim() : null);

/**
 * A lane's CI value as its plan's `- CI:` line has it (record 0009): the line's first word, so that a note may follow,
 * or null where there is no line or the word is none of CI_VALUES. Everything that acts on the value reads it here.
 */
export function ciOf(plan) {
  const word = (headerValue(plan, 'CI') ?? '').split(/\s/)[0];
  return CI_VALUES.includes(word) ? word : null;
}

/** The header lines that say how far a lane goes alone, or that stop it: each may stand once. */
const ONCE = ['Autonomy', 'Needs', 'Spend', 'Release', 'Migrations'];

const NEED = /^D(0|[1-9]\d*)$/;
const DOLLARS = String.raw`\$(\d+(?:\.\d{1,2})?)`;
const SPEND = new RegExp(`^${DOLLARS} per step, ${DOLLARS} for the ship$`);

/**
 * How far a plan's lane may go alone (record 0005): { autonomy, needs, spend, problems }, with the record's defaults
 * where a line is absent. A value it cannot read, or a line that stands twice, is a problem, { key, line, message }
 * with line 1-based, and leaves the default in its place, so a caller that acts on the contract stops on any problem
 * first.
 */
export function contractOf(plan) {
  const contract = { autonomy: 'off', needs: [], spend: { ...DEFAULT_SPEND }, problems: [] };
  const bad = (key, message, line = plan.headerLines[key]) => contract.problems.push({ key, line: line + 1, message });
  const repeated = plan.repeated.filter((r) => ONCE.includes(r.key));
  for (const r of repeated) bad(r.key, `a second "- ${r.key}:" line; keep one`, r.line);
  const read = (key) => (repeated.some((r) => r.key === key) ? null : headerValue(plan, key));

  const autonomy = read('Autonomy');
  if (AUTONOMY_VALUES.includes(autonomy)) contract.autonomy = autonomy;
  else if (autonomy !== null) bad('Autonomy', `Autonomy must be one of ${AUTONOMY_VALUES.join(', ')}`);

  const needs = read('Needs');
  if (needs !== null && needs !== 'none') {
    const named = needs.split(',').map((s) => NEED.exec(s.trim()));
    if (named.some((m) => !m)) bad('Needs', 'Needs must be none, or deliverables separated by commas, such as D9, D11');
    else {
      const lanes = [...new Set(named.map((m) => Number(m[1])))];
      if (lanes.includes(plan.n)) bad('Needs', `D${plan.n} cannot need itself`);
      else contract.needs = lanes;
    }
  }

  const spend = read('Spend');
  if (spend !== null) {
    const [step, ship] = (SPEND.exec(spend) ?? []).slice(1).map(Number);
    if (step > 0 && ship > 0) contract.spend = { step, ship };
    else bad('Spend', 'Spend must read "$<amount> per step, $<amount> for the ship", each above zero');
  }
  return contract;
}

/**
 * Parse a plan. Returns { n, title, header, headerLines, repeated, dod, byHand, steps, lines }, where each step is
 * { k, title, built, fields, fieldLines, start, end } with every line a 0-based index (end exclusive). What a comment
 * holds is not read; `lines` is the text as it stands. The first header line of a name counts, and `repeated` has the
 * others, as { key, line }; `byHand` has the lines of the definition of done's items that start with "By hand", in
 * any list shape, with a checkbox or without.
 */
export function parsePlan(text) {
  const raw = text.split(/\r?\n/);
  const lines = maskComments(text).split(/\r?\n/);
  const h1 = lines.findIndex((l) => l.startsWith('# '));
  const m = /^# D(\d+)\.\s*(.*)$/.exec(lines[h1] ?? '');
  const plan = { n: m ? Number(m[1]) : null, title: m ? m[2].trim() : (lines[h1] ?? '').slice(2).trim(), header: {}, headerLines: {}, repeated: [], dod: [], byHand: [], steps: [], lines: raw };
  let i = h1 + 1;
  for (; i < lines.length && !lines[i].startsWith('## '); i++) {
    const hm = HEADER.exec(lines[i]);
    if (hm && hm[1] in plan.header) plan.repeated.push({ key: hm[1], line: i });
    else if (hm) {
      plan.header[hm[1]] = hm[2].trim();
      plan.headerLines[hm[1]] = i;
    }
  }
  let section = null;
  let step = null;
  const closeStep = (end) => {
    if (step) {
      step.end = end;
      plan.steps.push(step);
      step = null;
    }
  };
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('## ')) {
      closeStep(i);
      section = line.slice(3).trim().toLowerCase();
      continue;
    }
    if (section === 'done when') {
      const c = /^- \[( |x|X)\] (.+)$/.exec(line);
      if (c) plan.dod.push({ done: c[1] !== ' ', text: c[2].trim(), line: i });
      if (BY_HAND.test(line)) plan.byHand.push(i);
    } else if (section === 'steps') {
      const s = /^### (\d+)\.\s*(.*)$/.exec(line);
      if (s) {
        closeStep(i);
        step = { k: Number(s[1]), title: s[2].trim(), built: null, builtLine: null, fields: {}, fieldLines: {}, start: i };
        continue;
      }
      if (!step) continue;
      const box = /^- \[( |x|X)\] Built\b/.exec(line);
      if (box) {
        step.built = box[1] !== ' ';
        step.builtLine = i;
      }
      const f = FIELD.exec(line);
      if (f) {
        step.fields[f[1]] = stripComments(f[2]).trim();
        step.fieldLines[f[1]] = i;
      }
    }
  }
  closeStep(lines.length);
  return plan;
}

/** The plan's header and one step's section, as the builder reads them (§4.4). */
export function stepText(plan, k) {
  const step = plan.steps.find((s) => s.k === k);
  if (!step) return null;
  const head = plan.lines.slice(0, plan.lines.findIndex((l) => l.startsWith('## ')));
  return [...head, ...plan.lines.slice(step.start, step.end)].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

/** Tick a step's Built box. Returns the new text. */
export function tickStep(text, k) {
  const plan = parsePlan(text);
  const step = plan.steps.find((s) => s.k === k);
  if (!step || step.builtLine === null) throw new Error(`step ${k} has no "- [ ] Built" line`);
  plan.lines[step.builtLine] = plan.lines[step.builtLine].replace(/^- \[ \]/, '- [x]');
  return plan.lines.join('\n');
}

/** Set a header line's value. Returns the new text, every other line and each line end as it was. */
export function setHeader(text, key, value) {
  const at = parsePlan(text).headerLines[key];
  if (at === undefined) throw new Error(`the plan has no "- ${key}:" line`);
  const lines = text.split('\n');
  lines[at] = `- ${key}: ${value}${lines[at].endsWith('\r') ? '\r' : ''}`;
  return lines.join('\n');
}

const ITEM = /^- (Provisional|Owed) \(D(\d+)\.(\d+)\):\s*\S/;
const CLOSED = /\b(Ratified \d{4}-\d{2}-\d{2}|Overturned \d{4}-\d{2}-\d{2},\s*\S|Paid D\d+\.\d+|Carried \d{4}-\d{2}-\d{2} to D\d+)/;

/**
 * The lines of a decisions file (§4.3): { line, kind, step, open } for each list item outside comments, and
 * { line, malformed } for a list item in no known shape.
 */
export function parseDecisions(text) {
  const out = [];
  const masked = text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
  masked.split(/\r?\n/).forEach((l, i) => {
    if (!/^\s*[-*] /.test(l)) return;
    const m = ITEM.exec(l);
    if (!m) out.push({ line: i + 1, malformed: true, text: l.trim() });
    else out.push({ line: i + 1, kind: m[1], step: `D${m[2]}.${m[3]}`, open: !CLOSED.test(l), text: l.trim() });
  });
  return out;
}

/** Every plan in the plans folder: [{ n, file, plan }], by number. */
export function listPlans(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((file) => ({ file, m: /^D(\d+)\.md$/.exec(file) }))
    .filter((x) => x.m)
    .map(({ file, m }) => ({ n: Number(m[1]), file, plan: parsePlan(readFileSync(path.join(dir, file), 'utf8')) }))
    .sort((a, b) => a.n - b.n);
}
