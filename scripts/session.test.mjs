import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { normalize } from './config.mjs';
import { HELD } from './lock.mjs';
import { LIMIT_WAIT_MS, RUNNER_CLAUDE, claudeCommand, claudeProblem, runSession, sessionEnv, sessionList } from './session.mjs';
import { PLUGIN_ROOT, fakeClaude } from './testing.mjs';

const config = (auto = {}) => normalize({ version: 1, tagPrefix: 'x', commands: { check: 'c', 'step-check': 's', gate: 'g' }, auto });
const CAP = 8;

/** Run a session against the stand-in; the verdict, the waits it told, and how the stand-in was started. */
async function run(t, plan, options = {}) {
  const fake = fakeClaude(t, plan);
  const told = [];
  const verdict = await runSession({
    cwd: fake.dir,
    prompt: '/slipway:build D1.1',
    cap: CAP,
    list: sessionList(config()),
    pluginRoot: PLUGIN_ROOT,
    onWait: (limit) => told.push(limit),
    ...options,
    env: { ...fake.env, ...options.env },
  });
  return { verdict, told, seen: fake.seen };
}

const says = (text, more = {}) => ({ type: 'assistant', session_id: 's1', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] }, ...more });
const result = (more = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 's1', result: 'Built.', total_cost_usd: 1.25, permission_denials: [], ...more });
const inMs = (ms) => Math.floor((Date.now() + ms) / 1000);
const refusal = (ms, more = {}) => ({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: inMs(ms), ...more } });
const HOUR = 60 * 60 * 1000;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a session gets the plugin's own folder, the allow list and nobody to prompt", async (t) => {
  const held = { [HELD]: 'token', CLAUDECODE: '1' };
  const { verdict, seen } = await run(t, { events: [says('Working.'), result()] }, { list: sessionList(config({ allow: ['pnpm', 'gh api'] })), env: held });
  assert.equal(verdict.ended, 'done');
  const { args, prompt, cwd, env } = seen();
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(args[0], '-p');
  assert.equal(after('--plugin-dir'), PLUGIN_ROOT);
  assert.equal(after('--permission-mode'), 'acceptEdits');
  assert.equal(after('--permission-prompts'), 'none');
  assert.equal(after('--output-format'), 'stream-json');
  assert.ok(args.includes('--verbose'));
  assert.equal(after('--max-budget-usd'), String(CAP));
  // The prompt may hold what a session wrote, so it is on standard input alone.
  assert.equal(prompt, '/slipway:build D1.1');
  assert.ok(!args.some((a) => a.includes('/slipway:build')));
  assert.ok(cwd.includes('slipway-claude-'));

  const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools'));
  for (const c of ['slipway', 'git', 'node', 'npm', 'gh pr view', 'gh run view', 'pnpm', 'gh api']) {
    assert.ok(allowed.includes(`Bash(${c})`) && allowed.includes(`Bash(${c} *)`), c);
  }
  assert.ok(!allowed.some((r) => /^Bash\(gh( pr)?( \*)?\)$|^Bash(\(\*\))?$/.test(r)), 'neither gh as a whole nor everything');

  const paths = Object.keys(env).filter((k) => k.toUpperCase() === 'PATH');
  assert.equal(paths.length, 1);
  assert.equal(env[paths[0]].split(path.delimiter)[0], path.join(PLUGIN_ROOT, 'bin'));
  assert.equal(env[HELD], undefined);
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, '0');
  assert.equal(env.CLAUDE_CODE_RETRY_WATCHDOG, '1');
  assert.equal(env.CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS, '21600000');
  assert.equal(env.CLAUDE_CODE_RETRY_WATCHDOG_MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS, '21600000');
});

