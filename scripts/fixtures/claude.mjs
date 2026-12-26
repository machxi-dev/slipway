// Stands in for `claude` in the tests (SLIPWAY_CLAUDE). FAKE_CLAUDE names a JSON file that says what it does:
// { version, events, stderr, exit, kill, hang, child, out }. It records how it was started in the file `out` names.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const plan = JSON.parse(readFileSync(process.env.FAKE_CLAUDE, 'utf8'));
const args = process.argv.slice(2);
if (args.includes('--version')) {
  if (plan.version) console.log(`${plan.version} (Claude Code)`);
  process.exitCode = plan.version ? 0 : 1;
} else {
  const prompt = readFileSync(0, 'utf8');
  // As Claude Code starts a command: in a process group of its own.
  const child = plan.child ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }) : null;
  child?.unref();
  writeFileSync(plan.out, JSON.stringify({ args, prompt, cwd: process.cwd(), env: process.env, child: child?.pid ?? null }));
  for (const e of plan.events ?? []) process.stdout.write(`${typeof e === 'string' ? e : JSON.stringify(e)}\n`);
  if (plan.stderr) process.stderr.write(plan.stderr);
  if (plan.kill) process.stdout.write('', () => process.kill(process.pid, 'SIGKILL'));
  else if (plan.hang) setInterval(() => {}, 1000);
  else process.exitCode = plan.exit ?? 0;
}
