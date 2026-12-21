import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN_ROOT, git, slipway, tempRepo } from './testing.mjs';
import { digestFiles, loadConfig } from './config.mjs';
import { renderDigests } from './digest.mjs';
import { gitCalls, readPush, splitCommand } from './guard.mjs';

const entry = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'hooks/hooks.json'), 'utf8')).hooks.PreToolUse?.[0];
const hook = entry?.hooks[0];

/** Run the hook as Claude Code would: exec form, the plugin root substituted, the tool call on stdin. */
const run = (cwd, tool_name, tool_input, raw) =>
  spawnSync(
    hook.command === 'node' ? process.execPath : hook.command,
    hook.args.map((a) => a.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT)),
    {
      input: raw ?? JSON.stringify({ cwd, hook_event_name: 'PreToolUse', tool_name, tool_input }),
      encoding: 'utf8',
      cwd: path.parse(cwd).root,
    },
  );

/** The reason a call is refused, or null when the hook lets it through; the hook always exits 0. */
const refusal = (r) => {
  assert.equal(r.status, 0, r.stderr);
  if (r.stdout === '') return null;
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason;
};
const bash = (cwd, command) => refusal(run(cwd, 'Bash', { command }));
const ps = (cwd, command) => refusal(run(cwd, 'PowerShell', { command }));

