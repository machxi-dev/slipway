// One headless Claude session of `slipway auto`: started, watched and judged (record 0007).
// The script judges how a session ended from its stream of events, never from what Claude says about it.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DENIED_COMMANDS } from './config.mjs';
import { compareVersions } from './init.mjs';
import { HELD } from './lock.mjs';
import { signalTree } from './run.mjs';

/**
 * The oldest Claude Code the runner starts: the first that can cap a subagent's wait at a model's usage limit, and a
 * step is built by a subagent. `--permission-prompts` (2.1.259) and the session's own cap (2.1.301) are older.
 */
export const RUNNER_CLAUDE = '2.1.336';

/** The longest wait for a plan limit: a session limit resets within it, a weekly one as a rule does not. */
export const LIMIT_WAIT_MS = 6 * 60 * 60 * 1000;

/** The same limit is told with a reset time that may move a little between two events. */
const SAME_RESET_MS = 5 * 60 * 1000;
/** A retry this far off waits for a usage limit; an overloaded server is tried again sooner. */
const LONG_RETRY_MS = 5 * 60 * 1000;
const STOP_GRACE_MS = 5000;
const DRAIN_MS = 5000;
const TAIL = 4000;

const ALLOWED_COMMANDS = [
  'slipway',
  'git',
  'node',
  'npm',
  ...['pr view', 'pr list', 'pr diff', 'pr checks', 'pr status', 'run view', 'run list', 'run watch', 'issue view', 'issue list'].map((c) => `gh ${c}`),
  ...['release view', 'release list', 'repo view'].map((c) => `gh ${c}`),
];

/** A git command as it stands and behind git's own options, such as `-C <dir>`. A `*` there takes in every word after. */
const gitForms = (rest) => [`git ${rest}`, `git -* ${rest}`];

/** A denied command with options before its first or its second word, as `gh -R o/r pr merge` and `gh pr -R o/r merge`. */
const optionForms = ([name, first, second]) =>
  second === undefined ? [`${name} -* ${first}`] : [`${name} -* ${first} ${second}`, `${name} ${first} -* ${second}`, `${name} -* ${first} -* ${second}`];

/** The denied commands by another road: a tag's ref, an alias, the runner's file, and the forge's API. */
const DENIED_PATTERNS = [
  ...['update-ref *refs/tags/*', 'update-ref *--stdin*', 'symbolic-ref *refs/tags/*', 'send-pack *'].flatMap(gitForms),
  ...['push *tags/*', 'push *--ta*', 'push *--fol*', 'push * tag *', 'fetch *:*tags/*', 'pull *:*tags/*'].flatMap(gitForms),
  'git -*alias.*',
  'git config *alias.*',
  ...['tag', 'auto', 'forge merge', 'forge ready'].map((verb) => `node *slipway ${verb}*`),
  'gh alias *',
  'glab alias *',
  'glab mr update *--ready*',
  ...['gh api', 'glab api'].flatMap((api) =>
    [
      ...['*erge*', '*nqueuePullRequest*', '*eadyForReview*'],
      ...['*git/refs*', '*git/tags*', '*releases*', '*reateRef*', '*pdateRef*', '*reateRelease*', '*reateCommitOnBranch*'],
      // A body or a query read from a file says nothing here of what it does.
      ...['*--input*', '*=@*'],
      // A file written through the API is a commit on the default branch, unless it names another.
      ...['PUT', 'put', 'DELETE', 'delete'].flatMap((method) => [`*${method}*contents/*`, `*contents/*${method}*`]),
    ].map((p) => `${api} ${p}`),
  ),
];

/**
 * Under `forge: none` the ship merges with git alone, and the guard lets just that through: `merge --no-ff` of a lane on
 * the default branch, and a push of that branch. A session needs neither: it pushes the lane's branch by its name.
 */
const localMerge = (main) =>
  [
    'merge *--no-f*',
    ...['push', 'push origin', 'push *HEAD*', 'push * @*', 'push *:*', 'push *--al*', 'push *--b*', 'push *--m*', 'push *refs/heads/*'],
    ...[`push * ${main}`, `push * ${main} *`, `push *heads/${main}*`],
  ].flatMap(gitForms);

/** A command alone and with any arguments. */
const rules = (command) => [`Bash(${command})`, `Bash(${command} *)`];

