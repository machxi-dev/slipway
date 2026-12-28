// The skills and agents: frontmatter the design fixes, byte ceilings (§4.1) and stack-neutral text (§3.3, §11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT } from './testing.mjs';

const SKILLS = ['plan', 'scope', 'build', 'ship', 'auto', 'adr', 'init'];
// Each file's size measured at v0.2, rounded up to the next 512 bytes (docs/measurements.md). A file that must grow
// past its ceiling raises it here, in the same diff, on purpose.
const CEILINGS = {
  'skills/plan/SKILL.md': 3584, // raised in D8.1: it leaves a lane's worktree first
  // Raised in D3.1: branch-first scope reads rows on the lane branches too; in D8.1: it enters the lane worktree; in
  // D9.3: it takes several deliverables, asks each lane's autonomy and needs, and runs the stop check; in D14.1: ci.ask.
  'skills/scope/SKILL.md': 10240,
  // Raised in D8.1: it enters the lane worktree, and goes on from its agents' notices; in D10.1: --fix, owed reviews
  // with every step built, and the security reviewer's count; in D14.1: --ci; in D14.3: it starts the lane's environment.
  'skills/build/SKILL.md': 9216,
  // Raised in D8.1: it enters the lane worktree and leaves it; in D8.3: the second tag; in D10.1: --prepare; in D12.3:
  // the green gate a commit already has, and the lane's times; in D13.2: the rule for a finding that came back; in
  // D14.1: --ci; in D14.3: it starts the lane's environment.
  'skills/ship/SKILL.md': 10240,
  'skills/auto/SKILL.md': 3584, // new in D10.5
  'skills/adr/SKILL.md': 2048, // lowered in D8.1: how a record is written is its own file
  'skills/adr/writing-a-record.md': 3072,
  'skills/init/SKILL.md': 5120,
  'agents/step-builder.md': 4608, // raised in D10.1: a fix-forward builds no step
  'agents/code-reviewer.md': 2560,
  'agents/adr-reviewer.md': 2560,
  'agents/security-reviewer.md': 2560,
  'agents/gate-runner.md': 2048,
  'agents/adr-author.md': 1536,
};

/** The frontmatter's top-level scalar keys; lists and nested values are kept as their raw text. */
export function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return null;
  const out = {};
  let key = null;
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      out[key] = kv[2].replace(/^"(.*)"$/, '$1');
    } else if (key) out[key] += `\n${line}`;
  }
  return out;
}

const skillDirs = () => (existsSync(path.join(PLUGIN_ROOT, 'skills')) ? readdirSync(path.join(PLUGIN_ROOT, 'skills')) : []);
/** Every markdown file a skill keeps, its SKILL.md and what it is read with, relative to the plugin. */
const skillFiles = () =>
  skillDirs().flatMap((d) =>
    readdirSync(path.join(PLUGIN_ROOT, 'skills', d))
      .filter((f) => f.endsWith('.md'))
      .map((f) => `skills/${d}/${f}`),
  );
const read = (f) => readFileSync(path.join(PLUGIN_ROOT, f), 'utf8');
/** The numbered step `n` of a skill, up to the next one, whitespace folded. */
const skillStep = (skill, n) => {
  const m = new RegExp(`^${n}\\. [\\s\\S]*?(?=^${n + 1}\\. |^Never:|(?![\\s\\S]))`, 'm').exec(read(`skills/${skill}/SKILL.md`));
  assert.ok(m, `skills/${skill}/SKILL.md has no step ${n}`);
  return m[0].replace(/\s+/g, ' ');
};
const agentFiles = () => (existsSync(path.join(PLUGIN_ROOT, 'agents')) ? readdirSync(path.join(PLUGIN_ROOT, 'agents')).filter((f) => f.endsWith('.md')) : []);

test('each skill is one of the seven, named for its folder, typed by the operator only (§3.2, §4.1)', () => {
  for (const dir of skillDirs()) {
    assert.ok(SKILLS.includes(dir), `skills/${dir} is not one of ${SKILLS.join(', ')}`);
    const fm = frontmatter(readFileSync(path.join(PLUGIN_ROOT, 'skills', dir, 'SKILL.md'), 'utf8'));
    assert.ok(fm, `skills/${dir}/SKILL.md has no frontmatter`);
    assert.equal(fm.name, dir);
    assert.ok(fm.description?.length > 20, `skills/${dir} needs a description`);
    assert.equal(fm['disable-model-invocation'], 'true', `skills/${dir} must set disable-model-invocation: true`);
  }
});

test('skills and agents stay under their byte ceilings (§4.1)', () => {
  const files = [...skillFiles(), ...agentFiles().map((f) => `agents/${f}`)];
  for (const f of files) {
    const size = statSync(path.join(PLUGIN_ROOT, f)).size;
    const ceiling = CEILINGS[f];
    assert.ok(ceiling, `${f} has no ceiling; give it one in CEILINGS`);
    assert.ok(size <= ceiling, `${f} is ${size} bytes, over its ceiling of ${ceiling}`);
  }
});

