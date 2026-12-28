// A clone to run `slipway auto` in, for its tests: an origin, a gate, a notifier and builder.mjs in the place of `claude`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runAuto } from '../auto.mjs';
import { loadConfig } from '../config.mjs';
import { digest } from '../digest.mjs';
import { init, parseInitArgs } from '../init.mjs';
import { generateLedger } from '../lane.mjs';
import { RUNNER_LOCK, lockPath } from '../lock.mjs';
import { readLog } from '../queue.mjs';
import { PLUGIN_ROOT, git, slipway, tempRepo } from '../testing.mjs';

export const write = (dir, p, text) => {
  mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
  writeFileSync(path.join(dir, p), text);
};
export const read = (dir, p) => readFileSync(path.join(dir, p), 'utf8');
export const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// The gate counts its runs, says what it is on, and is red until the lane has `red` fix files. `kill-gate` ends the runner
// once; `move-main`, a commit, is pushed to main once, while the gate runs on a ship commit.
const GATE = `import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const here = (f) => path.join(import.meta.dirname ?? path.dirname(process.argv[1]), f);
appendFileSync(here('gates.jsonl'), JSON.stringify({ head: git('rev-parse', 'HEAD'), cwd: process.cwd() }) + '\\n');
if (existsSync(here('kill-gate'))) {
  rmSync(here('kill-gate'));
  process.kill(JSON.parse(readFileSync(path.join(path.resolve(git('rev-parse', '--git-common-dir')), 'slipway', 'auto.lock'), 'utf8')).pid, 'SIGKILL');
  process.exit(1);
}
if (existsSync(here('move-main')) && git('log', '-1', '--format=%s').startsWith('chore(ship)')) {
  git('push', '-q', 'origin', readFileSync(here('move-main'), 'utf8') + ':refs/heads/main');
  rmSync(here('move-main'));
}
const red = existsSync(here('red')) ? Number(readFileSync(here('red'), 'utf8')) : 0;
const dirs = existsSync('src') ? readdirSync('src', { recursive: true }).map(String) : [];
const fixed = dirs.filter((f) => /fix\\d+\\.txt$/.test(f)).length;
console.log(fixed < red ? '\\u001b[31mnot ok 7 - the thing\\u001b[0m' : 'ok');
process.exitCode = fixed < red ? 1 : 0;
`;
const NOTIFIED = `import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
appendFileSync(path.join(path.dirname(process.argv[1]), 'notices.jsonl'), JSON.stringify({ event: process.env.SLIPWAY_EVENT, lane: process.env.SLIPWAY_LANE, url: process.env.SLIPWAY_URL, text: readFileSync(0, 'utf8') }) + '\\n');
`;

/** Wait until no process has this pid: a session killed its runner, whose lock names it and holds while it still exits. */
async function ended(pid) {
  if (pid === undefined) return;
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(20)) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err.code === 'ESRCH') return;
    }
  }
  throw new Error(`the session ${pid} of the killed runner still runs after ten seconds`);
}