test('merging, marking ready and tagging are denied to a session', async (t) => {
  const { seen } = await run(t, { events: [result()] }, { list: sessionList(config({ allow: ['gh', 'gh api'] })) });
  const { args } = seen();
  const denied = args.slice(args.indexOf('--disallowedTools') + 1);
  assert.ok(denied.includes('PowerShell'));
  /** A rule's match, as Claude Code reads one: `*` is any text. */
  const holds = (command) =>
    denied.some((r) => {
      const m = /^Bash\((.*)\)$/s.exec(r);
      return m && new RegExp(`^${m[1].split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(command);
    });
  for (const c of [
    ...['slipway forge merge', 'slipway forge merge --branch lane/D1', 'slipway forge ready', 'slipway tag D1 --head abc', 'slipway auto', 'slipway auto D2'],
    ...['gh pr merge', 'gh pr merge 3 --merge', 'gh pr ready', 'gh pr ready 3', 'gh release create v1', 'git tag v1', 'git -C ../x tag v1', 'npm version patch'],
    ...['git push origin --tags', 'git push origin refs/tags/v1', 'git push --follow-tags', 'node bin/slipway tag D1', 'node /p/bin/slipway forge merge'],
    ...['gh api -X PUT repos/o/r/pulls/3/merge', 'gh api graphql -f query=markPullRequestReadyForReview', 'gh api repos/o/r/git/refs -f ref=refs/tags/v1'],
  ]) {
    assert.ok(holds(c), c);
  }
  for (const c of ['slipway run gate', 'slipway forge run --wait', 'git push origin lane/D1', 'git merge origin/main', 'git commit -F msg.txt', 'gh pr view 3', 'gh api repos/o/r', 'npm test']) {
    assert.ok(!holds(c), c);
  }
});

test("a session's verdict tells done, refused sign-in, plan limit, spend limit and crash apart", async (t) => {
  const failed = (text, more = {}) => result({ is_error: true, result: text, total_cost_usd: 0.5, ...more });
  const cases = [
    ['done', { events: [says('Working.'), 'not json', result()] }, { text: 'Built.', cost: 1.25 }],
    // An API error ends in `subtype: success`, and only `is_error` says so.
    ['sign-in', { events: [says('Not logged in', { error: 'authentication_failed' }), failed('Not logged in · Please run /login')], exit: 1 }, { cost: 0.5 }],
    ['sign-in', { events: [failed('API Error', { api_error_status: 401 })], exit: 1 }, {}],
    ['sign-in', { stderr: 'Invalid API key', exit: 1 }, { cost: CAP, text: 'Invalid API key' }],
    ['plan-limit', { events: [says("You've hit your weekly limit", { error: 'rate_limit' }), failed("You've hit your weekly limit")], exit: 1 }, { cost: 0.5 }],
    ['plan-limit', { events: [failed('Credit balance is too low')], exit: 1 }, {}],
    ['plan-limit', { events: [says('x', { error: 'billing_error' }), failed('x')], exit: 1 }, {}],
    ['spend-limit', { events: [says('Working.'), { ...failed(undefined), subtype: 'error_max_budget_usd', total_cost_usd: 8.1, errors: ['over'] }], exit: 1 }, { cost: 8.1, text: 'Working.' }],
    ['crash', { events: [says('x', { error: 'rate_limit' }), failed('Server is temporarily limiting requests (not your usage limit)')], exit: 1 }, {}],
    ['crash', { events: [says('About the usage limit', { error: 'server_error' }), failed('About the usage limit')], exit: 1 }, {}],
    ['crash', { events: [failed(undefined, { subtype: 'error_during_execution', errors: ['boom'] })], exit: 1 }, { text: 'boom' }],
    ['crash', { events: [says('Working.')], exit: 3 }, { cost: CAP, text: 'Working.', reason: 'it ended without a result, with exit code 3' }],
    // An error it got past, or one a subagent met, is not how it ended.
    ['done', { events: [says('x', { error: 'rate_limit' }), says('Going on.'), says('y', { error: 'rate_limit', parent_tool_use_id: 't1' }), result()] }, {}],
    ['done', { events: [failed('first turn'), result({ result: 'second turn', total_cost_usd: 2 })] }, { text: 'second turn', cost: 2 }],
  ];
  for (const [ended, plan, more] of cases) {
    const { verdict } = await run(t, plan);
    assert.equal(verdict.ended, ended, JSON.stringify([plan, verdict]));
    for (const [k, v] of Object.entries(more)) assert.equal(verdict[k], v, `${k} of ${JSON.stringify(plan)}`);
  }
});

test('the calls a session was refused are in its verdict, each once', async (t) => {
  const denial = (id, command) => ({ tool_name: 'Bash', tool_use_id: id, tool_input: { command } });
  const { verdict } = await run(t, { events: [result({ permission_denials: [denial('a', 'curl x')] }), result({ permission_denials: [denial('a', 'curl x'), denial('b', 'make')] })] });
  assert.deepEqual(verdict.refused, [{ tool: 'Bash', input: { command: 'curl x' } }, { tool: 'Bash', input: { command: 'make' } }]);
  assert.equal(verdict.sessionId, 's1');
});

test('an event is read whole with a U+2028 line separator inside its text', async (t) => {
  const { verdict } = await run(t, { events: [result({ result: 'one\u2028two é' })] });
  assert.equal(verdict.text, 'one\u2028two é');
});

test('a wait for the plan limit is reported once and a second one ends the session', async (t) => {
  // One limit, told by several agents, by its retries, and again after a late answer.
  const once = await run(t, {
    events: [refusal(HOUR), refusal(HOUR), { type: 'system', subtype: 'api_retry', error: 'rate_limit', retry_delay_ms: HOUR }, says('late', { parent_tool_use_id: 't1' }), refusal(HOUR + 30_000), says('On.'), result()],
  });
  assert.equal(once.verdict.ended, 'done');
  assert.equal(once.verdict.waits, 1);
  assert.equal(once.told.length, 1);
  assert.equal(once.told[0].type, 'five_hour');
  assert.ok(Math.abs(once.told[0].resetsAt - Date.now() - HOUR) < 60_000);

  const twice = await run(t, { events: [refusal(HOUR), says('On.'), refusal(5 * HOUR)], hang: true });
  assert.equal(twice.verdict.ended, 'plan-limit');
  assert.match(twice.verdict.reason, /a second time/);
  assert.equal(twice.told.length, 1);

  // The lane's earlier wait, in another session, counts.
  const later = await run(t, { events: [refusal(HOUR)], hang: true }, { waits: 1 });
  assert.equal(later.verdict.ended, 'plan-limit');
  assert.equal(later.verdict.waits, 2);
  assert.equal(later.told.length, 0);

  // A retry that names a far-off time is a wait too; a short one, a warning and paid usage are not.
  const retry = (ms) => ({ type: 'system', subtype: 'api_retry', error: 'rate_limit', error_status: 429, retry_delay_ms: ms });
  assert.equal((await run(t, { events: [retry(HOUR), result()] })).told.length, 1);
  const none = await run(t, { events: [retry(20_000), refusal(HOUR, { status: 'allowed_warning' }), refusal(HOUR, { isUsingOverage: true }), result()] });
  assert.equal(none.verdict.waits, 0);
  assert.equal(none.told.length, 0);

  // A limit past the cap is not waited for: Claude Code gives up, and the verdict has the time it resets.
  const weekly = await run(t, {
    events: [refusal(LIMIT_WAIT_MS + 24 * HOUR, { rateLimitType: 'seven_day' }), says('x', { error: 'rate_limit' }), result({ is_error: true, result: "You've hit your weekly limit" })],
    exit: 1,
  });
  assert.equal(weekly.verdict.ended, 'plan-limit');
  assert.equal(weekly.verdict.waits, 0);
  assert.equal(weekly.told.length, 0);
  assert.equal(weekly.verdict.limit.type, 'seven_day');

  // A notice that throws stops nothing.
  const loud = await run(t, { events: [refusal(HOUR), says('On.'), result()] }, { onWait: () => Promise.reject(new Error('no')) });
  assert.equal(loud.verdict.ended, 'done');
});

test('a killed session counts as its whole cap', async (t) => {
  // It had told a cost for an earlier turn; what it spent after that is unknown.
  const { verdict, seen } = await run(t, { events: [result({ total_cost_usd: 1 }), refusal(HOUR)], hang: true, child: true }, { waits: 1 });
  assert.equal(verdict.ended, 'plan-limit');
  assert.equal(verdict.cost, CAP);
  const { child } = seen();
  for (let i = 0; i < 50 && alive(child); i++) await sleep(100);
  assert.equal(alive(child), false, 'what the session started ends with it');
});

test('a session that cannot start is a crash, and one with no cap is not started', async (t) => {
  const { verdict } = await run(t, {}, { cwd: path.join(PLUGIN_ROOT, 'no-such-folder') });
  assert.equal(verdict.ended, 'crash');
  assert.match(verdict.text, /could not start claude/);
  for (const cap of [0, -1, NaN, undefined]) await assert.rejects(run(t, {}, { cap }), /needs a cap above 0/);
});

test('a Claude Code too old for the runner is refused', (t) => {
  const problem = (version) => claudeProblem(fakeClaude(t, { version }).env);
  assert.equal(problem(RUNNER_CLAUDE), null);
  assert.equal(problem('2.2.0'), null);
  assert.match(problem('2.1.335'), new RegExp(`2\\.1\\.335 is older than ${RUNNER_CLAUDE.replaceAll('.', '\\.')}`));
  assert.match(problem(undefined), /could not run `claude --version`/);
});

test('claude is started with no shell: on Windows an npm install by the file its .cmd names', { skip: process.platform !== 'win32' }, (t) => {
  const { dir } = fakeClaude(t, {});
  const home = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(dir, 'claude.cmd'), '');
  writeFileSync(path.join(home, 'cli.js'), '');
  writeFileSync(path.join(home, 'package.json'), JSON.stringify({ bin: { claude: 'cli.js' } }));
  assert.deepEqual(claudeCommand({ Path: dir }), { file: process.execPath, args: [path.join(home, 'cli.js')] });
  writeFileSync(path.join(home, 'claude.exe'), '');
  writeFileSync(path.join(home, 'package.json'), JSON.stringify({ bin: { claude: 'claude.exe' } }));
  assert.deepEqual(claudeCommand({ Path: dir }), { file: path.join(home, 'claude.exe'), args: [] });
  writeFileSync(path.join(dir, 'claude.exe'), '');
  assert.deepEqual(claudeCommand({ Path: `C:\\none;${dir}` }), { file: path.join(dir, 'claude.exe'), args: [] });
  assert.equal(sessionEnv(PLUGIN_ROOT, { Path: dir }).PATH, `${path.join(PLUGIN_ROOT, 'bin')};${dir}`);
});
