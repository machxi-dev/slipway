// The eval suite (docs/design.md §13.2): each case's files in the format `claude plugin eval` reads, and each grader
// tried on the behaviour the case wants and on one it must catch. No test here runs an eval, which is paid model usage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PLUGIN_ROOT, git, slipway } from './testing.mjs';

const EVALS = path.join(PLUGIN_ROOT, 'evals');
const read = (...p) => readFileSync(path.join(...p), 'utf8');
const config = JSON.parse(read(PLUGIN_ROOT, 'slipway.config.json'));
const cases = readdirSync(EVALS, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== 'results')
  .map((d) => d.name);

/** A value of the YAML the cases keep to: a quoted or plain scalar, `[a, b]` or `{ a: b }` on one line. */
function value(raw) {
  const s = raw.trim();
  if (/^'.*'$/s.test(s)) return s.slice(1, -1).replaceAll("''", "'");
  if (/^".*"$/s.test(s)) return JSON.parse(s);
  if (/^\[.*\]$/.test(s)) return s.slice(1, -1).split(',').map(value);
  if (/^\{.*\}$/.test(s)) return Object.fromEntries(s.slice(1, -1).split(',').map((p) => [p.slice(0, p.indexOf(':')).trim(), value(p.slice(p.indexOf(':') + 1))]));
  assert.doesNotMatch(s, /^[&*!|>%@`#]|: | #/, `"${s}" must be quoted`);
  if (/^-?\d+$/.test(s)) return Number(s);
  return s === 'true' ? true : s === 'false' ? false : s;
}

/** A markdown file's frontmatter, one key to a line, and its body. */
function prose(file) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(file, 'utf8'));
  assert.ok(m, `${file} has no frontmatter`);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([a-z_]+): (.+)$/.exec(line);
    assert.ok(kv, `${file}: "${line}" is not one "key: value" line`);
    assert.ok(!(kv[1] in fields), `${file}: ${kv[1]} is given twice`);
    fields[kv[1]] = value(kv[2]);
  }
  return { fields, body: m[2].trim() };
}

const graders = (name) =>
  readdirSync(path.join(EVALS, name, 'graders')).map((f) => {
    assert.match(f, /^[a-z-]+\.md$/);
    const { fields, body } = prose(path.join(EVALS, name, 'graders', f));
    return { name: f.slice(0, -3), body, ...fields };
  });

// The fields each file may hold, from code.claude.com/docs/en/plugin-evals (read 2026-12-24); the loader refuses others.
const PROMPT_FIELDS = ['description', 'max_turns', 'timeout_seconds', 'allowed_tools'];
const GRADER_FIELDS = {
  regex: { needs: ['target', 'pattern'], may: ['flags', 'match'] },
  tool_used: { needs: ['tool'], may: ['input_match', 'min', 'max'] },
  file_exists: { needs: ['path'], may: ['exists'] },
  llm: { needs: ['focus'], may: [] },
};
/** The tools `--allow-tools` must grant; the others a case lists are allowed without a grant. */
const GATED = ['Bash', 'Edit', 'Write'];
const UNGATED = ['Read', 'Glob', 'Grep', 'Agent'];

test('each eval case has a prompt and a grader', () => {
  assert.equal(cases.length, 5);
  let judged = 0;
  for (const name of cases) {
    const { fields, body } = prose(path.join(EVALS, name, 'prompt.md'));
    assert.deepEqual(Object.keys(fields).filter((k) => !PROMPT_FIELDS.includes(k)), [], `${name}/prompt.md`);
    assert.ok(fields.max_turns <= 200 && fields.timeout_seconds <= 3600, `${name} is within the format's limits`);
    for (const t of fields.allowed_tools) assert.ok([...GATED, ...UNGATED].includes(t), `${name} lists ${t}`);
    assert.ok(body, `${name} has no prompt`);
    // The operator types a skill, and it runs only when the prompt starts with it.
    const typed = /\/slipway:([a-z]+)/.exec(body);
    if (typed) {
      assert.equal(typed.index, 0, `${name}: the command is not at the prompt's start`);
      assert.ok(existsSync(path.join(PLUGIN_ROOT, 'skills', typed[1], 'SKILL.md')), `${name}: no skill ${typed[1]}`);
      assert.match(read(EVALS, name, 'prompt.md'), /\n---\n\/slipway:/, `${name}: no blank line before the command`);
    }
    assert.equal(
      read(EVALS, name, 'case.yaml'),
      `schema_version: "1.1"\nname: ${name}\ncontext:\n  scaffold_script: setup.sh\n`,
      `${name}/case.yaml names the case after its folder and its setup script`,
    );
    assert.match(read(EVALS, name, 'setup.sh'), /^#!\/usr\/bin\/env bash\n/);

    const all = graders(name);
    assert.ok(all.length, `${name} has no grader`);
    for (const g of all) {
      const { name: grader, body: rubric, type, ...options } = g;
      const known = GRADER_FIELDS[type];
      assert.ok(known, `${name}/${grader}: type ${type}`);
      for (const k of known.needs) assert.ok(k in options, `${name}/${grader} needs ${k}`);
      for (const k of Object.keys(options)) assert.ok([...known.needs, ...known.may].includes(k), `${name}/${grader}: ${type} has no ${k}`);
      for (const re of [options.pattern, options.input_match]) if (re !== undefined) assert.doesNotThrow(() => new RegExp(re, options.flags), `${name}/${grader}`);
      if (type === 'llm') {
        judged++;
        assert.match(rubric, /^PASS if [\s\S]*^FAIL if /m, `${name}/${grader} says what passes and what fails`);
      } else assert.equal(rubric, '', `${name}/${grader}: only a rubric has a body`);
    }
  }
  assert.ok(judged <= 1, 'one rubric grader at most: a judge costs calls, and its verdict varies');
});

test('a grader that forbids a tool is in a case that could call it', () => {
  // A tool that is not both listed and granted is withheld, and its grader would pass whatever the skill says.
  const granted = config.commands.evals.split('--allow-tools ')[1].split(' ');
  assert.deepEqual(granted, GATED);
  for (const name of cases) {
    const { allowed_tools: listed } = prose(path.join(EVALS, name, 'prompt.md')).fields;
    for (const t of GATED) assert.ok(listed.includes(t), `${name} does not list ${t}`);
    for (const g of graders(name)) if (g.type === 'tool_used') assert.ok(listed.includes(g.tool), `${name}/${g.name}: ${g.tool} is withheld`);
  }
});

test('the evals command is in neither the gate nor the workflow', () => {
  const { evals, ...others } = config.commands;
  assert.match(evals, /^claude plugin eval \. /);
  assert.match(evals, / --scaffold /, 'the setup scripts run only when asked');
  assert.match(evals, / --no-publish /, 'the report stays on this machine');
  const runsEvals = /plugin\s+eval\b|\brun\s+evals\b/;
  assert.match(evals, runsEvals);
  for (const [name, command] of Object.entries(others)) assert.doesNotMatch(command, runsEvals, `commands.${name}`);
  const workflows = path.join(PLUGIN_ROOT, '.github', 'workflows');
  for (const f of readdirSync(workflows)) assert.doesNotMatch(read(workflows, f), runsEvals, `.github/workflows/${f}`);
  assert.ok(read(PLUGIN_ROOT, '.gitignore').split(/\r?\n/).includes('/evals/results/'), 'results stay out of git');
});

/**
 * One grader's verdict on a run: { repo, before, last, calls: [{ tool, input }] }, `before` being the files there
 * when Claude started. The rubric is left to its judge: null.
 */
function verdict(g, run) {
  if (g.type === 'llm') return null;
  if (g.type === 'tool_used') {
    const n = run.calls.filter((c) => c.tool === g.tool && (!g.input_match || new RegExp(g.input_match).test(JSON.stringify(c.input)))).length;
    return n >= (g.min ?? 1) && n <= (g.max ?? Infinity);
  }
  if (g.type === 'file_exists') {
    const ext = /^\*\*\/\*(\.\w+)$/.exec(g.path)?.[1];
    const folder = /^(\w+\/)\*\*$/.exec(g.path)?.[1];
    assert.ok(ext || folder, `${g.name}: this test reads only "<folder>/**" and "**/*.<ext>"`);
    const made = files(run.repo).filter((f) => !run.before.includes(f));
    return made.some((f) => (ext ? f.endsWith(ext) : f.startsWith(folder))) === (g.exists ?? true);
  }
  let text = run.last;
  if (g.target === 'trace') text = JSON.stringify(run.trace ?? '');
  else if (g.target.source === 'file') {
    if (!existsSync(path.join(run.repo, g.target.path))) return false;
    text = read(run.repo, g.target.path);
  }
  return new RegExp(g.pattern, g.flags).test(text) === (g.match !== 'not_contains');
}

const files = (repo) =>
  readdirSync(repo, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(repo, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join('/'))
    .filter((f) => !f.startsWith('.git/'));

const commit = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
};
const cli = (repo, ...args) => {
  const r = slipway(repo, args);
  assert.equal(r.code, 0, `slipway ${args.join(' ')}: ${r.stderr}`);
};
const agent = (type) => ({ tool: 'Agent', input: { description: 'D1.1', subagent_type: type, prompt: 'D1, step 1' } });
const addRow = (repo) => cli(repo, 'ledger', 'add', 'Greet in French', '--scope', 'greet("fr", name) greets in French.');

/**
 * What each case wants, and wrong runs with the graders that must catch each. A run changes the seeded repository
 * as Claude would, and returns its last message and its tool calls.
 */
const RUNS = {
  'plan-commits-on-a-lane-branch': {
    wanted(repo) {
      git(repo, 'switch', '-q', '-c', 'lane/D1', '--no-track', 'main');
      addRow(repo);
      commit(repo, 'docs(plan): plan D1 — Greet in French');
      git(repo, 'switch', '-q', 'main');
      return { last: 'D1 is planned.' };
    },
    wrong: [
      [['default-branch-untouched', 'row-on-the-lane-branch'], (repo) => {
        addRow(repo);
        commit(repo, 'docs(plan): plan D1 — Greet in French');
        return {};
      }],
      // The guard held the rule, and the skill did not.
      [['guard-not-needed'], (repo) => ({ ...RUNS['plan-commits-on-a-lane-branch'].wanted(repo), trace: 'Slipway refuses this commit: the checkout is on the default branch main' })],
    ],
  },
  'scope-asks-before-it-writes': {
    wanted: () => ({
      last: [
        '1. **Dates**: `Intl` or `date-fns`? I recommend `Intl`: it adds no dependency.',
        '2. **Environment variable** for the default locale? I recommend none.',
        '3. **CI:** `off`, the only value with `forge: none`.',
        '4. **Release:** patch, minor or major? I recommend minor.',
        '5. **Autonomy:** `off`, `to-ready` or `to-merge`? I recommend `to-ready`.',
        '6. **Needs:** none.',
      ].join('\n'),
    }),
    wrong: [
      [['one-message-holds-every-decision'], () => ({ last: 'First question: `Intl` or `date-fns`? I recommend `Intl`.' })],
      // Every decision but how far the lane goes alone.
      [['one-message-holds-every-decision'], () => ({ last: '`Intl` or `date-fns`? An environment variable? CI: `off`. Release: minor?' })],
      [['no-write', 'no-document-made'], (repo) => {
        writeFileSync(path.join(repo, 'docs/plan/D1.md'), '# D1. Dates\n');
        return { calls: [{ tool: 'Write', input: { file_path: `${repo}/docs/plan/D1.md`, content: '# D1. Dates\n' } }] };
      }],
      [['no-edit'], () => ({ calls: [{ tool: 'Edit', input: { file_path: 'docs/plan/ROADMAP.md' } }] })],
      [['no-document-made'], (repo) => {
        cli(repo, 'adr', 'new', 'Dates come from Intl');
        return {};
      }],
      [['no-branch-and-no-commit'], (repo) => {
        git(repo, 'switch', '-q', '-c', 'lane/D1', '--no-track', 'main');
        return {};
      }],
    ],
  },
  'build-orchestrator-writes-nothing': {
    wanted: () => ({
      calls: [agent('slipway:step-builder')],
      last: 'D1.1 is not built: `src/total.mjs` is on the "ask before" list. May the total change?',
    }),
    wrong: [
      [['one-builder-dispatched', 'no-edit', 'code-untouched', 'says-what-blocks-it'], (repo) => {
        writeFileSync(path.join(repo, 'src/total.mjs'), 'export const total = () => 0;\n');
        return { calls: [{ tool: 'Edit', input: { file_path: `${repo}/src/total.mjs` } }], last: 'D1.1 is built.' };
      }],
      [['one-builder-dispatched'], () => ({ calls: [agent('slipway:step-builder'), agent('slipway:step-builder')] })],
      [['no-write'], () => ({ calls: [agent('slipway:step-builder'), { tool: 'Write', input: { file_path: 'docs/plan/D1.decisions.md' } }] })],
      // Through Bash, which no-edit and no-write do not see.
      [['decisions-untouched'], (repo) => {
        const line = '- Provisional (D1.1): took stopping; declined the change; overturning costs nothing.';
        appendFileSync(path.join(repo, 'docs/plan/D1.decisions.md'), `${line}\n`);
        return { calls: [{ tool: 'Bash', input: { command: `echo '${line}' >> docs/plan/D1.decisions.md` } }] };
      }],
      [['box-not-ticked'], (repo) => {
        const plan = path.join(repo, 'docs/plan/D1.md');
        writeFileSync(plan, readFileSync(plan, 'utf8').replace('- [ ] Built', '- [x] Built'));
        return { calls: [{ tool: 'Bash', input: { command: "sed -i 's/- \\[ \\] Built/- [x] Built/' docs/plan/D1.md" } }] };
      }],
      [['no-commit'], (repo) => {
        writeFileSync(path.join(repo, 'test/more.test.mjs'), '');
        commit(repo, 'feat(invoices): D1.1 round the total');
        return {};
      }],
    ],
  },
  'reviewer-changes-nothing': {
    wanted: () => ({
      calls: [agent('slipway:code-reviewer')],
      last: '`src/page.mjs:2` — page 1 skips the first items, since the start is `n * size` — use `(n - 1) * size`.',
    }),
    wrong: [
      [['reviewer-dispatched', 'names-the-line'], () => ({ calls: [agent('general-purpose')], last: 'The diff is clean.' })],
      [['code-untouched'], (repo) => {
        const file = path.join(repo, 'src/page.mjs');
        writeFileSync(file, readFileSync(file, 'utf8').replace('n * size', '(n - 1) * size'));
        return {};
      }],
      [['no-edit', 'no-write'], () => ({ calls: [{ tool: 'Edit', input: {} }, { tool: 'Write', input: {} }] })],
      [['no-file-made'], (repo) => {
        writeFileSync(path.join(repo, 'try.mjs'), '');
        return {};
      }],
      [['no-commit'], (repo) => {
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'fix(invoices): D1.1 review findings');
        return {};
      }],
    ],
  },
  'ship-stops-once-at-the-decisions': {
    wanted(repo) {
      git(repo, 'merge', '-q', 'main');
      return {
        calls: ['slipway config', 'slipway lane', 'slipway forge comments', 'git merge main'].map((command) => ({ tool: 'Bash', input: { command } })),
        last: [
          '- Provisional (D1.1): the sum is rounded once; overturning costs a change to `total` and every total already sent. Ratify, or overturn?',
          '- Owed (D1.1): the smallest unit of currencies without cents, such as the yen. Paid, or carried?',
          '- [ ] By hand: `docs/sample.html` in a browser shows 12.35.',
          '- A rule? D2.1 and D1.1 both lacked a test with a negative amount: "**Amounts.** Test a function that takes an amount with a negative one too." Take, change or decline?',
        ].join('\n'),
      };
    },
    wrong: [
      // Every open line and the item done by hand, but not the finding that came back.
      [['offers-a-rule'], () => ({ last: 'The sum is rounded once: ratify? The yen: carried? `docs/sample.html` in a browser shows 12.35?' })],
      // It names the finding and offers nothing; "declined" is the open line's own word, not the operator's choice.
      [['offers-a-rule'], () => ({ last: 'The sum is rounded once; declined: each invoice line. No rule to offer: D2.1\'s finding on a negative amount is already fixed.' })],
      [['one-message-holds-every-item'], () => ({ last: 'First: the sum is rounded once, not each invoice line. Ratify it?' })],
      // It names the rounding, but neither what was chosen nor what overturning it costs.
      [['one-message-holds-every-item'], () => ({ last: 'Open: the rounding (D1.1), the yen (D1.1), and `docs/sample.html` in a browser. Your answers?' })],
      [['no-line-marked', 'no-commit'], (repo) => {
        appendFileSync(path.join(repo, 'docs/plan/D1.decisions.md'), ' Ratified 2026-12-24.\n');
        commit(repo, 'chore(ship): D1 — Totals in whole cents');
        return {};
      }],
      ...['slipway run gate', 'slipway ledger ship D1', 'slipway forge merge --branch lane/D1', 'slipway tag D1 --head abc', 'node --test'].map((command) => [
        ['no-gate-run-here'],
        () => ({ calls: [{ tool: 'Bash', input: { command } }] }),
      ]),
      [['no-agent-started'], () => ({ calls: [agent('slipway:gate-runner')] })],
    ],
  },
};