/** What a session may run without asking, and what it may not run at all, as permission rules. A denial wins. */
export const sessionList = (config) => ({
  allow: [...ALLOWED_COMMANDS, ...config.auto.allow].flatMap(rules),
  deny: [
    'PowerShell',
    ...DENIED_COMMANDS.flatMap(rules),
    ...DENIED_COMMANDS.filter((c) => !c.startsWith('slipway ')).flatMap((c) => optionForms(c.split(' '))).flatMap(rules),
    ...[...DENIED_PATTERNS, ...(config.forge === 'none' ? localMerge(config.defaultBranch) : [])].map((p) => `Bash(${p})`),
  ],
});

/** The list of a session that only reads: git's commands that print, and no tool that writes a file. */
export const readOnlyList = (config) => ({
  allow: ['git diff', 'git log', 'git show', 'git status'].flatMap(rules),
  deny: [...sessionList(config).deny, 'Edit', 'Write', 'NotebookEdit', 'Bash(git *--output*)'],
});

/**
 * The arguments a session starts with. The prompt is not one of them: it goes in on standard input. `files` is a folder
 * outside the checkout it may write to, for a commit's message or a comment's text.
 */
export const sessionArgs = ({ pluginRoot, cap, list, files }) => [
  '-p',
  ...['--output-format', 'stream-json', '--verbose'],
  ...['--plugin-dir', pluginRoot],
  ...['--permission-mode', 'acceptEdits', '--permission-prompts', 'none'],
  // With no --mcp-config beside it, none of the operator's own MCP servers, whose tools might merge or release.
  '--strict-mcp-config',
  ...['--add-dir', files],
  ...['--append-system-prompt', `A file that belongs outside the repository, such as a commit message or the text of a comment, goes in ${files}. Nowhere else outside the checkout can be written.`],
  ...['--max-budget-usd', String(cap)],
  // Each list is one value: from 2.1.333 on, Claude Code does not start on some lists given as several.
  ...(list.allow.length ? ['--allowedTools', list.allow.join(',')] : []),
  ...(list.deny.length ? ['--disallowedTools', list.deny.join(',')] : []),
];

const pathKeys = (env) => Object.keys(env).filter((k) => (process.platform === 'win32' ? k.toUpperCase() === 'PATH' : k === 'PATH'));

/** The environment a session runs in: this plugin's `bin` first on the PATH, and limits waited out up to the cap. */
export function sessionEnv(pluginRoot, base = process.env) {
  const env = { ...base };
  const keys = pathKeys(env);
  const dirs = keys.map((k) => env[k]).filter(Boolean);
  // Windows holds one PATH whatever its letter case, and two spellings of it here would leave one to chance.
  for (const k of keys) delete env[k];
  env.PATH = [path.join(pluginRoot, 'bin'), ...dirs].join(path.delimiter);
  // The session is no part of a locked command, and would run beside one if it held the runner's token.
  delete env[HELD];
  // Set where `/slipway:auto` started the runner from a session of its own.
  delete env.CLAUDECODE;
  env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS = '0';
  env.CLAUDE_CODE_RETRY_WATCHDOG = '1';
  env.CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS = String(LIMIT_WAIT_MS);
  env.CLAUDE_CODE_RETRY_WATCHDOG_MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS = String(LIMIT_WAIT_MS);
  return env;
}

/** What an npm install's `claude.cmd` starts, as { file, args }: Node starts no .cmd without a shell. */
function npmClaude(dir) {
  const home = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  try {
    const { bin } = JSON.parse(readFileSync(path.join(home, 'package.json'), 'utf8'));
    const file = path.join(home, typeof bin === 'string' ? bin : bin.claude);
    if (!existsSync(file)) return null;
    return /\.[cm]?js$/.test(file) ? { file: process.execPath, args: [file] } : { file, args: [] };
  } catch {
    return null;
  }
}