/** A clone with an origin, a gate, a notifier and the stand-in for `claude`, and what a test does with them. */
export function yard(t, { forge = 'none', config = {} } = {}) {
  const repo = tempRepo(t);
  const parent = path.dirname(repo);
  init(repo, PLUGIN_ROOT, parseInitArgs(['--check', 'node ../gate.mjs', '--forge', forge]));
  writeFileSync(path.join(parent, 'gate.mjs'), GATE);
  writeFileSync(path.join(parent, 'notified.mjs'), NOTIFIED);
  const raw = JSON.parse(read(repo, 'slipway.config.json'));
  write(repo, 'slipway.config.json', `${JSON.stringify({ ...raw, auto: { notify: 'node ../notified.mjs' }, ...config }, null, 2)}\n`);
  write(repo, 'src/shared.txt', 'main\n');
  const origin = path.join(parent, 'origin.git');
  git(parent, 'init', '-q', '--bare', '-b', 'main', origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'push', '-q', 'origin', 'main');

  const seen = path.join(parent, 'seen.jsonl');
  const builder = path.join(parent, 'builder.json');
  const y = {
    repo,
    parent,
    env: { SLIPWAY_CLAUDE: path.join(PLUGIN_ROOT, 'scripts', 'fixtures', 'builder.mjs'), FAKE_BUILDER: builder },
    out: [],
    acts: (acts) => writeFileSync(builder, JSON.stringify({ acts, seen })),
    red: (n) => writeFileSync(path.join(parent, 'red'), String(n)),
    seen: () => lines(seen),
    prompts: () => lines(seen).map((s) => (s.fixText === null ? s.prompt.split('\n')[0] : s.prompt.replace(/ --fix .*/, ' --fix'))),
    gates: () => lines(path.join(parent, 'gates.jsonl')),
    notices: (event) => lines(path.join(parent, 'notices.jsonl')).filter((x) => !event || x.event === event),
    comments: (n) => lines(path.join(repo, '.git', 'slipway', 'comments', `lane-D${n}.jsonl`)),
    /** Put gh.mjs in the place of `gh`, its files in the parent folder. */
    forge() {
      process.env.SLIPWAY_GH = path.join(PLUGIN_ROOT, 'scripts', 'fixtures', 'gh.mjs');
      process.env.FAKE_GH = parent;
      t.after(() => ['SLIPWAY_GH', 'FAKE_GH'].forEach((name) => delete process.env[name]));
    },
    dir: (n) => path.join(parent, `repo-D${n}`),
    head: (n) => git(repo, 'rev-parse', `refs/remotes/origin/lane/D${n}`),
    subjects: (n) => git(repo, 'log', '--first-parent', '--format=%s', `refs/remotes/origin/lane/D${n}`).split('\n'),
    /** Commit files on main, or on a lane's branch, and push it; from the main checkout, which ends on main. */
    push(branch, files, message = 'a change') {
      git(repo, 'fetch', '-q', 'origin');
      const there = git(repo, 'branch', '-r', '--list', `origin/${branch}`) !== '';
      git(repo, 'checkout', '-q', '--detach', there ? `origin/${branch}` : 'origin/main');
      for (const [p, text] of Object.entries(files)) write(repo, p, text);
      if (Object.keys(files).some((p) => /docs\/plan\/D\d+\.md/.test(p))) assert.deepEqual(generateLedger(repo, loadConfig(repo)).problems, []);
      if (Object.keys(files).some((p) => p.startsWith('docs/adr/'))) assert.deepEqual(digest(repo, loadConfig(repo), read(PLUGIN_ROOT, 'templates/digest.md')).problems, []);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', message);
      git(repo, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
      git(repo, 'checkout', '-q', 'main');
      if (branch === 'main') git(repo, 'merge', '-q', '--ff-only', 'origin/main');
    },
    /** Scope a lane. `decided`: it has no decision for the operator, which would stop it before a merge. */
    lane: (n, { decided = false, ...options } = {}, files = {}) =>
      y.push(`lane/D${n}`, { [`docs/plan/D${n}.md`]: plan(n, options), [`docs/plan/D${n}.decisions.md`]: `# D${n} decisions\n${decided ? '' : `\n- Provisional (D${n}.1): took X; declined Y; overturning costs Z.\n`}`, ...files }, `docs(plan): scope D${n}`),
    /** The commit that main on origin is on. */
    main: () => git(origin, 'rev-parse', 'main'),
    /** Have main move, by a commit with these files, while the gate runs on the next ship commit. */
    moveMain(files) {
      git(repo, 'checkout', '-q', '--detach', 'origin/main');
      for (const [p, text] of Object.entries(files)) write(repo, p, text);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'meanwhile');
      writeFileSync(path.join(parent, 'move-main'), git(repo, 'rev-parse', 'HEAD'));
      git(repo, 'checkout', '-q', 'main');
    },
    /** What the log has of the merge of a lane, stage by stage. */
    stages: (n) => y.events('merge').filter((e) => e.lane === n).map((e) => e.stage),
    /** Run in this process. `named` and the rest are runAuto's options. */
    run: (options = {}) => runAuto(repo, { pluginRoot: PLUGIN_ROOT, out: (l) => y.out.push(l), env: { ...process.env, ...y.env }, retryMs: 5, pollMs: 5, graceMs: 50, ...options }),
    /** Run as a process of its own, which something in the yard kills. Resolves to its exit code once its session has ended too. */
    async killed() {
      const { code } = slipway(repo, ['auto'], { env: y.env });
      const lock = lockPath(repo, RUNNER_LOCK);
      if (existsSync(lock)) await ended(JSON.parse(readFileSync(lock, 'utf8')).child);
      return code;
    },
    events: (...kinds) => readLog(repo).filter((e) => kinds.includes(e.event)),
  };
  y.acts({});
  return y;
}

/** D<n>'s plan, with `steps` steps on its own folder and on `paths`. */
export function plan(n, { steps = 1, autonomy = 'to-ready', header = [], paths = '', ci = 'off' } = {}) {
  const step = (k) => [`### ${k}. Part ${k}`, '', '- [ ] Built', '- Done when: a test passes', `- Paths: \`src/d${n}/**\`${paths}`, ''];
  const own = ['- Status: planned', '- Records: none', `- CI: ${ci}`, `- Autonomy: ${autonomy}`, `- Branch: \`lane/D${n}\``, ...header];
  return [`# D${n}. Lane ${n}`, '', ...own, '', 'A goal.', '', '## Done when', '', '- [ ] `slipway run gate` is green', '', '## Steps', '', ...Array.from({ length: steps }, (_, i) => step(i + 1)).flat()].join('\n');
}
