import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PLUGIN_ROOT, git, slipway, tempRepo } from './testing.mjs';
import { digestFiles, loadConfig } from './config.mjs';
import { renderDigests } from './digest.mjs';
import { gitCalls, guard, readCommand, readPush, splitCommand } from './guard.mjs';

const entry = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'hooks/hooks.json'), 'utf8')).hooks.PreToolUse?.[0];
const hook = entry?.hooks[0];

/** Run the hook as Claude Code would: exec form, the plugin root substituted, the tool call on stdin. */
const run = (cwd, tool_name, tool_input, raw, agent_type, from = path.parse(cwd).root) =>
  spawnSync(
    hook.command === 'node' ? process.execPath : hook.command,
    hook.args.map((a) => a.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN_ROOT)),
    {
      input: raw ?? JSON.stringify({ cwd, hook_event_name: 'PreToolUse', tool_name, tool_input, agent_type }),
      encoding: 'utf8',
      cwd: from,
    },
  );

/** The reason a call is refused, or null when the hook lets it through; the hook exits 0 either way. */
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
/** The same answer without a process of its own, for the long tables. */
const ask = (cwd, command, { tool = 'Bash', agent } = {}) => guard({ cwd, tool_name: tool, tool_input: { command }, ...(agent && { agent_type: agent }) });