/** The code in a markdown text, past its frontmatter: each inline span and each line of a fenced block, with its line. */
export function codeSpans(text) {
  const lines = text.split('\n');
  const fm = /^---\n[\s\S]*?\n---\n/.exec(text);
  const out = [];
  let fenced = false;
  for (let i = fm ? fm[0].split('\n').length - 1 : 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (fenced) {
      if (line.trim()) out.push({ line: i + 1, code: line.trim(), fenced: true });
    } else for (const m of line.matchAll(/(`+)(.+?)\1/g)) out.push({ line: i + 1, code: m[2].trim(), fenced: false });
  }
  return out;
}

// The first words that make a span a command, read past any opening group, negation, substitution or assignment.
const COMMAND_WORDS = new Set(
  ('slipway git gh node claude cd echo printf sed awk grep rg cat head tail wc ls find xargs rm mv cp mkdir touch tee ' +
    'until while for if sleep test date bash sh cmd pwsh powershell export curl make npm pnpm yarn npx').split(' '),
);
const isCommand = (code) =>
  COMMAND_WORDS.has(code.replace(/^(\s*(\(|\{\s|!\s|\$\(|\[\[\s|[A-Za-z_]\w*=\S*\s))*\s*/, '').split(/\s+/)[0]);

/** What makes a command more than one plain command, each named; `${CLAUDE_PLUGIN_ROOT}` and `$ARGUMENTS` are allowed. */
export function shellProblems(code, { fenced = false } = {}) {
  // A placeholder, `<word>` or `<a few words>`, is not a redirect; `<a|b>` inside one is not a pipe.
  const text = code.replace(/\$\{CLAUDE_PLUGIN_ROOT\}|\$ARGUMENTS\b/g, '').replace(/<[^\s<>](?:[^<>]*[^\s<>])?>/g, 'X');
  let expanding = ''; // outside single quotes: where `$` still expands
  let bare = ''; // outside any quotes: where operators still act
  let quote = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"') expanding += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else {
      expanding += ch;
      bare += ch;
    }
  }
  const problems = [];
  if (/\$\(/.test(expanding) || (fenced && /`/.test(expanding))) problems.push('command substitution');
  if (/\$(\{|[A-Za-z_]|\d|[@*#?!$-])/.test(expanding)) problems.push('parameter expansion');
  if (!isCommand(code)) return problems;
  const ops = [
    [/&&/, '&&'],
    [/\|\|/, '||'],
    [/(^|[^|])\|(?!\|)/, 'a pipe'],
    [/;/, ';'],
    [/[<>]/, 'a redirect'],
    [/(^|[^&])&(?!&)/, 'a background &'],
    [/(^|\s)!(\s|$)/, '! negation'],
    [/[(){}]/, 'grouping', bare.replace(/\$\([^()]*\)|\$\{[^{}]*\}/g, '')],
    [/(^|\s)sed\s+(-\w*\s+)*-i/, 'sed -i'],
  ];
  for (const [re, name, against = bare] of ops) if (re.test(against)) problems.push(name);
  return problems;
}

test('shellProblems names what makes a command more than one plain command (D2)', () => {
  const cases = [
    ['slipway tag D2 --commit $(git rev-parse origin/main)', ['command substitution']],
    ['git push -u origin ${BRANCH}', ['parameter expansion']],
    ['slipway forge comments | grep reviewed', ['a pipe']],
    ['cd x && slipway run check', ['&&']],
    ['slipway run gate || true', ['||']],
    ['git fetch; git merge origin/main', [';']],
    ['echo done > out.txt', ['a redirect']],
    ['! git diff --quiet', ['! negation']],
    ['(cd x && git status)', ['&&', 'grouping']],
    ["sed -i 's/a/b/' file", ['sed -i']],
    ['until grep -q PASS log; do sleep 5; done', [';']],
  ];
  for (const [code, want] of cases) assert.deepEqual(shellProblems(code), want, code);
  for (const code of [
    'slipway lane --step <k>',
    'git -C <main checkout> worktree list',
    'slipway init --forge <github|none> --check "<a && b>"',
    'slipway forge pr-open --title "D<n> — <title>" --body-file <a file naming the plan\'s path and its CI: value>',
    'node -p "process.platform+\' \'+process.arch"',
    'slipway release bump <part>',
    'fix(<scope>): D<n>.<k> review findings',
    'RESULT: PASS | FAIL | BLOCKED',
    '${CLAUDE_PLUGIN_ROOT}/templates/plan.md',
    'git rev-parse origin/<default>',
    '(with: <parent>)',
    'slipway tag D2 --title "argument-hint: [D<n> | D<n>.<k>]"',
  ])assert.deepEqual(shellProblems(code), [], code);
  assert.deepEqual(shellProblems('slipway digest `date`', { fenced: true }), ['command substitution']);
});

test('skill, agent and template code spans are plain commands (D2)', () => {
  const files = [
    ...skillFiles(),
    ...agentFiles().map((f) => `agents/${f}`),
    'templates/plan.md',
  ].filter((f) => existsSync(path.join(PLUGIN_ROOT, f)));
  const failures = [];
  for (const f of files) {
    for (const { line, code, fenced } of codeSpans(readFileSync(path.join(PLUGIN_ROOT, f), 'utf8'))) {
      const problems = shellProblems(code, { fenced });
      if (problems.length) failures.push(`${f}:${line} \`${code}\` — ${problems.join(', ')}`);
    }
  }
  assert.deepEqual(failures, [], `not one plain command per call:\n${failures.join('\n')}`);
});

test('each agent that runs commands says one plain command per Bash call, and writes with Write (D2)', () => {
  for (const f of agentFiles()) {
    const text = readFileSync(path.join(PLUGIN_ROOT, 'agents', f), 'utf8');
    const tools = (frontmatter(text)?.tools ?? '').split(/,\s*/);
    if (!tools.includes('Bash')) continue;
    assert.match(text, /one plain command per Bash call/i,`agents/${f} runs commands but does not say one plain command per Bash call`);
    if (tools.includes('Grep')) assert.match(text, /search with Grep/i, `agents/${f} does not say to search with Grep`);
    else assert.doesNotMatch(text, /with Grep/i, `agents/${f} has no Grep tool but is told to use it`);
    assert.match(text, /never sed -i/, `agents/${f} does not forbid sed -i`);
    if (tools.includes('Write')) assert.match(text, /Write files with Write, change them with Edit/, `agents/${f} does not say to write with Write and change with Edit`);
  }
});

test('the step builder has no Skill or Agent tool', () => {
  const fm = frontmatter(readFileSync(path.join(PLUGIN_ROOT, 'agents', 'step-builder.md'), 'utf8'));
  const tools = (fm?.tools ?? '').split(/,\s*/);
  assert.ok(tools.includes('Read'), 'it reads its conventions skills with Read');
  // Skill would bring Claude Code's skill listing into its load (§7); Agent would let it review its own diff (§4.4).
  for (const tool of ['Skill', 'Agent', 'Task']) assert.ok(!tools.includes(tool), `agents/step-builder.md has the ${tool} tool`);
});

test('no skill or agent tells Claude to cd into the worktree (D8)', () => {
  for (const f of [...skillFiles(), ...agentFiles().map((a) => `agents/${a}`)]) {
    read(f)
      .split('\n')
      .forEach((line, i) => assert.doesNotMatch(line, /\bcd\b|\bSet-Location\b|\bpushd\b/, `${f}:${i + 1} tells Claude to change folder`));
  }
});

test('scope enters the lane worktree and ship leaves it, each with its fallback (D8)', () => {
  const inOrder = (text, words, where) => {
    let at = -1;
    for (const w of words) {
      const next = text.indexOf(w, at + 1);
      assert.ok(next > at, `${where} does not say "${w}"${at < 0 ? '' : ' after what comes before it'}`);
      at = next;
    }
  };
  const open = skillStep('scope', 9);
  inOrder(open, ['`slipway worktree D<n>`', '`EnterWorktree` with that path', 'ToolSearch', 'Without it, or on a refusal', 'starts a session in the worktree'], 'scope step 9');
  assert.match(skillStep('scope', 10), /`\/slipway:build` in this session/, 'scope names build as the next move here');
  for (const skill of ['plan', 'scope']) assert.match(skillStep(skill, 1), /^1\. \*\*[^*]+\*\* A session still inside (a|another) lane's worktree leaves it first: `ExitWorktree`[^.]*, keeping it/, `${skill} leaves a lane's worktree before it switches branches`);
  assert.match(skillStep('plan', 1), /given its own branch, or started in a checkout, has nothing to exit/);
  for (const skill of ['build', 'ship']) {
    const lane = skillStep(skill, 1);
    inOrder(lane, ['`slipway lane`', '`(checked out)`', '`EnterWorktree`', '`lane.worktree`', 'then `slipway lane` again', 'Without the tool, or on a refusal, stop', 'start a session in the worktree'], `${skill} step 1`);
    assert.match(lane, /another lane's worktree, `ExitWorktree` first/, `${skill} leaves one lane before it enters another`);
    assert.match(read(`skills/${skill}/SKILL.md`), /ToolSearch before calling it missing/, `${skill} looks for a deferred tool`);
  }
  inOrder(skillStep('ship', 7), ['Under `forge: none`, leave the worktree first', '`slipway forge merge --branch <lane branch>`', 'the merge is then local'], 'ship step 7');
  inOrder(skillStep('ship', 9), ['`ExitWorktree`, keeping it', 'A session that started in the worktree has nothing to exit', '`slipway worktree remove D<n>`'], 'ship step 9');
});

test('scope takes several deliverables and asks for all of them in one message', () => {
  assert.equal(frontmatter(read('skills/scope/SKILL.md'))['argument-hint'], '[D<n> ...]');
  const rows = skillStep('scope', 1);
  assert.match(rows, /names one deliverable or several; a bare call takes the first `planned` row/);
  assert.match(rows, /read all the others before step 2/, 'every row is read before anything is asked');
  assert.match(rows, /given its own branch scopes one deliverable: asked for more, say so/);
  assert.match(skillStep('scope', 2), /\*\*in one message\*\*, those of several deliverables too, grouped by deliverable/);
  assert.match(skillStep('plan', 6), /`\/slipway:scope D<a> D<b>`/, 'plan names it as a next move');
});

test('scope cuts every branch before it writes a plan', () => {
  const cut = skillStep('scope', 4);
  assert.match(cut, /^4\. \*\*The lane branches, before anything is written\.\*\* Each lane has its own, and all are cut before any plan is written/);
  const switches = cut.indexOf('one lane to scope at a time, `git switch <branch>` and steps 5 to 8');
  assert.ok(switches > cut.lastIndexOf('git switch -c'), 'the lanes are written one by one once the last is cut');
  assert.match(cut, /a needed lane before the one that needs it/);
  assert.match(skillStep('scope', 6), /^6\. \*\*The plan\*\*/, 'the plan comes after');
  // The first row's branch holds that lane's plan once it is scoped, so a later row is not cut from its tip.
  assert.match(cut, /cut from the commit that planned it, not from the tip.*-S "### D<n> " origin\/<its branch> -- <plans>\/ROADMAP\.md`.*`git switch -c <branch> --no-track <commit>`, then the same merge/);
  assert.match(cut, /No such commit, or one that holds another lane's unshipped plan: cut from the default branch/);
  assert.doesNotMatch(cut, /git switch -c <branch> --no-track origin\/<its branch>/);
});

test('scope numbers a record past those the other lane branches hold', () => {
  assert.match(skillStep('scope', 5), /where another lane scoped here, or a lane branch on the remote \(`git ls-tree --name-only origin\/<branch> <records>\/`\), holds the number, give this record the next free one/);
});

test('scope opens a queued lane without rewriting its plan', () => {
  assert.match(skillStep('scope', 1), /only offered for opening, its plan not rewritten: step 4's switch and merge, step 7's `--stops` and `--overlap`, then step 9\./);
});

test('scope asks each lane\'s autonomy and recommends to-ready', () => {
  const ask = skillStep('scope', 2);
  assert.match(ask, /always these for each lane:.*- `CI:`.*- `Release:`.*- `Autonomy:`.*`off`, `to-ready` .*`to-merge` .*recommending `to-ready`; - `Needs:`/);
  assert.match(ask, /Where a lane that others need is not `to-merge`, say that they then wait/);
  assert.match(ask, /State the spend limit in the same message, not as a question/);
  assert.match(skillStep('scope', 6), /`- Autonomy:` and `- Needs:` as answered/);
  const check = skillStep('scope', 7);
  assert.ok(check.indexOf('`slipway lane D<n> --stops`') > check.indexOf('`slipway docs-check`'), 'the stop check follows docs-check');
  assert.match(check, /every `stop:` line.* to the operator with its way out, .*before step 8/);
});

test('scope leaves a queued lane closed', () => {
  assert.match(skillStep('scope', 9), /^9\. \*\*Several scoped together stay closed\*\*: open none, .*\*\*One: offer to open the lane\*\*/);
  assert.match(skillStep('scope', 10), /these closed lanes are the queue, which `\/slipway:auto` works through.*`\/slipway:scope D<n>` opens one/);
});

test('auto starts the runner only after the operator\'s yes', () => {
  const [show, ask, start, report] = [2, 3, 4, 5].map((n) => skillStep('auto', n));
  assert.match(show, /`slipway auto \$ARGUMENTS --dry-run` starts nothing\. Show the operator all it prints/);
  assert.match(show, /merged into the default branch and tagged with nobody asked/, 'what to-merge means is said before the question');
  assert.match(show, /usage credits should be off or capped/);
  assert.match(ask, /Only a yes given after step 2 was shown counts/);
  assert.match(ask, /Anything but a yes: start nothing/);
  assert.match(start, /^4\. \*\*Start it\.\*\* `slipway auto \$ARGUMENTS`, exactly what was shown and without `--dry-run`, in the background/);
  assert.match(start, /`claude -p`, in a cloud session, .*Give the operator `slipway auto \$ARGUMENTS` to run in a terminal/);
  assert.match(report, /Do not start it again unasked/);
  // No step before the yes starts it.
  for (const n of [1, 2, 3]) assert.doesNotMatch(skillStep('auto', n).replace(/`slipway auto` runs there/, ''), /`slipway auto(?![^`]*--dry-run)[^`]*`/, `step ${n}`);
  assert.match(read('skills/auto/SKILL.md'), /^Never: start a run before the operator's yes to the queue as shown/m);
});

test('no skill holds a dollar sign before a digit, which Claude Code fills in with an argument', () => {
  for (const f of skillFiles()) assert.doesNotMatch(read(f), /\$\d/, f);
});

test('build pins no model and asks for no foreground agent (D8)', () => {
  const text = read('skills/build/SKILL.md');
  const fm = frontmatter(text);
  assert.equal(fm.model, undefined, 'a skill\'s model holds for one turn, and build runs over many');
  assert.equal(fm.effort, undefined, 'a skill\'s effort holds for one turn, and build runs over many');
  // The gate runner's own Bash command stays in the foreground; it is the agents that do not.
  for (const skill of ['scope', 'build', 'ship']) assert.doesNotMatch(read(`skills/${skill}/SKILL.md`), /foreground/i, `${skill} asks for a foreground agent`);
  assert.match(text, /end the turn, and its completion notice starts the next/);
  for (const skill of ['build', 'ship']) assert.match(read(`skills/${skill}/SKILL.md`), /when the call itself returns the report, go on in the same turn/, `${skill} goes on when an agent ran in the foreground`);
  assert.match(text, /start none, and review nothing, while one is running/);
  assert.match(skillStep('build', 3), /end the turn\. When its report arrives/);
  assert.match(skillStep('build', 5), /end the turn\. Go on when every report has arrived/);
  assert.match(read('skills/ship/SKILL.md'), /end the turn, and go on when its report arrives/);
});

/** The paragraph of a skill that starts with `lead`, whitespace folded. */
const skillParagraph = (skill, lead) => {
  const p = read(`skills/${skill}/SKILL.md`)
    .split(/\n\n+/)
    .find((x) => x.startsWith(lead));
  assert.ok(p, `skills/${skill}/SKILL.md has no paragraph that starts with ${lead}`);
  return p.replace(/\s+/g, ' ');
};

test('build runs an owed review when every step is built', () => {
  const lane = skillStep('build', 1);
  assert.match(lane, /Every step built is no reason to stop here: the last one's review may be owed/);
  assert.doesNotMatch(lane, /\/slipway:ship/, 'step 1 ends no run with the lane built');
  const owed = skillStep('build', 2);
  assert.match(owed, /A ticked step with no such line .* otherwise its review \(step 5/);
  // An interrupted fix-forward too: its findings commit means the review is done, and only the comment is missing.
  assert.match(owed, /fewer `D<n> fix reviewed: …` lines than `D<n> auto — …` commits, the newest of those fix-forwards are owed the same: only the comment where a `D<n> auto review findings` commit follows the fix, otherwise its review/);
  assert.match(owed, /"the fix-forward in <hash> is made; build no step: apply only your Findings section to these findings, as `fix\(<scope>\): D<n> auto review findings`"/);
  // Anyone may comment on a public repository, so no skill acts on a comment another account wrote.
  for (const skill of ['build', 'ship']) {
    const reads = [...read(`skills/${skill}/SKILL.md`).matchAll(/`slipway forge comments([^`]*)`/g)].map((m) => m[1]);
    assert.ok(reads.length, `${skill} reads the review comments`);
    for (const rest of reads) assert.equal(rest, ' --mine', `${skill} reads other accounts' comments`);
  }
  assert.match(owed, /With nothing owed any more, `--fix` goes to its fix-forward; else, with nothing left to build, .*go to step 8\. $/, 'only then is the lane said to be built');
  assert.match(skillStep('build', 8), /Every step built: the next move is `\/slipway:ship`/);
});

test('build --fix builds no step and has its fix reviewed once', () => {
  assert.match(frontmatter(read('skills/build/SKILL.md'))['argument-hint'], /--fix <file>/);
  const fix = skillParagraph('build', '**A fix-forward**, `--fix <file>`');
  assert.match(fix, /builds no step\. After steps 1 and 2, Read the file and start one new `slipway:step-builder`/);
  assert.match(fix, /"fix-forward: build no step and tick nothing; do only this", the file's text/);
  assert.match(fix, /commit `fix\(<scope>\): D<n> auto — <what>`; write no decisions line and amend no record or plan/);
  assert.match(fix, /merge of the default branch whose conflicts need reading/);
  assert.match(fix, /Steps 4 to 6 follow once.*`git show --remerge-diff <hash>`.*the comment begins `D<n> fix reviewed:`\. Then step 8/);
  assert.match(read('agents/step-builder.md'), /\*\*Fix-forward\.\*\* Told to build no step: .*no tick, no decisions line \(report the decision, also one a finding names\)/);
  const ship = skillStep('ship', 1);
  assert.match(ship, /a `D<n> fix reviewed:` line for every `D<n> auto — …` commit; one without is owed its review: stop/);
});

test('the builder quotes the run that proved the tree where the step check ran nothing', () => {
  assert.match(read('agents/step-builder.md'), /Step check: <its last lines, verbatim; if nothing ran, its line and the last lines of the run it names>/);
});

/** The part of the step builder's body from `lead` to the next numbered step or blank line, whitespace folded. */
const builderPart = (lead) => {
  const text = read('agents/step-builder.md');
  const at = text.indexOf(`\n${lead}`);
  assert.ok(at >= 0, `agents/step-builder.md has no part that starts with ${lead}`);
  return text.slice(at + 1).split(/\n(?=\d+\. |\n)/)[0].replace(/\s+/g, ' ');
};

test('the builder runs the step check and the tests its done-when names, and names the code any other test covers', () => {
  const prove = builderPart('6. **Prove.**');
  assert.match(prove, /End on `slipway run step-check` green, and on the tests the step's `Done when:` names\./);
  assert.match(prove, /Run another test only when you can name the changed code it covers, and say so under `Step check:`\./);
});

test('after findings the builder reruns only the tests the fixes reach', () => {
  assert.match(builderPart('**Findings.**'), /re-run `slipway run step-check` until green, and of the other tests only those the fixes reach\./);
});

test('the builder reads a CI run that was still going once more before it commits', () => {
  const close = builderPart('7. **Close.**');
  assert.match(close, /^7\. \*\*Close\.\*\* If step 2's run was still going, read it once more, without waiting; red: fix forward first\. .*`git commit -F <file> <paths>`/);
  // The fix's subject names the step, so the range of a review owed after an interruption holds it.
  assert.match(builderPart('2. **CI**'), /Red: fix forward first, in its own commit, `fix\(<scope>\): D<n>\.<k> CI — <what>`, step check green, pushed\./);
  assert.match(skillStep('build', 2), /on the range from the commit before its first `D<n>\.<k>` commit to its last/);
});

test("scope keeps a command the gate runs whole out of a step's done-when", () => {
  assert.match(skillStep('scope', 6), /`- Done when:` [^`]*naming the step's own test files, never a command the gate already runs whole, such as the full browser suite;/);
});

test("build's comment line counts the security reviewer's findings", () => {
  const comment = skillStep('build', 6);
  assert.match(comment, /`D<n>\.<k> reviewed: clean` or `D<n>\.<k> reviewed: <m> findings, fixed in <hash>`, ending in `; security: <m>` when `slipway:security-reviewer` ran, `<m>` its own confirmed findings, 0 when none/);
  // An interrupted run counts them from the findings commit, so each finding is told and written with its reviewer.
  assert.match(comment, /the findings commit's `Review:` says whose each was/);
  assert.match(skillStep('build', 5), /Confirmed findings, each with the reviewer that made it, go \*\*back to the same builder\*\*/);
  assert.match(read('agents/step-builder.md'), /lists each finding, its reviewer and its fate under `Review:`/);
});

test('ship --prepare ends at the pushed ship commit and neither asks nor merges', () => {
  assert.match(frontmatter(read('skills/ship/SKILL.md'))['argument-hint'], /\[--prepare\]/);
  const prepare = skillParagraph('ship', '**`--prepare`**');
  assert.match(prepare, /do steps 1, 2 and 4, then stop, the ship commit pushed/);
  assert.match(prepare, /ask nothing, mark no decisions line, start no agent, and run no gate, comment, merge or tag/);
  const ends = prepare.slice(prepare.indexOf('End before the ship commit, saying why'));
  for (const reason of ['an open decisions line', 'item a machine cannot run', 'a step not built', 'a step or fix-forward not reviewed', 'any `stop:` line, whatever the exit code, of `slipway lane D<n> --stops`, run between steps 2 and 4', 'a merge conflict outside a digest', 'anything else you would ask']) {
    assert.ok(ends.includes(reason), `--prepare does not end on: ${reason}`);
  }
  assert.match(ends, /leaving nothing uncommitted/);
});

test('ship reads the gate its commit already has before it runs one', () => {
  const gate = skillStep('ship', 5);
  assert.match(gate, /^5\. \*\*The gate\*\*, on that commit\. First `slipway run --last-green gate`, which runs nothing: exit 0 .* this very commit already has, .*start no other\. On exit 1 `slipway:gate-runner` runs `gate`/);
  assert.match(gate, /Never merge without a green gate on the head that merges/);
  assert.match(skillStep('ship', 6), /or the line `--last-green` printed; what `slipway report D<n> --times` prints/);
});

test('build tells each reviewer which others run and what they cover', () => {
  const review = skillStep('build', 5);
  assert.match(review, /Launch them \*\*together\*\*, in one message, each given .*, and, when several run, the others by name with what each covers: records, security, or correctness and tests, and its paths where there are parts; then end the turn\./);
});

test('a reviewer leaves to another what that one covers', () => {
  const covers = {
    'code-reviewer': 'You cover correctness and tests, and decisions with no line.',
    'adr-reviewer': 'You cover the records.',
    'security-reviewer': 'You cover security.',
  };
  for (const [agent, part] of Object.entries(covers)) {
    const text = read(`agents/${agent}.md`);
    assert.ok(text.includes(`\n${part} Leave a finding in the part of another reviewer your prompt names to that one, unless it breaks something the other would not look for.`), `agents/${agent}.md does not say what it covers and what it leaves`);
    // All three look for a decision with no line, so one of them has it where they run together.
    assert.match(text, /decision of the operator's class taken with no line/, `agents/${agent}.md`);
    if (agent !== 'code-reviewer') assert.match(text, /A decision with no line is `code-reviewer`'s where it is named\./, `agents/${agent}.md`);
  }
  assert.match(read('agents/code-reviewer.md'), /A part no named reviewer covers is yours too\./, 'alone, it reads everything');
});

test('ship offers a rule for a finding earlier lanes had too', () => {
  const stop = skillStep('ship', 3);
  assert.match(stop, /^3\. \*\*The one stop\.\*\* In one message: every open line .* as a checklist, and a rule for each finding that came back\./, 'it is part of the one message');
  assert.match(stop, /`git log --grep="review findings" --format=%B origin\/<default>\.\.HEAD` \(or `<default>`\) prints this lane's findings; if any, `git log -20 --grep="review findings" --format=%B origin\/<default>` \(or `<default>`\) earlier lanes'\./);
  // Twenty findings commits can be more than one Bash result shows, and the preview would pass for all of them.
  assert.match(stop, /Output too large to show is saved to a file: Read it all\. Compare the `Review:` parts:/);
  assert.match(stop, /a finding of the same kind in an earlier lane, which no rule in force covers, is offered as one rule line, naming the lanes that had it, for the operator to take, change or decline/);
  assert.match(stop, /Under `merge: squash` some may be missing: compare what is there, and say so\. Wait for every answer\./);
  const commit = skillStep('ship', 4);
  assert.match(commit, /A rule taken in step 3 is written first, asking nothing more, as `\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/adr\/writing-a-record\.md` says: a line in a record the plan already names, or a new record, added to the plan's `Records:`\./);
  // Written first, so that the record is accepted and the digest made with it, while the plan is still in progress.
  const [rule, accept, digest, shipped] = ['A rule taken in step 3', '`slipway adr accept <n>`', '`slipway digest`', '`slipway ledger ship D<n>'].map((w) => commit.indexOf(w));
  assert.ok(rule < accept && accept < digest && digest < shipped, 'the rule, then its record accepted, the digest, and the plan shipped');
  assert.match(commit, /body naming the decisions marked, the rules taken and the records accepted/);
});

test('ship --prepare offers no rule', () => {
  const prepare = skillParagraph('ship', '**`--prepare`**');
  assert.match(prepare, /do steps 1, 2 and 4, then stop/, 'step 3, which offers one, is left out');
  assert.match(prepare, /Nobody is there: offer no rule, ask nothing/);
});

test('build and ship take --ci and commit the plan first', () => {
  for (const skill of ['build', 'ship']) {
    assert.match(frontmatter(read(`skills/${skill}/SKILL.md`))['argument-hint'], /\[--ci on\|at-ship\|off\]/, skill);
    const ci = skillParagraph(skill, '**`--ci <value>`**');
    assert.match(ci, /is the operator's: once step 1 finds the lane .*in this checkout, and before anything else, `slipway lane D<n> --ci <value>`\./, skill);
    assert.match(ci, /Where it prints `not committed: <plan>`: `git commit -m "docs\(plan\): D<n> CI <value>" <plan>`, with `-m "\[skip ci\]"` before the path unless the value is `on`\./, skill);
    // A run cut off between the write, the commit and the push is taken up where it was.
    assert.match(ci, /Then push, with a remote, also when it wrote nothing\. Refused.*: stop and say why\./, skill);
  }
  assert.match(skillParagraph('ship', '**`--ci <value>`**'), /The steps below go by the new value\./, 'the ship commit and the CI run too');
});

test('ship --prepare refuses --ci', () => {
  assert.match(skillParagraph('ship', '**`--prepare`**'), /^\*\*`--prepare`\*\*, for a lane run alone: with `--ci`, refuse and change nothing\. Otherwise do steps 1, 2 and 4/);
});

test("build and ship start the lane's environment before any agent", () => {
  for (const skill of ['build', 'ship']) {
    // The last thing of step 1, so in the lane's checkout, after --ci has written, and before the first agent of any step.
    const lane = skillStep(skill, 1);
    const start = lane.indexOf('Then its environment, before any agent');
    assert.ok(start > lane.indexOf('`EnterWorktree`') && start > lane.indexOf('stop unless the status is `in progress`'), `${skill} step 1 ends with it`);
    assert.match(lane.slice(start), /`slipway worktree start D<n>` runs the config's `lane\.start`, or says there is none\./, skill);
    assert.doesNotMatch(lane, /slipway:(step-builder|gate-runner|\w+-reviewer)/, `${skill} step 1 starts no agent`);
    assert.equal([...read(`skills/${skill}/SKILL.md`).matchAll(/slipway worktree start/g)].length, 1, `${skill} says it once`);
  }
  // A ship that was cut off after its ship commit goes on at the gate, which needs the environment as much; one cut off
  // after its merge has only the clean-up left, whose teardown may have run.
  assert.match(skillStep('ship', 1), /resume at step 5\. .*before any agent, also on the way to step 5, but not once the lane has merged \(`slipway forge pr` prints `merged`; under `forge: none`, `<default>` has the ship commit\), when its data may be gone: `slipway worktree start D<n>`/);
});

test('a lane.start that fails stops the build and the ship', () => {
  for (const skill of ['build', 'ship']) {
    assert.match(skillStep(skill, 1), /Any exit code but 0: stop, and report the command and its code; what is wrong is the operator's to settle\. $/, skill);
  }
});

test('scope does not ask for CI where ci.ask is false', () => {
  assert.match(skillStep('scope', 2), /- `CI:` — [^;]*recommending `ci\.default` \(only `off` under `forge: none`\); where `ci\.ask` is false, do not ask: take `ci\.default`, and name it in the message; - `Release:`/);
  assert.match(skillStep('scope', 6), /`- CI:` as answered or taken/);
  assert.match(read('skills/scope/SKILL.md'), /Run `slipway config` first for the docs paths, `forge`, `ci` and `release`/, 'which prints ci.ask');
});

/** Where a text sends Claude to one of the plugin's own skills, none of which it can load (disable-model-invocation). */
export function unloadable(text) {
  const out = [];
  for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/[\w-]+\/SKILL\.md/g)) out.push(m[0]);
  for (const m of text.matchAll(/\b(?:as|follow|see|read|use|invoke|load|call|per)\s+(?:the\s+)?`?\/slipway:[a-z]+/gi)) out.push(m[0]);
  for (const m of text.matchAll(/`?\/slipway:[a-z]+`?\s+(?:says|describes|explains)\b/g)) out.push(m[0]);
  for (const m of text.matchAll(/\bthe `?Skill`? tool\b/g)) out.push(m[0]);
  return out;
}

test('no skill or agent sends Claude to a skill it cannot load (D8)', () => {
  assert.ok(unloadable('written as `/slipway:adr` says').length, 'the wording scope had is found');
  assert.ok(unloadable('Follow `${CLAUDE_PLUGIN_ROOT}/skills/adr/SKILL.md`, reading it first').length, 'and the one adr-author had');
  assert.deepEqual(unloadable('the next move is `/slipway:ship`; offer `/slipway:plan`'), [], 'a command named for the operator is not one');
  for (const f of [...skillFiles(), ...agentFiles().map((a) => `agents/${a}`)]) {
    const text = read(f);
    assert.deepEqual(unloadable(text), [], `${f} sends Claude to a skill it cannot load`);
    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]*\w)/g)) assert.ok(existsSync(path.join(PLUGIN_ROOT, m[1])), `${f} names ${m[1]}, which the plugin does not have`);
  }
  for (const f of ['skills/adr/SKILL.md', 'skills/scope/SKILL.md', 'agents/adr-author.md']) {
    assert.ok(read(f).includes('${CLAUDE_PLUGIN_ROOT}/skills/adr/writing-a-record.md'), `${f} reads how a record is written`);
  }
});

test('the read-only agents have no tool that writes, and say the hook holds them to their commands (D8)', () => {
  for (const f of ['code-reviewer', 'adr-reviewer', 'security-reviewer', 'gate-runner']) {
    const text = read(`agents/${f}.md`);
    const fm = frontmatter(text);
    for (const tool of ['Write', 'Edit', 'NotebookEdit', 'PowerShell']) assert.ok(!fm.tools.split(/,\s*/).includes(tool), `agents/${f}.md has the ${tool} tool`);
    assert.equal(fm.disallowedTools, undefined, `agents/${f}.md: tools already leaves out what it must not have`);
    assert.match(text, /[Tt]he plugin's hook refuses any/, `agents/${f}.md`);
  }
});

test('the gate runner omits CLAUDE.md (D8)', () => {
  assert.equal(frontmatter(read('agents/gate-runner.md')).omitClaudeMd, 'true');
});

test('no skill, agent, template or hook runs worktree clean (D5)', () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = ['skills', 'agents', 'templates', 'hooks'].map((d) => path.join(PLUGIN_ROOT, d)).filter(existsSync).flatMap(walk);
  // A hook's own scripts too: whatever hooks.json runs from the plugin, and every module those import, followed through.
  // None may reach worktree.mjs or cli.mjs (which dispatches to it), call cleanWorktrees, or spawn `worktree clean`.
  const hooks = path.join(PLUGIN_ROOT, 'hooks', 'hooks.json');
  const queue = existsSync(hooks) ? [...readFileSync(hooks, 'utf8').matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/g)].map((m) => path.join(PLUGIN_ROOT, m[1])) : [];
  const reached = new Set();
  const banned = [path.join(PLUGIN_ROOT, 'scripts', 'worktree.mjs'), path.join(PLUGIN_ROOT, 'scripts', 'cli.mjs')];
  const runs = [];
  while (queue.length) {
    const file = queue.shift();
    if (reached.has(file)) continue;
    reached.add(file);
    const rel = path.relative(PLUGIN_ROOT, file);
    if (banned.includes(file)) {
      runs.push(`${rel} is reached from a hook`);
      continue;
    }
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (/\bcleanWorktrees\b|['"]worktree['"]\s*,\s*['"]clean['"]/.test(text)) runs.push(`${rel} runs worktree clean`);
    if (/\.m?js$/.test(file)) {
      for (const m of text.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/g)) queue.push(path.resolve(path.dirname(file), m[1]));
    }
    files.push(file);
  }
  assert.ok(reached.size > 1 || !existsSync(hooks), 'the hook scripts and their imports are read');
  assert.deepEqual(runs, [], 'no hook reaches worktree clean');
  const ship = path.join(PLUGIN_ROOT, 'skills', 'ship', 'SKILL.md');
  const named = [];
  for (const file of files) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/worktree\s+clean/.test(line)) named.push({ file, line, at: `${path.relative(PLUGIN_ROOT, file)}:${i + 1}` });
      });
  }
  const outside = named.filter((n) => n.file !== ship || !/^9\. \*\*Clean up\.\*\*/.test(n.line));
  assert.deepEqual(outside.map((n) => n.at), [], 'worktree clean is named only in ship step 9');
  assert.equal(named.length, 1, 'ship step 9 gives worktree clean to the operator');
  assert.match(named[0].line, /giving the operator `slipway worktree clean D<n>`/, 'step 9 gives it to the operator');
  assert.match(named[0].line, /the ship never runs it/, 'step 9 says the ship never runs it');
});

test('no skill, agent or template names a build tool or runs `sh -c` (§3.3, §11)', () => {
  const dirs = ['skills', 'agents', 'templates', 'hooks'].map((d) => path.join(PLUGIN_ROOT, d)).filter(existsSync);
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const file of dirs.flatMap(walk)) {
    const text = readFileSync(file, 'utf8');
    for (const word of [/\bpnpm\b/, /\bnpm (run|test|exec)\b/, /\bnpx\b/, /\byarn\b/, /\bcargo (test|build)\b/, /\bsh -c\b/]) {
      assert.doesNotMatch(text, word, `${path.relative(PLUGIN_ROOT, file)} names ${word}`);
    }
  }
});