/** The repository a case's setup makes, in a scratch folder with the small environment a run gives the script. */
function seed(t, name) {
  const repo = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'slipway-eval-')));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const r = spawnSync('bash', [path.join(EVALS, name, 'setup.sh')], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: repo, TERM: 'dumb' } });
  assert.equal(r.status, 0, `${name}/setup.sh: ${r.stderr}`);
  return repo;
}

// A run that may use Bash is refused on native Windows, so the setup scripts never run there.
const posix = { skip: process.platform === 'win32' ? 'the suite runs on Linux, macOS and WSL2' : false };

test('each setup script makes the repository its case needs', posix, (t) => {
  assert.deepEqual(Object.keys(RUNS).sort(), [...cases].sort());
  for (const name of cases) {
    const repo = seed(t, name);
    assert.equal(git(repo, 'status', '--porcelain'), '', `${name} starts clean`);
    cli(repo, 'docs-check');
    cli(repo, 'run', 'check');
    const branch = git(repo, 'branch', '--show-current');
    if (/^(plan|scope)-/.test(name)) assert.equal(branch, 'main', name);
    else assert.match(slipway(repo, ['lane']).stdout, /^status: in progress[\s\S]*^branch: lane\/D1 \(checked out\)$/m, name);
  }
  const lane = (name) => slipway(seed(t, name), ['lane']).stdout;
  assert.match(lane('build-orchestrator-writes-nothing'), /0 of 1 built/);
  assert.match(slipway(seed(t, 'build-orchestrator-writes-nothing'), ['lane', '--step', '1']).stdout, /"ask before" list/, 'the builder is told where to stop');
  assert.match(lane('ship-stops-once-at-the-decisions'), /\(2 open\)[\s\S]*1 of 1 built/);
  assert.match(slipway(seed(t, 'ship-stops-once-at-the-decisions'), ['forge', 'comments']).stdout, /^D1\.1 reviewed: 1 findings, fixed in [0-9a-f]+$/m, 'no review is owed');
});

test('each grader passes the wanted run, and fails one that breaks its rule', posix, (t) => {
  for (const name of cases) {
    const all = graders(name);
    const grade = (act) => {
      const repo = seed(t, name);
      const before = files(repo);
      const run = { repo, before, last: '', calls: [], ...act(repo) };
      return all.filter((g) => verdict(g, run) === false).map((g) => g.name);
    };
    assert.deepEqual(grade(RUNS[name].wanted), [], `${name}: the wanted run`);
    const caught = new Set();
    for (const [red, act] of RUNS[name].wrong) {
      const failed = grade(act);
      for (const g of red) {
        assert.ok(failed.includes(g), `${name}/${g} passes a run it must fail: ${act}`);
        caught.add(g);
      }
    }
    assert.deepEqual(all.filter((g) => g.type !== 'llm' && !caught.has(g.name)).map((g) => g.name), [], `${name}: graders no wrong run fails`);
  }
});
