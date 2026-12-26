import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { normalize } from './config.mjs';
import { notify } from './notify.mjs';
import { tempRepo } from './testing.mjs';

const config = (command) => normalize({ version: 1, tagPrefix: 'x', commands: { check: 'c', 'step-check': 's', gate: 'g' }, auto: { notify: command } });

function ready(t, script) {
  const root = tempRepo(t);
  writeFileSync(path.join(root, 'tell.mjs'), script);
  return root;
}

test('notify gets the text on standard input', async (t) => {
  const root = ready(
    t,
    `import { readFileSync, writeFileSync } from 'node:fs';
const { SLIPWAY_EVENT, SLIPWAY_LANE, SLIPWAY_URL, SLIPWAY_ROOT } = process.env;
writeFileSync('told.json', JSON.stringify({ args: process.argv.slice(2), text: readFileSync(0, 'utf8'), SLIPWAY_EVENT, SLIPWAY_LANE, SLIPWAY_URL, SLIPWAY_ROOT }));
`,
  );
  const told = () => JSON.parse(readFileSync(path.join(root, 'told.json'), 'utf8'));
  // What a shell would read, had it been on a command line.
  const text = 'D9 stopped: "it" is $HOME & `x`; %PATH% | é\nsecond line\n';
  // The command goes through the platform's shell, as `slipway run`'s do.
  const command = 'node -e "" && node tell.mjs --quiet';
  assert.equal(await notify({ root, config: config(command), event: 'stopped', text, lane: 9, url: 'https://github.com/o/r/pull/9' }), null);
  assert.deepEqual(told(), { args: ['--quiet'], text, SLIPWAY_EVENT: 'stopped', SLIPWAY_LANE: 'd9', SLIPWAY_URL: 'https://github.com/o/r/pull/9', SLIPWAY_ROOT: root });
  // The end of a run is no lane's, whatever the runner's own environment holds.
  const base = { ...process.env, SLIPWAY_LANE: 'd3', SLIPWAY_URL: 'u' };
  assert.equal(await notify({ root, config: config(command), event: 'finished', text: 'done', base }), null);
  assert.deepEqual(told(), { args: ['--quiet'], text: 'done', SLIPWAY_EVENT: 'finished', SLIPWAY_ROOT: root });
});

test('a notifier that leaves a process behind has delivered its notice', async (t) => {
  const root = ready(
    t,
    `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
writeFileSync('left.pid', String(left.pid));
left.unref();
`,
  );
  const started = Date.now();
  const told = await notify({ root, config: config('node tell.mjs'), event: 'ready', text: 'x', lane: 1, timeoutMs: 20_000 });
  process.kill(Number(readFileSync(path.join(root, 'left.pid'), 'utf8')), 'SIGKILL');
  assert.equal(told, null);
  assert.ok(Date.now() - started < 15_000);
});

test('a notice with no command does nothing, and one that fails is a line and no error', async (t) => {
  const root = ready(t, `if (process.argv[2] === 'hang') setInterval(() => {}, 1000);\nelse { console.error('first\\nno route'); process.exit(3); }\n`);
  const tell = (command, more = {}) => notify({ root, config: config(command), event: 'ready', text: 'x'.repeat(200_000), lane: 1, ...more });
  assert.equal(await tell(null), null);
  assert.equal(await tell('node tell.mjs'), 'auto.notify failed on "ready": exit code 3: no route');
  assert.match(await tell('no-such-command-here'), /^auto\.notify failed on "ready": exit code \d+/);
  assert.equal(await tell('node tell.mjs hang', { timeoutMs: 1500 }), 'auto.notify failed on "ready": it took more than 1.5 seconds');
  // A command that reads nothing has not failed.
  assert.equal(await tell('node -e ""'), null);
});