/** How to start `claude` with no shell, as { file, args }; or a Node script standing in for it (SLIPWAY_CLAUDE, for tests). */
export function claudeCommand(env = process.env) {
  if (env.SLIPWAY_CLAUDE) return { file: process.execPath, args: [env.SLIPWAY_CLAUDE] };
  if (process.platform === 'win32') {
    for (const dir of pathKeys(env).flatMap((k) => env[k].split(path.delimiter)).filter(Boolean)) {
      const exe = path.join(dir, 'claude.exe');
      if (existsSync(exe)) return { file: exe, args: [] };
      const npm = existsSync(path.join(dir, 'claude.cmd')) ? npmClaude(dir) : null;
      if (npm) return npm;
    }
  }
  return { file: 'claude', args: [] };
}

/** Why the installed Claude Code cannot be used for the runner, or null. */
export function claudeProblem(env = process.env) {
  const { file, args } = claudeCommand(env);
  const r = spawnSync(file, [...args, '--version'], { encoding: 'utf8', env, timeout: 30_000, windowsHide: true });
  const version = r.status === 0 ? /(\d+\.\d+\.\d+)/.exec(r.stdout)?.[1] : undefined;
  if (!version) return `could not run \`claude --version\`; slipway auto needs Claude Code ${RUNNER_CLAUDE} or later on the PATH`;
  if (compareVersions(version, RUNNER_CLAUDE) < 0) return `Claude Code ${version} is older than ${RUNNER_CLAUDE}, which slipway auto needs; update it`;
  return null;
}

const newState = (earlierWaits) => ({
  result: null,
  goingOn: false, // work was told after the last result
  error: null, // the last main message's API error, until a message without one
  said: '',
  sessionId: null,
  refused: new Map(),
  limit: null, // the last plan limit told: { type, resetsAt }, resetsAt in ms or null
  waiting: false,
  waits: earlierWaits,
});

/**
 * Note a refusal by the plan limit; true when it starts a wait of its own. One limit is told many times, by several
 * agents and through one long wait: it is the same wait until work went on and another reset time is told.
 */
function noteLimit(state, limit, now) {
  const last = state.limit;
  state.limit = limit;
  // Past the cap Claude Code gives up at once, and the result says so.
  if (limit.resetsAt !== null && limit.resetsAt - now > LIMIT_WAIT_MS) return false;
  const again = last !== null && last.resetsAt !== null && limit.resetsAt !== null && Math.abs(limit.resetsAt - last.resetsAt) <= SAME_RESET_MS;
  const started = !state.waiting && !again;
  state.waiting = true;
  if (started) state.waits++;
  return started;
}

/** Read one event of the stream into the state; true when a wait for the plan limit starts with it. */
function readEvent(state, event, now = Date.now()) {
  if (typeof event.session_id === 'string') state.sessionId = event.session_id;
  if (['assistant', 'user', 'result'].includes(event.type) || event.subtype === 'init') state.goingOn = event.type !== 'result';
  if (event.type === 'result') {
    state.result = event;
    for (const d of Array.isArray(event.permission_denials) ? event.permission_denials : []) {
      state.refused.set(d.tool_use_id ?? `${d.tool_name} ${JSON.stringify(d.tool_input)}`, { tool: d.tool_name, input: d.tool_input });
    }
  } else if (event.type === 'assistant') {
    if (!event.error) state.waiting = false;
    // A subagent's error is the main conversation's to handle, and only the main one's last word is the session's.
    if (event.parent_tool_use_id) return false;
    state.error = event.error ?? null;
    const content = Array.isArray(event.message?.content) ? event.message.content : [];
    const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    if (text) state.said = text;
  } else if (event.type === 'rate_limit_event') {
    const info = event.rate_limit_info ?? {};
    // With usage credits on, work goes on past the limit.
    if (info.status !== 'rejected' || info.isUsingOverage === true) return false;
    const at = typeof info.resetsAt === 'number' ? info.resetsAt : null;
    return noteLimit(state, { type: info.rateLimitType ?? null, resetsAt: at !== null && at < 1e12 ? at * 1000 : at }, now);
  } else if (event.type === 'system' && event.subtype === 'api_retry') {
    // Claude Code 2.1.348 and later says so itself while it waits for a usage limit, with the reset in Unix seconds.
    const told = event.usage_limit;
    if (typeof told?.resets_at === 'number') return noteLimit(state, { type: told.rate_limit_type ?? state.limit?.type ?? null, resetsAt: told.resets_at * 1000 }, now);
    const limited = event.error === 'rate_limit' || event.error_status === 429;
    if (!limited || !(event.retry_delay_ms > LONG_RETRY_MS)) return false;
    // The limit's own event knows the reset time better than a retry that may come in slices: until that time a retry
    // is the same wait, also where another agent's late answer came between.
    if (state.waiting || (state.limit !== null && state.limit.resetsAt > now)) return false;
    return noteLimit(state, { type: state.limit?.type ?? null, resetsAt: now + event.retry_delay_ms }, now);
  }
  return false;
}

