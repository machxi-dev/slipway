// Test helpers shared by the scripts' tests: temporary git repositories and running bin/slipway.
import { mkdtempSync, readFileSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(PLUGIN_ROOT, 'bin', 'slipway');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/**
 * Delete a test's folder. Windows holds the folder a process ran in for a moment after it was killed, so a refusal is
 * tried again for ten seconds; rmSync's own `maxRetries` does not wait on every Node version.
 */
async function removeDir(dir) {
  const end = Date.now() + 10_000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(err.code) || Date.now() > end) throw err;
    }
    await sleep(100);
  }
}

/** A fresh git repository with one commit on `main`, removed when the test ends. */
export function tempRepo(t, name = 'repo') {
  // .native expands Windows 8.3 names (RUNNER~1), so paths compare equal to what git reports.
  const parent = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'slipway-')));
  t.after(() => removeDir(parent));
  const repo = path.join(parent, name);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Slipway test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'root');
  return repo;
}

/**
 * A stand-in for `claude` that does what `plan` says (fixtures/claude.mjs): { env, dir, seen }, `env` to start it with,
 * `dir` a folder of its own, and `seen()` how it was started: its arguments, prompt, folder and environment.
 */
export function fakeClaude(t, plan) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'slipway-claude-')));
  t.after(() => removeDir(dir));
  const out = path.join(dir, 'seen.json');
  const file = path.join(dir, 'plan.json');
  writeFileSync(file, JSON.stringify({ ...plan, out }));
  const env = { ...process.env, SLIPWAY_CLAUDE: path.join(PLUGIN_ROOT, 'scripts', 'fixtures', 'claude.mjs'), FAKE_CLAUDE: file };
  return { env, dir, seen: () => JSON.parse(readFileSync(out, 'utf8')) };
}

/** Run bin/slipway through node, as the Bash tool's PATH entry would. */
export function slipway(cwd, args, { env = {}, input } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
