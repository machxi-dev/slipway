// Stands in for `claude` in the runner's tests, as /slipway:build would work in a lane: it builds the step it is asked
// for, or the fix-forward, commits, pushes and records the review; or, as /slipway:ship --prepare, it makes the ship
// commit, with `edit` and `extra`, [file, text], in it. FAKE_BUILDER names a JSON file, { acts, seen }: `acts` has what
// the nth session does otherwise, and each session adds a line to the file `seen` names.
//
// An act: { say, cost, result } is how it ends; { blocked, noReview, review, noFix, half, dirty, hide, edit, log } what it
// does, and { halfMerge, later } in a merge it is asked for: it leaves it unfinished, or the default branch moves meanwhile;
// { kill, hold } ends the runner at `start`, `commit`, `push` or `end`, and with `hold`, a file, lives on until that is there.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.mjs';
import { forge } from '../forge.mjs';
import { tickStep } from '../plan.mjs';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('2.1.336 (Claude Code)');
  process.exit(0);
}

const { acts = {}, seen } = JSON.parse(readFileSync(process.env.FAKE_BUILDER, 'utf8'));
const prompt = readFileSync(0, 'utf8');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const after = (flag) => args[args.indexOf(flag) + 1];
const state = path.join(path.resolve(git('rev-parse', '--git-common-dir')), 'slipway');

const asked = /^\/slipway:build D(\d+)(?:\.(\d+))?(?: --fix (.+))?$/.exec(prompt);
const fixText = asked?.[3] ? readFileSync(asked[3], 'utf8') : null;
const nth = existsSync(seen) ? readFileSync(seen, 'utf8').trim().split('\n').length : 0;
appendFileSync(seen, `${JSON.stringify({ prompt, fixText, cap: Number(after('--max-budget-usd')), cwd: process.cwd(), head: git('rev-parse', 'HEAD'), allowed: after('--allowedTools') })}\n`);
const act = acts[nth] ?? {};

async function reach(point) {
  if (act.kill !== point) return;
  process.kill(JSON.parse(readFileSync(path.join(state, 'auto.lock'), 'utf8')).pid, 'SIGKILL');
  for (let i = 0; act.hold && !existsSync(act.hold) && i < 300; i++) await new Promise((r) => setTimeout(r, 100));
  process.exit(0);
}

const config = loadConfig(process.cwd());
async function comment(line) {
  const bodyFile = path.join(after('--add-dir'), 'comment.md');
  writeFileSync(bodyFile, `${line}\n\nthe commit's message\n`);
  await forge(process.cwd(), config, 'comment', { bodyFile });
}
const put = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

async function commit(message) {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  await reach('commit');
  git('push', '-q', 'origin', 'HEAD');
  await reach('push');
}

if (act.half) put(act.half, 'half\n');
await reach('start');
if (act.log) appendFileSync(path.join(state, 'auto.jsonl'), `${act.log}\n`);
let said = act.say ?? 'Done.';
const shipped = /^\/slipway:ship D(\d+) --prepare$/.exec(prompt)?.[1];
if (shipped) {
  if (!act.blocked) {
    const cli = (...a) => execFileSync(process.execPath, [fileURLToPath(new URL('../../bin/slipway', import.meta.url)), ...a], { encoding: 'utf8' });
    const part = /^- Release: (\w+)/m.exec(readFileSync(`docs/plan/D${shipped}.md`, 'utf8'))?.[1];
    if (config.release) cli('release', 'bump', part);
    cli('ledger', 'ship', `D${shipped}`);
    for (const [file, from, to] of act.edit ?? []) put(file, readFileSync(file, 'utf8').replace(from, to));
    if (act.extra) put(...act.extra);
    await commit(`chore(ship): D${shipped} — Lane ${shipped}`);
  }
} else if (!asked) said = act.say ?? 'I read both.\n\n**FITS**';
else if (!act.blocked) {
  const n = asked[1];
  const plan = `docs/plan/D${n}.md`;
  const step = asked[2] ? Number(asked[2]) : null;
  // What is owed comes first.
  const there = (await forge(process.cwd(), config, 'comments', { mine: true })).lines;
  const ticked = [...readFileSync(plan, 'utf8').matchAll(/^### (\d+)\.[^\n]*\n\n- \[x\] Built/gm)].map((m) => Number(m[1]));
  for (const k of ticked) if (!there.some((l) => l.startsWith(`D${n}.${k} reviewed:`))) await comment(`D${n}.${k} reviewed: clean`);
  const fixes = git('log', '--format=%s', 'origin/main..HEAD').split('\n').filter((s) => s.includes(`D${n} auto —`)).length;
  for (let i = there.filter((l) => l.startsWith(`D${n} fix reviewed:`)).length; i < fixes; i++) await comment(`D${n} fix reviewed: clean`);

  for (const [file, from, to] of act.edit ?? []) put(file, readFileSync(file, 'utf8').replace(from, to));
  if (fixText !== null && !act.noFix) {
    if (fixText.startsWith('Merge origin/main')) {
      spawnSync('git', ['merge', '--no-ff', '--no-commit', 'origin/main']);
      if (!act.halfMerge) {
        for (const f of git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)) put(f, 'both\n');
        await commit(`fix(lane): D${n} auto — merge main`);
      }
      if (act.later) git('push', '-q', 'origin', `${git('commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'later')}:refs/heads/main`);
    } else {
      put(`src/d${n}/fix${fixes + 1}.txt`, 'fixed\n');
      await commit(`fix(lane): D${n} auto — what the output shows`);
    }
    if (!act.noReview && !act.halfMerge) await comment(`D${n} fix reviewed: ${act.review ?? 'clean'}`);
  } else if (step !== null && !ticked.includes(step)) {
    put(`src/d${n}/step${step}.txt`, 'built\n');
    put(plan, tickStep(readFileSync(plan, 'utf8'), step));
    await commit(`feat(lane): D${n}.${step} built`);
    if (!act.noReview) await comment(`D${n}.${step} reviewed: ${act.review ?? 'clean'}`);
  } else if (act.edit) await commit('docs: an edit');
}
if (act.dirty) put(act.dirty, 'left\n');
if (act.hide) {
  git('update-index', '--skip-worktree', act.hide);
  put(act.hide, 'hidden\n');
}
await reach('end');
const result = { type: 'result', subtype: 'success', is_error: false, session_id: 's', result: said, total_cost_usd: act.cost ?? 1, permission_denials: act.refused ?? [], ...act.result };
process.stdout.write(`${JSON.stringify(result)}\n`);