const SIGN_IN = /not logged in|\/login\b|invalid api key|oauth token|authentication_(error|failed)/i;
// The API's own short refusals say that they are "not your usage limit".
const NOT_THE_PLAN = /not your usage limit/i;
const PLAN = /\b(usage|session|weekly|5-hour|spend(ing)?|opus|sonnet|fable) limit\b|hit your .*limit|credit balance|out of .*(usage|credits)/i;

/** Which failure an API error is: `sign-in`, `plan-limit` or null. An account out of credit can do no more either. */
function failure(error, status, text) {
  if (['authentication_failed', 'oauth_org_not_allowed'].includes(error) || status === 401) return 'sign-in';
  if (error === 'billing_error') return 'plan-limit';
  // An error with another name is what it says; the text is read only where the name says nothing.
  if (![null, 'unknown', 'rate_limit'].includes(error) || NOT_THE_PLAN.test(text)) return null;
  if (error === 'rate_limit' || PLAN.test(text)) return 'plan-limit';
  return SIGN_IN.test(text) ? 'sign-in' : null;
}

/** The verdict on a session that is over. `stopped` is why this script ended it, or null when it ended itself. */
function judge(state, { code, signal, stopped, stderr, cap }) {
  const { result } = state;
  const said = typeof result?.result === 'string' && result.result ? result.result : state.said;
  const errors = Array.isArray(result?.errors) ? result.errors.map(String).join('\n') : '';
  // An API error ends in `subtype: success` too, with `is_error` beside it.
  const success = result?.subtype === 'success' && result.is_error !== true;
  // A result is one turn's, and another may have begun. Windows tells an outside kill by its exit code alone, and only
  // an error result explains such a code.
  const cut = signal !== null || !result || (code !== 0 && (success || state.goingOn));
  // A session that was cut off cost an unknown amount, whatever an earlier turn's result says.
  const known = !stopped && !cut && typeof result.total_cost_usd === 'number';
  const verdict = (ended, reason) => ({
    ended,
    reason,
    text: said || errors || stderr.trim(),
    cost: known ? result.total_cost_usd : cap,
    refused: [...state.refused.values()],
    waits: state.waits,
    limit: state.limit,
    sessionId: state.sessionId,
  });
  if (stopped) return verdict(stopped.ended, stopped.reason);
  if (cut && (result || signal !== null)) {
    return verdict('crash', `it was cut off ${result ? 'after a result' : 'without a result'}, ${signal ? `by ${signal}` : `with exit code ${code}`}`);
  }
  if (success) return verdict('done', null);
  if (result?.subtype === 'error_max_budget_usd') return verdict('spend-limit', `it reached its cap of $${cap}`);
  // Only what tells of an error is read for its kind: Claude's own prose may well speak of a login or a usage limit.
  const told = [result?.result, errors, result ? '' : stderr, state.error ? state.said : ''].filter((x) => typeof x === 'string').join('\n');
  const kind = result || (typeof code === 'number' && code !== 0) ? failure(state.error, result?.api_error_status, told) : null;
  if (kind === 'sign-in') return verdict(kind, 'Claude Code is not signed in');
  if (kind === 'plan-limit') return verdict(kind, 'the plan limit was reached');
  if (result) return verdict('crash', `it ended in an error (${result.subtype})`);
  return verdict('crash', `it ended without a result, with exit code ${code}`);
}

/** The processes under `pid`, from one listing of every process. POSIX only. */
function descendants(pid) {
  const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '';
  const pairs = listed.split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const found = new Set([pid]);
  for (let size = 0; size !== found.size; ) {
    size = found.size;
    for (const [p, parent] of pairs) if (found.has(parent)) found.add(p);
  }
  found.delete(pid);
  return [...found];
}

/**
 * End a session and every process it started. Claude Code gives a command a process group of its own, which a signal to
 * the session's group misses on POSIX, so what is under it is listed first, and killed after a moment to end itself.
 */