/** A Slipway repository on main, with a plan naming a branch the lane.branch pattern does not match. */
function slipwayRepo(t, forge = 'github') {
  const repo = tempRepo(t);
  assert.equal(slipway(repo, ['init', '--check', 'x', '--forge', forge]).code, 0);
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

test('hooks.json blocks when the guard fails, after ten seconds at most', () => {
  assert.equal(hook.onFailure, 'block');
  assert.equal(hook.timeout, 10);
  // One handler, with no filter: the read-only agents' limits need every shell call.
  assert.equal(entry.hooks.length, 1);
  assert.equal(hook.if, undefined);
});

test('guard exits non-zero on its own error inside a Slipway repository', (t) => {
  const repo = slipwayRepo(t);
  // A folder where a plan should be: reading the plans to know a lane branch fails.
  mkdirSync(path.join(repo, 'docs/plan/D9.md'));
  const r = run(repo, 'Bash', { command: 'git push -f origin feature/x' });
  assert.ok(r.status !== 0 && r.status !== null, `status ${r.status}`);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /Slipway's guard failed, so this call is blocked/);
  // What needs no plan is still answered.
  assert.equal(bash(repo, 'git status'), null);
  // Input that is not JSON, with the hook's own folder inside the repository.
  const broken = run(repo, null, null, 'not json', undefined, repo);
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout, '');
  assert.match(broken.stderr, /so this call is blocked/);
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
    'git push --force-w origin lane/D1',
    'git push --force-with-l=lane/D1:abc origin lane/D1',
    'git push --push-opt x -f origin lane/D1',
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
  assert.match(ask(repo, 'git push --mir origin') ?? '', /lane branch lane\/D3/);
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
    'git push --force-if origin lane/D1',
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
  const none = { force: false, all: false, tags: false, del: false, dryRun: false, refspecs: [] };
  assert.deepEqual(readPush(['-f', 'origin']), { ...none, force: true });
  assert.deepEqual(readPush(['--mirror', 'origin']), { ...none, force: true, all: true });
  assert.deepEqual(readPush(['-uo', 'fd', 'origin']), none, "-o's value is no flag");
  assert.deepEqual(readPush(['origin', '+a:refs/heads/b', 'HEAD']), {
    ...none,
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

test('guard refuses a cherry-pick, revert, am, merge or pull that can commit on the default branch', (t) => {
  const repo = slipwayRepo(t);
  git(repo, 'branch', 'lane/D1');
  assert.match(bash(repo, 'git merge lane/D1') ?? '', /refuses this merge: .* default branch main.*git merge --ff-only goes through, from main as a remote has it \(origin\/main\)/);
  assert.match(ps(repo, 'git pull') ?? '', /refuses this pull: .* default branch main/);
  for (const command of [
    'git cherry-pick abc123',
    'git cherry-pick -x abc123',
    'git cherry-pick --continue',
    'git cherry-pick --skip',
    'git revert --no-edit HEAD',
    'git am 0001-x.patch',
    'git am < 0001-x.patch',
    'git merge',
    'git merge --no-ff lane/D1',
    'git merge --ff-only --no-ff lane/D1',
    'git merge --continue',
    'git merge -m "--ff-only" lane/D1',
    'git merge --mess --abort lane/D1',
    'git merge --ff-only --no-f origin/main',
    // A fast-forward takes the branch there as a commit does.
    'git merge --ff-only lane/D1',
    'git merge --ff-only origin/lane/D1',
    'git merge --ff-only origin/main lane/D1',
    'git merge --ff-only lane/D1@{u}',
    'git merge --ff-only FETCH_HEAD',
    'git pull --ff-only origin lane/D1',
    'git pull --ff-only . lane/D1',
    'git merge --no-commit lane/D1',
    'git merge --no-commit --ff lane/D1',
    'git merge --no-commit --ff-only lane/D1',
    'git pull origin main',
    'git pull --rebase',
    'git pull --no-commit',
    'git -c pull.ff=only pull',
    'git fetch origin && git merge origin/main',
    'if git fetch; then git merge origin/main; fi',
    'timeout 60 git pull',
    'GIT_EDITOR=true git revert HEAD',
    'git switch lane/D1; git switch main; git merge lane/D1',
    `git --git-dir="${repo}/.git" merge lane/D1`,
  ]) {
    assert.match(ask(repo, command) ?? '', /default branch main/, command);
  }
  // From outside, by --git-dir or GIT_DIR.
  const outside = path.dirname(repo);
  for (const command of [`git --git-dir="${repo}/.git" --work-tree="${repo}" revert HEAD`, `GIT_DIR="${repo}/.git" git revert HEAD`]) {
    assert.match(ask(outside, command) ?? '', /default branch main/, command);
  }
  // On any other branch each goes through.
  git(repo, 'checkout', '-q', 'lane/D1');
  for (const command of ['git merge origin/main', 'git cherry-pick abc123', 'git revert HEAD', 'git pull', 'git am x.patch']) assert.equal(ask(repo, command), null, command);
  assert.match(ask(repo, `git worktree add ../main-tree main; git switch main && git cherry-pick lane/D1`) ?? '', /default branch main/);
});

test('guard lets a fast-forward and an --abort through on the default branch', (t) => {
  const repo = slipwayRepo(t);
  git(repo, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
  git(repo, 'remote', 'add', 'team/fork', 'https://example.invalid/f.git');
  assert.equal(bash(repo, 'git merge --ff-only origin/main'), null);
  for (const command of [
    'git pull --ff-only',
    'git pull --ff-only origin',
    'git pull --ff-only origin main',
    'git pull -q --ff-only --depth 1 origin refs/heads/main',
    'git fetch origin && git merge --ff-only origin/main && git push origin lane/D1',
    'git merge --ff-only',
    'git merge --ff-only @{u}',
    'git merge --ff-only main@{upstream}',
    'git merge --ff-only refs/remotes/origin/main',
    'git merge --ff-only team/fork/main',
    'git merge --no-ff --ff-only origin/main',
    'git merge --no-commit --no-ff lane/D1',
    'git merge --no-commit --squash lane/D1',
    'git merge --abort',
    'git merge --quit',
    'git cherry-pick --abort',
    'git cherry-pick --quit',
    'git revert --abort',
    'git am --abort',
    'git am --show-current-patch=diff',
    // None of these creates a commit, and the commit after them is refused.
    'git cherry-pick -n abc123',
    'git cherry-pick -xn abc123',
    'git revert --no-commit HEAD',
    'git merge --squash lane/D1',
    'git merge-base main lane/D1',
    'git merge-tree main lane/D1',
    'git log --merges',
    'git switch -c lane/D1 && git merge origin/main',
  ]) {
    assert.equal(ask(repo, command), null, command);
  }
  assert.match(ask(repo, 'git merge --squash lane/D1 && git commit -m x') ?? '', /refuses this commit/);
});

test('guard refuses a push to the default branch', (t) => {
  const repo = slipwayRepo(t);
  for (const b of ['lane/D1', 'main-fix', 'feature/main']) git(repo, 'branch', b);
  const refused = [
    'git push origin main',
    'git push origin main:main',
    'git push origin lane/D1:main',
    'git push origin HEAD:main',
    'git push origin HEAD:refs/heads/main',
    'git push origin heads/main',
    'git push origin +feature/x:main',
    'git push -f origin main',
    'git push -u origin main',
    'git push -o ci.skip origin lane/D1 main',
    'git push origin :main',
    'git push origin --delete main',
    'git push -d origin main',
    'git push --all',
    'git push --all origin',
    'git push --al origin',
    'git push --bra origin',
    'git push origin --del main',
    'git push --branches origin',
    'git push origin :',
    "git push origin 'refs/heads/*:refs/heads/*'",
    "git push origin 'refs/heads/*'",
    'git push https://example.invalid/r.git lane/D1:main',
    'git -c push.default=current -C . push origin main',
    'git add -A && git push origin main 2>&1 | tail -5',
    'cat > note.txt <<EOF\nhello\nEOF\ngit push origin main',
    'echo $((1<<2))\ngit push origin main',
  ];
  const onlyThere = ['git push', 'git push origin', 'git push -u origin HEAD', 'git push origin @', 'git push --follow-tags', 'git push && git status'];
  assert.match(bash(repo, 'git push origin lane/D1:main') ?? '', /reaches the default branch main.*git push origin <lane branch>/);
  assert.match(ps(repo, 'git push origin "HEAD:main"') ?? '', /reaches the default branch main/);
  for (const command of [...refused, ...onlyThere, 'git push --mirror']) assert.match(ask(repo, command) ?? '', /reaches the default branch main|never force-pushed/, command);
  git(repo, 'checkout', '-q', 'lane/D1');
  for (const command of refused) assert.match(ask(repo, command) ?? '', /reaches the default branch main/, command);
  for (const command of [
    ...onlyThere,
    'git push origin lane/D1',
    'git push origin main:lane/D1',
    'git push origin main-fix',
    'git push origin feature/main',
    'git push origin HEAD:refs/heads/main-fix',
    'git push origin --delete lane/D1',
    'git push origin :lane/D1',
    "git push origin 'refs/heads/lane/*:refs/heads/lane/*'",
    'git push --dry-run origin main',
    'git push -n origin main',
    'git log origin/main..main',
    'git commit -m "git push origin main"',
    "cat > /tmp/note.txt <<'EOF'\nNever run\ngit push origin main\nEOF",
    'git switch - && git push',
  ]) {
    assert.equal(ask(repo, command), null, command);
  }
  assert.equal(ask(repo, "$note = @'\nit's never\ngit push origin main\n'@\nWrite-Output $note", { tool: 'PowerShell' }), null);
  // A tag goes through from anywhere, one that shares the default branch's name included.
  for (const branch of ['lane/D1', 'main']) {
    git(repo, 'checkout', '-q', branch);
    for (const command of ['git push origin v0.6.0', 'git push --tags', 'git push origin --tags', 'git push origin tag v0.6.0', 'git push origin refs/tags/main']) {
      assert.equal(ask(repo, command), null, `${command} on ${branch}`);
    }
  }
  assert.equal(ask(repo, 'git switch lane/D1 && git push'), null);
  // A lane branch whose upstream is the default branch, with push.default=upstream: a bare push reaches it.
  const origin = path.join(path.dirname(repo), 'origin.git');
  git(repo, 'clone', '-q', '--bare', repo, origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'checkout', '-q', '-b', 'lane/D7', '--track', 'origin/main');
  assert.equal(ask(repo, 'git push'), null, 'push.default=simple: git refuses it itself');
  git(repo, 'config', 'push.default', 'upstream');
  assert.match(ask(repo, 'git push') ?? '', /reaches the default branch main/);
  git(repo, 'config', 'push.default', 'matching');
  assert.match(ask(repo, 'git push') ?? '', /reaches the default branch main/);
});

test("guard lets the ship's local merge and push through under forge none", (t) => {
  const repo = slipwayRepo(t, 'none');
  git(repo, 'branch', 'lane/D1');
  assert.equal(bash(repo, 'git merge --no-ff lane/D1'), null);
  for (const command of [
    'git merge --no-ff -m "Merge branch lane/D1" lane/D1',
    'git merge --no-ff claude/thread-abc',
    'git merge --no-ff lane/D1 && git push origin main',
    'git push',
    'git push origin HEAD',
    'git push origin main:main',
  ]) {
    assert.equal(ask(repo, command), null, command);
  }
  for (const command of ['git merge lane/D1', 'git merge --ff-only lane/D1 && git push origin main', 'git merge --no-ff feature/x', 'git merge --no-ff lane/D1 feature/x', 'git pull', 'git cherry-pick lane/D1', 'git commit -m x']) {
    assert.match(ask(repo, command) ?? '', /default branch main/, command);
  }
  for (const command of ['git push origin lane/D1:main', 'git push -f origin main', 'git push origin +main', 'git push origin --delete main', 'git push origin :main']) {
    assert.match(ask(repo, command) ?? '', /reaches the default branch main/, command);
  }
  // With a forge, the forge merges.
  const forge = slipwayRepo(t);
  assert.match(ask(forge, 'git merge --no-ff lane/D1') ?? '', /default branch main/);
});

const REVIEWERS = ['slipway:code-reviewer', 'slipway:adr-reviewer', 'slipway:security-reviewer'];
const GATE = 'slipway:gate-runner';

test('guard holds each read-only agent to its commands', (t) => {
  const repo = slipwayRepo(t);
  git(repo, 'checkout', '-q', '-b', 'lane/D1');
  // Through the hook itself, with the agent's type in its input.
  assert.equal(refusal(run(repo, 'Bash', { command: 'git show HEAD' }, undefined, REVIEWERS[0])), null);
  const reason = refusal(run(repo, 'Bash', { command: 'git commit -m x' }, undefined, REVIEWERS[0]));
  assert.match(reason ?? '', /slipway:code-reviewer runs only its listed commands.*Allowed: git show, git diff, git log and git status/);
  assert.match(refusal(run(repo, 'Bash', { command: 'npm test' }, undefined, GATE)) ?? '', /Allowed: slipway run <name> and git status/);
  const reads = [
    'git show --stat --format=%B abc123',
    'git show HEAD~1:scripts/guard.mjs',
    'git diff abc123..HEAD -- scripts',
    "git diff 'HEAD^{tree}' HEAD@{1}",
    'git diff HEAD^{tree} HEAD@{2}..HEAD@{1}',
    "git log -S'$x' --grep='a `b` {c,d}'",
    'git log --grep="{a,b} it\'s" -- scripts/*.mjs',
    'git show HEAD\r\ngit status',
    'git diff --text --exit-code HEAD',
    'git log --show-notes --format=%h',
    'git --no-pager log --oneline -5',
    `git -C "${repo}" diff --output-indicator-new=x`,
    'git log -S"a > b" --grep="x; rm y"',
    'git show abc123 && git diff HEAD',
  ];
  const escapes = [
    'git commit -m x',
    'git checkout -- .',
    'git -c diff.external=evil diff',
    'GIT_EXTERNAL_DIFF=evil git diff',
    'git show --output=x HEAD',
    'git diff --outp x',
    'git show --outpu{t=x,t=y}',
    'git show | tee x',
    'git show; rm -rf .',
    'git show & rm x',
    'git show\nrm x',
    'git show "$(rm x)"',
    'git show `rm x`',
    'git show <(rm x)',
    'git show ${ rm x; }',
    "git show $'\\'' ; rm x #'",
    'bash -c "git show"',
    'env git show',
    '/tmp/git show',
    'cd /tmp && git show',
    'rm x # git show',
    'sed -i s/a/b/ README.md',
    'git',
    'node -e 1',
    // What the shell fills in or reads its own way, once this has judged the word.
    "git log ${x:='$(touch p)'} ${x@P}",
    'git log $nope--output=f',
    "git log $'\\x2d\\x2doutput=f'",
    'git log $"--output=f"',
    'git log "$OPT"',
    'git log -{-output=f,p}',
    'git log ""{--output=f,HEAD}',
    'git log {--output=f,HEAD}',
    'git log HEAD@{1,2}',
    'git log HEAD{1..3}',
    'git show ${IFS:+--output=/tmp/x} HEAD',
    'git show $OPT',
    'git log "--out\\\nput=f"',
    'git log x\r#; touch p',
    'git log \\\r\ntouch p',
    'git log x\x0by',
    'git log >&1name',
    // Options that run a program the config names.
    'git diff --ext-diff',
    'git diff --ext',
    'git show --textconv',
    'git show --textc HEAD',
    'git log --show-signature',
    'git log --show-sig',
    'git log --format=%G?',
  ];
  for (const agent of REVIEWERS) {
    for (const command of [...reads, 'git status']) assert.equal(ask(repo, command, { agent }), null, `${agent}: ${command}`);
    for (const command of [...escapes, 'slipway run check']) assert.match(ask(repo, command, { agent }) ?? '', /runs only its listed commands|writes no file/, `${agent}: ${command}`);
  }
  for (const command of ['slipway run gate', 'slipway run step-check --base main', 'SLIPWAY_LOCK_TIMEOUT=60 slipway run gate', 'git status --short']) {
    assert.equal(ask(repo, command, { agent: GATE }), null, command);
  }
  for (const command of [...escapes, "slipway run check ${x:='$(touch p)'} ${x@P}", 'slipway run check $X', 'git show HEAD', 'slipway ledger set D1 shipped', 'slipway run', 'PATH=. slipway run gate', 'slipway run gate | tail -5', 'slipway run gate; slipway digest']) {
    assert.match(ask(repo, command, { agent: GATE }) ?? '', /runs only its listed commands|writes no file/, command);
  }
  assert.match(ask(repo, 'git show <# x #> ; Remove-Item x', { tool: 'PowerShell', agent: REVIEWERS[0] }) ?? '', /listed commands/);
  for (const command of [
    'git log\rRemove-Item x',
    "git log '\u2019; Remove-Item x; \u2019'",
    "git log --% '\nRemove-Item x #'",
    'git log HEAD --% --output=f',
    'git log HEAD\u00a0--output=f',
    'git log `\n --output=f',
    '$env:SLIPWAY_LOCK_TIMEOUT=60; git log',
  ]) {
    assert.match(ask(repo, command, { tool: 'PowerShell', agent: REVIEWERS[0] }) ?? '', /runs only its listed commands/, command);
  }
  for (const command of ["$env:SLIPWAY_LOCK_TIMEOUT='60'; slipway run gate", '$env:SLIPWAY_LOCK_TIMEOUT=60; slipway run gate', '$env:SLIPWAY_LOCK_TIMEOUT = 60\r\nslipway run gate']) {
    assert.equal(ask(repo, command, { tool: 'PowerShell', agent: GATE }), null, command);
  }
  for (const command of ['$env:PATH=1; slipway run gate', '$env:SLIPWAY_LOCK_TIMEOUT=$(rm x); slipway run gate', '$env:SLIPWAY_LOCK_TIMEOUT=60; slipway digest']) {
    assert.match(ask(repo, command, { tool: 'PowerShell', agent: GATE }) ?? '', /runs only its listed commands/, command);
  }
  assert.equal(ask(repo, "git show 'HEAD^{tree}'", { tool: 'PowerShell', agent: REVIEWERS[0] }), null);
  // The limit is these four agents': the builder, another plugin's reviewer and the main session keep their commands.
  for (const agent of ['slipway:step-builder', 'other:code-reviewer', 'code-reviewer', 'toString', undefined]) assert.equal(ask(repo, 'npm test > out.txt', { agent }), null, String(agent));
  // Outside a Slipway repository, nothing.
  const other = path.join(path.dirname(repo), 'other');
  mkdirSync(other);
  assert.equal(ask(other, 'npm test', { agent: REVIEWERS[0] }), null);
});

test("guard refuses a read-only agent's redirection to a file", (t) => {
  const repo = slipwayRepo(t);
  const [agent] = REVIEWERS;
  for (const command of ['git show > out.txt', 'git diff >> out.txt', 'git log 2> err.txt', 'git show >| out.txt', 'git show >& out.txt', 'git show &> out.txt', 'git show >&1name', 'git show >&2-x', '> out.txt git show', 'git show 2>&1 >out.txt', 'git show <> out.txt']) {
    assert.match(ask(repo, command, { agent }) ?? '', /writes to \S+, and slipway:code-reviewer writes no file/, command);
  }
  assert.match(ask(repo, 'slipway run gate > gate.log 2>&1', { agent: GATE }) ?? '', /writes to gate\.log/);
  for (const command of ['git show 2>&1', 'git diff 2>/dev/null', 'git log >&2', 'git log 2>&-', 'git log 2>&1; git show']) assert.equal(ask(repo, command, { agent }), null, command);
  for (const command of ['git show > out.txt', 'git show *> out.txt', 'git show 2>> out.txt']) {
    assert.match(ask(repo, command, { tool: 'PowerShell', agent }) ?? '', /writes to out\.txt/, command);
  }
  for (const command of ['git show 2>&1', 'git show *>&1', 'git show 2> $null']) assert.equal(ask(repo, command, { tool: 'PowerShell', agent }), null, command);
  assert.deepEqual(readCommand('git commit -F msg.txt > out.txt 2>&1'), { commands: [['git', 'commit', '-F', 'msg.txt']], writes: ['out.txt'], expands: false });
});

test('guard reads a command as the shell that runs it does', (t) => {
  // A lone CR is part of a word in Bash; in PowerShell it ends the line, a comment included.
  assert.deepEqual(splitCommand('git log x\r#; git push'), [['git', 'log', 'x\r#'], ['git', 'push']]);
  assert.deepEqual(splitCommand('git log # x\rgit push'), [['git', 'log']]);
  assert.deepEqual(splitCommand('git log \\\r\ngit push'), [['git', 'log', '\r'], ['git', 'push']]);
  assert.deepEqual(splitCommand('git log # x\rgit push', 'PowerShell'), [['git', 'log'], ['git', 'push']]);
  // PowerShell's typographic quotes, spaces and --%.
  assert.deepEqual(splitCommand("git log '\u2019; git push; \u2019'", 'PowerShell'), [['git', 'log', ''], ['git', 'push'], ['']]);
  assert.deepEqual(splitCommand('git commit -m \u201ca; b\u201d', 'PowerShell'), [['git', 'commit', '-m', 'a; b']]);
  assert.deepEqual(splitCommand('git commit -m "it\u2019s"', 'PowerShell'), [['git', 'commit', '-m', 'it\u2019s']]);
  assert.deepEqual(splitCommand('git\u00a0push', 'PowerShell'), [['git', 'push']]);
  assert.deepEqual(splitCommand("git log --% ' \"a b\" ; x | cat\ngit push #'", 'PowerShell'), [['git', 'log', "'", 'a b', ';', 'x'], ['cat'], ['git', 'push']]);
  assert.deepEqual(splitCommand('echo --% \u2019', 'Bash'), [['echo', '--%', '\u2019']]);
  // Substitutions, and what only looks like one.
  assert.deepEqual(splitCommand('git log "$(git show ")" # it\'s\n)" x'), [['git', 'show', ')'], ['git', 'log', '$()', 'x']]);
  assert.deepEqual(splitCommand('a "$(case x in x) b;; (y) c;; esac)" d; e').at(-2), ['a', '$()', 'd']);
  assert.deepEqual(splitCommand('a "$((1 << (2)))" "`b \\"c d\\"`"; ((x<<2)); e'), [['b', 'c d'], ['a', '$()', '$()'], ['e']]);
  assert.deepEqual(splitCommand('a "$( (b); c)"'), [['b'], ['c'], ['a', '$()']]);
  assert.deepEqual(splitCommand('a "say "$(b "$(c)")" $(d "e'), [['c'], ['b', '$()'], ['d', 'e'], ['a', 'say $() $()']]);
  assert.deepEqual(splitCommand('(cat <<A; b) <<B\n(\nA\n"\nB\nc'), [['cat'], ['b'], ['c']]);

  const repo = slipwayRepo(t);
  git(repo, 'checkout', '-q', '-b', 'lane/D5');
  const heredoc = (body, end = 'EOF\n)') => `git commit -m "$(cat <<'EOF'\n${body}\n${end}"`;
  for (const command of [
    `${heredoc('fix: a 5" gap')} && git push origin main`,
    `${heredoc("fix: it's (one")} && git push origin main`,
    `${heredoc('fix: a 5" gap', 'EOF)')} && git push origin main`,
    'echo "$(git push origin main)"',
    // A wrapper's option whose value is the next word.
    'env -u FOO git push origin main',
    'env -iu FOO A=1 git push origin main',
    'env --unset FOO git push origin main',
    'sudo -u bob git push origin main',
    'sudo -nu bob -- git push origin main',
    'timeout --signal KILL 60 git push origin main',
    'timeout --sig=KILL -k 5 60 git push origin main',
    'timeout -sKILL 60 git push origin main',
  ]) {
    assert.match(ask(repo, command) ?? '', /reaches the default branch main/, command);
  }
  for (const command of [
    heredoc('fix: 5" wide\n\ngit push origin main is refused'),
    heredoc("docs: it's ) \"\n\ngit push -f origin lane/D5"),
    `${heredoc('fix: 5" wide')} && git push origin lane/D5`,
    'env -u git push origin main',
  ]) {
    assert.equal(ask(repo, command), null, command);
  }
  assert.match(ask(repo, '# say \u2019\rgit push origin main', { tool: 'PowerShell' }) ?? '', /reaches the default branch main/);
  assert.match(ask(repo, 'git push --% origin main', { tool: 'PowerShell' }) ?? '', /reaches the default branch main/);
});

test('guard follows a cd as far as the shell does', (t) => {
  const repo = slipwayRepo(t);
  git(repo, 'remote', 'add', 'origin', 'https://example.invalid/r.git');
  git(repo, 'branch', 'lane/D5');
  const lane = path.join(path.dirname(repo), 'repo-D5');
  git(repo, 'worktree', 'add', '-q', lane, 'lane/D5');
  const out = path.dirname(repo);
  // From the lane's worktree, a step into the main checkout and back.
  for (const command of [
    '(cd ../repo && git pull --ff-only) && git merge origin/main',
    'cd ../repo && git pull --ff-only && cd - && git merge origin/main',
    'pushd ../repo && git pull --ff-only && popd && git commit -m x',
    'X=$(cd ../repo && git status); git commit -m x',
    'env -C ../repo git status && git commit -m x',
  ]) {
    assert.equal(ask(lane, command), null, command);
  }
  for (const command of ['Push-Location ../repo; git pull --ff-only; Pop-Location; git commit -m x', 'cd ../repo; git status; cd -; git commit -m x']) {
    assert.equal(ask(lane, command, { tool: 'PowerShell' }), null, command);
  }
  for (const command of [
    `(cd ${JSON.stringify(out)} && ls); git push origin main`,
    `(cd ${JSON.stringify(out)} && ls); git push -f origin lane/D5`,
    `X=$(cd ${JSON.stringify(out)} && pwd); git push origin main`,
    `X="$(cd ${JSON.stringify(out)} && pwd)"; git push origin main`,
    `X=\`cd ..\`; git push origin main`,
    '(cd ../repo && git commit -m x)',
    'cd ../repo && git commit -m x',
    'cd .. && cd - && git push origin main',
    'pushd ../repo && pushd ../repo-D5 && popd && git commit -m x',
    'pushd ../repo && pushd ../repo-D5 && pushd && git commit -m x',
    'env -C ../repo git commit -m x',
    'env --chdir=../repo git commit -m x',
  ]) {
    assert.match(ask(lane, command) ?? '', /default branch main|never force-pushed/, command);
  }
  // PowerShell's brackets are no subshell: the folder stays.
  assert.match(ask(lane, '(cd ../repo); git commit -m x', { tool: 'PowerShell' }) ?? '', /default branch main/);
});
