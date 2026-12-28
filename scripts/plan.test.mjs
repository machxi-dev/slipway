import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ciOf, contractOf, parseDecisions,parsePlan, setHeader, stepText, tickStep } from './plan.mjs';
import { render } from './init.mjs';
import { PLUGIN_ROOT } from './testing.mjs';

const PLAN = readFileSync(new URL('./fixtures/plan.md', import.meta.url), 'utf8');

test('a plan’s header, definition of done and steps are read', () => {
  const p = parsePlan(PLAN);
  assert.equal(p.n, 4);
  assert.equal(p.title, 'Refunds');
  assert.equal(p.header.CI, 'at-ship');
  assert.equal(p.header.Branch, '`lane/D4`');
  assert.deepEqual(p.dod.map((d) => d.text), ['`slipway run gate` is green.']);
  assert.deepEqual(p.steps.map((s) => [s.k, s.title, s.built]), [[1, 'The refund model', true], [2, 'The refund endpoint', false]]);
  assert.equal(p.steps[1].fields['Done when'], '`api.test › POST /refunds` passes');
  assert.equal(p.steps[1].fields.Paths, 'src/api/**, web/refunds/**');
});

test('a step’s text is the header and that step’s section only (§4.4)', () => {
  const t = stepText(parsePlan(PLAN), 2);
  assert.ok(t.startsWith('# D4. Refunds\n\n- Status: in progress\n'));
  assert.match(t, /### 2\. The refund endpoint/);
  assert.doesNotMatch(t, /The refund model|Done when\n\n- \[ \]|Asked at scope/);
  assert.equal(stepText(parsePlan(PLAN), 9), null);
});

test('a step is ticked and a header line set in place', () => {
  const t = tickStep(PLAN, 2);
  assert.equal(parsePlan(t).steps[1].built, true);
  assert.equal(t.split('\n').length, PLAN.split('\n').length);
  assert.match(setHeader(PLAN, 'Status', 'shipped 2026-11-27'), /^- Status: shipped 2026-11-27$/m);
  assert.throws(() => setHeader(PLAN, 'Nope', 'x'), /no "- Nope:" line/);
  const crlf = PLAN.replaceAll('\n', '\r\n');
  assert.equal(setHeader(crlf, 'CI', 'off'), crlf.replace('- CI: at-ship\r\n- Branch', '- CI: off\r\n- Branch'), 'the line ends stay');
});

test("a lane's CI value is the first word of its line, or null", () => {
  const ci = (line) => ciOf(parsePlan(PLAN.replace('- CI: at-ship\n- Branch', `${line}- Branch`)));
  for (const line of ['- CI: off\n', '- CI: off (a note)\n', '- CI: `off`\n']) assert.equal(ci(line), 'off', line);
  for (const line of ['- CI: sometimes\n', '- CI: ON\n', '- CI: offline\n', '- CI:\n', '']) assert.equal(ci(line), null, line);
});

test('the plan template parses once rendered', () => {
  const p = parsePlan(render(readFileSync(`${PLUGIN_ROOT}/templates/plan.md`, 'utf8'), { n: 7, title: 'X', records: 'none', ci: 'on', autonomy: 'to-ready', needs: 'D5, D6', branch: 'lane/D7', goal: 'G', 'first step': 'S' }));
  assert.equal(p.n, 7);
  assert.deepEqual(Object.keys(p.header), ['Status', 'Records', 'CI', 'Autonomy', 'Needs', 'Branch']);
  assert.deepEqual(contractOf(p), { autonomy: 'to-ready', needs: [5, 6], spend: { step: 8, ship: 3 }, problems: [] });
  assert.equal(p.steps.length, 1);
  assert.equal(p.steps[0].built, false);
});

const contract = (...lines) => contractOf(parsePlan(PLAN.replace('- CI: at-ship\n', `- CI: at-ship\n${lines.map((l) => `${l}\n`).join('')}`)));

test("a plan without the contract's lines is off and needs nothing", () => {
  assert.deepEqual(contractOf(parsePlan(PLAN)), { autonomy: 'off', needs: [], spend: { step: 8, ship: 3 }, problems: [] });
});

test('Autonomy, Needs and Spend are read from the header (record 0005)', () => {
  assert.deepEqual(contract('- Autonomy: to-merge <!-- asked -->', '- Needs: D9, D11,D9', '- Spend: $5 per step, $2.50 for the ship'), {
    autonomy: 'to-merge',
    needs: [9, 11],
    spend: { step: 5, ship: 2.5 },
    problems: [],
  });
  assert.deepEqual(contract('- Autonomy: `to-ready`', '- Needs: none').problems, []);
});

test('a contract value that cannot be read is a problem and leaves the default', () => {
  const keys = (...lines) => {
    const c = contract(...lines);
    assert.equal(c.autonomy, 'off');
    assert.deepEqual(c.needs, []);
    assert.deepEqual(c.spend, { step: 8, ship: 3 });
    return c.problems.map((p) => p.key);
  };
  for (const v of ['', 'on', 'To-merge', 'to-merge when green', 'off | to-merge']) assert.deepEqual(keys(`- Autonomy: ${v}`), ['Autonomy'], v);
  for (const v of ['', '9', 'D9 D11', 'D9,', 'D09', 'none, D9', 'D4', 'D9, D4']) assert.deepEqual(keys(`- Needs: ${v}`), ['Needs'], v);
  for (const v of ['', '$5', '5 per step, 5 for the ship', '$0 per step, $3 for the ship', '$3 per step, $-1 for the ship']) assert.deepEqual(keys(`- Spend: ${v}`), ['Spend'], v);
  assert.deepEqual(contract('- Needs: D4').problems, [{ key: 'Needs', line: 6, message: 'D4 cannot need itself' }]);
});

test('a header line inside a comment is not read, and the lines keep their numbers', () => {
  const header = (...lines) => parsePlan(PLAN.replace('- CI: at-ship\n', `- CI: at-ship\n${lines.map((l) => `${l}\n`).join('')}`));
  const p = header('<!--', '- Autonomy: to-merge', '- Migrations: yes', '-->', '- Autonomy: off');
  assert.equal(contractOf(p).autonomy, 'off');
  assert.deepEqual(contractOf(p).problems, []);
  assert.equal(p.headerLines.Autonomy, 9);
  assert.ok(!('Migrations' in p.header));
  assert.equal(p.lines[6], '- Autonomy: to-merge', 'the text itself is kept');
  // One that opens after other text, and one only quoted in a code span.
  assert.deepEqual(contractOf(header('Notes <!--', '- Autonomy: to-merge', '-->')).autonomy, 'off');
  assert.equal(contractOf(header('A note opens with `<!--`.', '- Autonomy: to-merge', 'It closes with `-->`.')).autonomy, 'to-merge');
});

test('a contract or stop-bearing line that stands twice is a problem, and its default holds', () => {
  for (const [key, a, b] of [
    ['Autonomy', 'to-merge', 'off'],
    ['Needs', 'D2', 'D3'],
    ['Spend', '$5 per step, $5 for the ship', '$6 per step, $6 for the ship'],
    ['Release', 'minor', 'major'],
    ['Migrations', 'no', 'yes'],
  ]) {
    assert.deepEqual(contract(`- ${key}: ${a}`, `- ${key}: ${b}`), {
      autonomy: 'off',
      needs: [],
      spend: { step: 8, ship: 3 },
      problems: [{ key, line: 7, message: `a second "- ${key}:" line; keep one` }],
    });
  }
});

test('decisions lines are read by shape; marks close them; anything else is malformed (§4.3)', () => {
  const d = parseDecisions(`# D4 decisions

<!--
- Provisional (D4.<step>): an example in a comment.
-->
- Provisional (D4.2): took cents; declined floats; overturning costs a migration.
- Provisional (D4.2): took 404; declined 410; overturning costs a client change. Ratified 2026-11-27.
- Owed (D4.1): a load test, before ship. Paid D5.1
- Owed (D4.2): a soak test. Carried 2026-11-27 to D9
- Overturned 2026-11-27, something.
`);
  assert.deepEqual(d.map((x) => [x.line, x.kind ?? 'malformed', x.open ?? null]), [
    [6, 'Provisional', true],
    [7, 'Provisional', false],
    [8, 'Owed', false],
    [9, 'Owed', false],
    [10, 'malformed', null],
  ]);
});