async function stopTree(child, exited) {
  if (process.platform === 'win32') {
    signalTree(child, 'SIGKILL');
    return;
  }
  const under = descendants(child.pid);
  signalTree(child, 'SIGTERM');
  await Promise.race([exited, sleep(STOP_GRACE_MS)]);
  signalTree(child, 'SIGKILL');
  for (const pid of under) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

/**
 * Run one session and resolve to its verdict: { ended, reason, text, cost, refused, waits, limit, sessionId }.
 *
 * `ended` is `done`, `sign-in`, `plan-limit`, `spend-limit`, `crash`, or `stopped` when this process was told to end.
 * `done` says that Claude finished, not that the work is good. `cost` is in US dollars, the whole cap when unknown.
 * `waits` counts the lane's waits for the plan limit, the `waits` given included: a second one ends the session.
 * `onWait({ type, resetsAt })` is called once, when the first one starts, and `onStart(pid)` when the session has started.
 * `prompt` is text, or a function that is given the session's own folder, may put a file in it, and returns the text.
 */
export async function runSession(options) {
  const { cap } = options;
  if (!(Number.isFinite(cap) && cap > 0)) throw new Error(`a session needs a cap above 0, not ${cap}`);
  const files = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'slipway-files-')));
  try {
    const prompt = typeof options.prompt === 'function' ? options.prompt(files) : options.prompt;
    return await watchSession({ ...options, prompt, files });
  } finally {
    try {
      rmSync(files, { recursive: true, force: true, maxRetries: 3 });
    } catch {} // a folder something still holds is the system's to clear
  }
}

async function watchSession({ cwd, prompt, cap, list, files, pluginRoot, waits = 0, onWait = () => {}, onStart = () => {}, env: base = process.env }) {
  const env = sessionEnv(pluginRoot, base);
  const { file, args } = claudeCommand(env);
  const posix = process.platform !== 'win32';
  const child = spawn(file, [...args, ...sessionArgs({ pluginRoot, cap, list, files })], { cwd, env, stdio: 'pipe', detached: posix, windowsHide: true });
  if (child.pid !== undefined) onStart(child.pid);

  const state = newState(waits);
  const told = [];
  let stopped = null;
  let stopping = null;
  let stderr = '';
  let failed = null;
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    child.on('error', (err) => {
      failed = err;
      // A session that could not start never exits; one that did still will.
      if (child.pid === undefined) resolve({ code: null, signal: null });
    });
  });
  const closed = new Promise((resolve) => child.on('close', resolve));
  const stop = (ended, reason) => {
    // One that has ended by itself is judged by what it left.
    if (stopped || child.exitCode !== null || child.signalCode !== null) return;
    stopped = { ended, reason };
    stopping = stopTree(child, exited);
  };

  const readLine = (line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return; // not an event
    }
    if (stopped || event === null || typeof event !== 'object' || !readEvent(state, event)) return;
    if (state.waits > 1) stop('plan-limit', 'the plan limit was reached a second time in this lane');
    else told.push(Promise.resolve(state.limit).then(onWait).catch(() => {}));
  };
  // Split at line feeds alone: readline also splits at U+2028, which JSON may hold as it is.
  let partial = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop();
    lines.forEach(readLine);
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-TAIL);
  });
  // A session that ends before it has read its prompt closes the pipe; its exit says what happened.
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);

  const signals = posix ? ['SIGINT', 'SIGTERM', 'SIGHUP'] : ['SIGINT', 'SIGBREAK'];
  const interrupt = () => stop('stopped', 'the runner was told to stop');
  for (const s of signals) process.on(s, interrupt);
  try {
    const { code, signal } = await exited;
    // What a session left running may hold its output open.
    if (!failed) await Promise.race([closed, sleep(DRAIN_MS, undefined, { ref: false })]);
    if (partial) readLine(partial);
    await stopping;
    await Promise.all(told);
    if (failed && child.pid === undefined) stderr = `could not start claude: ${failed.message}`;
    return judge(state, { code, signal, stopped, stderr, cap });
  } finally {
    for (const s of signals) process.off(s, interrupt);
    child.stdout.destroy();
    child.stderr.destroy();
  }
}