/** A Slipway repository on main, with a plan naming a branch the lane.branch pattern does not match. */
function slipwayRepo(t) {
  const repo = tempRepo(t);
  assert.equal(slipway(repo, ['init', '--check', 'x']).code, 0);
  writeFileSync(path.join(repo, 'docs/plan/D2.md'), '# D2. Thread\n\n- Status: in progress\n- Branch: `claude/thread-abc`\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'adopt Slipway');
  return repo;
}

test('hooks.json runs the guard in exec form for Bash, PowerShell, Edit and Write', () => {
  assert.ok(entry, 'hooks.json has a PreToolUse entry');
  assert.deepEqual(entry.matcher.split('|').sort(), ['Bash', 'Edit', 'PowerShell', 'Write']);
  assert.equal(hook.type, 'command');
  assert.equal(hook.command, 'node');
  assert.deepEqual(hook.args, ['${CLAUDE_PLUGIN_ROOT}/scripts/guard.mjs']);
});

test('guard refuses a force-push of a lane branch', (t) => {
  const repo = slipwayRepo(t);
  for (const command of [
    'git push -f origin lane/D1',
    'git push --force origin lane/D1',
    'git push --force-with-lease origin lane/D1',
    'git push --force-with-lease=lane/D1:abc origin lane/D1',
    'git push origin +lane/D1',
    'git push -uf origin HEAD:refs/heads/lane/D1',
    'git push origin main +claude/thread-abc',
    'git status && git push -f origin claude/thread-abc',
  ]) {
    const reason = bash(repo, command);
    assert.match(reason ?? '', /never force-pushed/, command);
    assert.match(reason, /Push without forcing/, command);
  }
  // On the lane branch, a forcing push with no refspec, or of HEAD, pushes that branch; and -C names the checkout.
  git(repo, 'checkout', '-q', '-b', 'lane/D3');
  assert.match(bash(repo, 'git push --force') ?? '', /lane branch lane\/D3/);
  assert.match(bash(repo, 'git push -f origin HEAD') ?? '', /lane branch lane\/D3/);
  assert.match(bash(path.dirname(repo), `git -C ${path.basename(repo)} push -f`) ?? '', /lane branch lane\/D3/);
  // --mirror force-updates every branch without -f, and so does a forced wildcard refspec.
  assert.match(bash(repo, 'git push --mirror origin') ?? '', /lane branch lane\/D3/);
  assert.match(bash(repo, "git push origin '+refs/heads/*:refs/heads/*'") ?? '', /lane branch lane\/D3/);
  assert.match(bash(repo, 'git push -f origin refs/heads/lane/*:refs/heads/lane/*') ?? '', /lane branch lane\/D3/);
  // A switch earlier in the command moves the branch the push forces.
  git(repo, 'checkout', '-q', 'main');
  assert.match(bash(repo, 'git switch lane/D3 && git push --force') ?? '', /lane branch lane\/D3/);
  // A branch named only by the plan on its own ref, as seen from a checkout that lacks the plan.
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-q', '-b', 'claude/other-xyz');
  writeFileSync(path.join(repo, 'docs/plan/D5.md'), '# D5. Other\n\n- Status: in progress\n- Branch: `claude/other-xyz`\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'plan D5');
  git(repo, 'checkout', '-q', 'main');
  assert.match(bash(repo, 'git push origin +claude/other-xyz') ?? '', /lane branch claude\/other-xyz/);
});

test('guard lets a force-push of a branch that is not a lane\'s through', (t) => {
  const repo = slipwayRepo(t);
  for (const command of [
    'git push -f origin feature/x',
    'git push origin +feature/x lane/D1',
    'git push origin lane/D1',
    'git push -u origin claude/thread-abc',
    'git push --force-if-includes origin lane/D1',
    'git push -o ci.skip origin lane/D1',
    'git fetch -f origin lane/D1',
    'echo git push -f origin lane/D1',
  ]) {
    assert.equal(bash(repo, command), null, command);
  }
  git(repo, 'checkout', '-q', '-b', 'feature/y');
  assert.equal(bash(repo, 'git push --force'), null);
  git(repo, 'branch', 'lane/D1');
  assert.equal(bash(repo, "git push origin '+refs/heads/feature/*:refs/heads/feature/*'"), null);
  assert.equal(bash(repo, 'git push --all origin'), null);
  assert.equal(bash(repo, 'git switch lane/D1 && git switch feature/y && git push -f'), null);
});

test('guard refuses a git commit on the default branch', (t) => {
  const repo = slipwayRepo(t);
  const outside = path.dirname(repo);
  for (const [cwd, command] of [
    [repo, 'git commit -m "x"'],
    [repo, 'git -c core.editor=true commit --amend --no-edit'],
    [outside, `git -C ${path.basename(repo)} commit -m x`],
    [outside, `cd ${path.basename(repo)} && git commit -m x`],
    [repo, 'git add -A; git commit -F msg.txt > out.txt 2>&1'],
  ]) {
    const reason = bash(cwd, command);
    assert.match(reason ?? '', /default branch main/, command);
    assert.match(reason, /Commit on the lane's branch instead/, command);
  }
  assert.equal(bash(repo, 'git status'), null);
  assert.equal(bash(repo, 'git merge --ff-only origin/main'), null);
  // A switch or checkout earlier in the command moves the branch the commit lands on, as scope and plan start.
  for (const command of [
    'git switch -c claude/x --no-track main && git commit -m x',
    'git checkout -b lane/D9 && git commit -m x',
    'git switch --detach && git commit -m x',
    'git checkout main~0 && git commit -m x',
  ]) {
    assert.equal(bash(repo, command), null, command);
  }
  assert.match(bash(repo, 'git checkout -- README.md && git commit -m x') ?? '', /default branch main/);
  git(repo, 'checkout', '-q', '-b', 'lane/D1');
  assert.equal(bash(repo, 'git commit -m x'), null);
  for (const command of ['git switch main && git commit -m x', 'git checkout main; git commit -m x', `git -C "${repo}" checkout main && cd "${repo}" && git commit -m x`]) {
    assert.match(bash(repo, command) ?? '', /default branch main/, command);
  }
  assert.equal(bash(repo, 'git switch - && git commit -m x'), null);
  git(repo, 'checkout', '-q', '--detach');
  assert.equal(bash(repo, 'git commit -m x'), null);
});

test('guard refuses an Edit or Write to a file slipway digest writes', (t) => {
  const repo = slipwayRepo(t);
  const file = path.join(repo, 'slipway.config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.areas = { api: { paths: ['api/**'] } };
  writeFileSync(file, JSON.stringify(config, null, 2));
  // The list the guard reads is the list slipway digest writes.
  const loaded = loadConfig(repo);
  const template = readFileSync(path.join(PLUGIN_ROOT, 'templates/digest.md'), 'utf8');
  const written = Object.values(renderDigests(repo, loaded, template).digests).map((d) => d.file);
  assert.deepEqual(digestFiles(loaded).sort(), written.sort());
  for (const [tool, file_path] of [
    ['Edit', path.join(repo, 'docs/rules/general.md')],
    ['Write', path.join(repo, 'docs', 'rules', 'api.md')],
    ['Write', path.join(repo, '.claude/rules/slipway-api.md')],
    ['Edit', 'docs/rules/general.md'],
  ]) {
    const reason = refusal(run(repo, tool, { file_path, old_string: 'a', new_string: 'b', content: 'x' }));
    assert.match(reason ?? '', /generated by slipway digest/, `${tool} ${file_path}`);
    assert.match(reason, /Change the record's ## Rules instead, then run slipway digest/);
  }
  // A repository reached through a link, as macOS's /var is /private/var: git names the root with the link resolved.
  const link = path.join(path.dirname(repo), 'linked');
  symlinkSync(repo, link, process.platform === 'win32' ? 'junction' : 'dir');
  for (const cwd of [repo, link]) {
    const reason = refusal(run(cwd, 'Edit', { file_path: path.join(link, 'docs/rules/general.md'), old_string: 'a', new_string: 'b' }));
    assert.match(reason ?? '', /generated by slipway digest/, cwd);
  }
  for (const file_path of [path.join(repo, 'docs/adr/0001-the-process.md'), path.join(repo, 'docs/rules/README.md'), path.join(repo, 'new/folder/file.md'), path.join(repo, '.claude/rules/slipway.md')]) {
    assert.equal(refusal(run(repo, 'Write', { file_path, content: 'x' })), null, file_path);
  }
});

test('guard reads PowerShell commands as it reads Bash ones', (t) => {
  const repo = slipwayRepo(t);
  const outside = path.dirname(repo);
  assert.match(ps(repo, 'git push --force origin lane/D1; Write-Output done') ?? '', /never force-pushed/);
  assert.match(ps(repo, '& git.exe push origin "+lane/D1"') ?? '', /never force-pushed/);
  assert.match(ps(outside, `git -C '${repo}' commit -m "a ` + '`"quoted`"' + ` message"`) ?? '', /default branch main/);
  assert.match(ps(outside, `Set-Location -Path '${repo}'\ngit commit -m x`) ?? '', /default branch main/);
  assert.equal(ps(repo, 'git push origin lane/D1 | Out-Null'), null);
  // A path with backslashes is a path in PowerShell, and in a Bash double-quoted string.
  assert.deepEqual(gitCalls('git -C "C:\\work\\repo" commit', 'PowerShell', 'C:\\')[0].args, []);
  assert.deepEqual(splitCommand('git -C "C:\\work\\repo" commit', 'Bash'), [['git', '-C', 'C:\\work\\repo', 'commit']]);
  assert.deepEqual(splitCommand("git commit -m 'a; b' && git push `\n -f", 'PowerShell'), [['git', 'commit', '-m', 'a; b'], ['git', 'push', '-f']]);
  assert.deepEqual(splitCommand('git commit -m "a \\"b\\"" # git push -f', 'Bash'), [['git', 'commit', '-m', 'a "b"']]);
  assert.deepEqual(readPush(['-f', 'origin']), { force: true, all: false, refspecs: [] });
  assert.deepEqual(readPush(['--mirror', 'origin']), { force: true, all: true, refspecs: [] });
  assert.deepEqual(readPush(['origin', '+a:refs/heads/b', 'HEAD']), {
    force: false,
    all: false,
    refspecs: [
      { src: 'a', dst: 'refs/heads/b', plus: true },
      { src: 'HEAD', dst: null, plus: false },
    ],
  });
});

test('guard prints nothing outside a Slipway repository', (t) => {
  const repo = tempRepo(t);
  let r = run(repo, 'Bash', { command: 'git commit -m x' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  r = run(repo, 'Bash', { command: 'git push -f origin lane/D1' });
  assert.equal(r.stdout, '');
  mkdirSync(path.join(repo, 'docs/rules'), { recursive: true });
  r = run(repo, 'Write', { file_path: path.join(repo, 'docs/rules/general.md'), content: 'x' });
  assert.equal(r.stdout, '');
  // A broken config, input that is not JSON, and a tool it does not read: nothing, and the call goes on.
  writeFileSync(path.join(repo, 'slipway.config.json'), '{ broken');
  r = run(repo, 'Bash', { command: 'git commit -m x' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  r = run(repo, null, null, 'not json');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  r = run(repo, 'Read', { file_path: path.join(repo, 'docs/rules/general.md') });
  assert.equal(r.stdout, '');
});
