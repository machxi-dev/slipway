// The notices of `slipway auto`: the repository's `auto.notify` command, handed the text on standard input (record 0007).
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { HELD } from './lock.mjs';
import { signalTree } from './run.mjs';

/** What a notice is about: a lane ready or stopped, a wait for the plan limit, and the end of the run. */
export const EVENTS = ['ready', 'stopped', 'waiting', 'finished'];

const TIMEOUT_MS = 60_000;
const DRAIN_MS = 1000;

/**
 * Run `auto.notify`, if there is one, from `root` through the platform's shell. The text may hold what Claude wrote, so
 * it goes in on standard input and never on the command line. Resolves to null, or to a line that says how the notice
 * failed, for the caller to print: a notice stops nothing, and this never throws.
 */
export async function notify({ root, config, event, text, lane = null, url = null, timeoutMs = TIMEOUT_MS, base = process.env }) {
  const command = config.auto.notify;
  if (!command) return null;
  const env = { ...base, SLIPWAY_ROOT: root, SLIPWAY_EVENT: event };
  for (const key of ['SLIPWAY_LANE', 'SLIPWAY_URL', HELD]) delete env[key];
  if (lane !== null) env.SLIPWAY_LANE = `d${lane}`;
  if (url !== null) env.SLIPWAY_URL = url;
  const why = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, { cwd: root, shell: true, env, stdio: ['pipe', 'ignore', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    } catch (err) {
      resolve(err.message);
      return;
    }
    let stderr = '';
    const end = (reason) => {
      clearTimeout(timer);
      // What the command left running may hold the pipes, which would keep this process alive.
      child.stdin.destroy();
      child.stderr.destroy();
      resolve(reason);
    };
    const timer = setTimeout(() => {
      signalTree(child, 'SIGKILL');
      end(`it took more than ${timeoutMs / 1000} seconds`);
    }, timeoutMs);
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-1000);
    });
    // A command that does not read its input closes the pipe, which is no failure.
    child.stdin.on('error', () => {});
    child.stdin.end(text);
    child.on('error', (err) => end(err.message));
    const closed = new Promise((done) => child.on('close', done));
    child.on('exit', async (code, signal) => {
      clearTimeout(timer);
      await Promise.race([closed, sleep(DRAIN_MS, undefined, { ref: false })]);
      const last = stderr.trim().split(/\r?\n/).at(-1);
      end(code === 0 ? null : `${code === null ? `ended by ${signal}` : `exit code ${code}`}${last ? `: ${last}` : ''}`);
    });
  });
  return why === null ? null : `auto.notify failed on "${event}": ${why}`;
}
