// Stands in for `gh` in the runner's tests, keeping what it was told in the folder FAKE_GH names. Its runs start late and
// are red until the lane has a fix, or with a file `ci` there, but on a commit whose subject that pattern matches; with a
// file `fail`, holding a number, that many readings of the pull requests fail; `refuse` refuses every merge, and
// `kill-merge` ends the runner once, as soon as a pull request has merged.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const [a, b, ...args] = process.argv.slice(2);
const at = (f) => path.join(process.env.FAKE_GH, f);
const has = (flag) => args[args.indexOf(flag) + 1];
const text = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const file = (name, branch) => at(`${name}-${branch.replace(/\W/g, '-')}`);
const say = (value) => console.log(JSON.stringify(value));
const git = (...list) => execFileSync('git', list, { encoding: 'utf8' }).trim();
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (a === 'pr' && b === 'list') {
  const fails = Number(text(at('fail')));
  if (fails > 0) {
    writeFileSync(at('fail'), String(fails - 1));
    fail('HTTP 502');
  }
  say(existsSync(file('pr', has('--head'))) ? [{ url: `https://forge/pr/${has('--head')}` }] : []);
} else if (a === 'pr' && b === 'create') {
  writeFileSync(file('pr', has('--head')), '');
  console.log(`https://forge/pr/${has('--head')}`);
} else if (a === 'pr' && b === 'comment') {
  appendFileSync(file('comments', args[0]), `${JSON.stringify({ body: readFileSync(has('--body-file'), 'utf8'), viewerDidAuthor: true })}\n`);
} else if (a === 'pr' && b === 'view' && has('--json') === 'comments') {
  say({ comments: text(file('comments', args[0])).split('\n').filter(Boolean).map((l) => JSON.parse(l)) });
} else if (a === 'pr' && b === 'view') {
  const merged = text(file('merged', args[0]));
  say({ number: 1, state: 'OPEN', isDraft: !existsSync(file('ready', args[0])), mergeable: 'MERGEABLE', mergeCommit: null, url: `https://forge/pr/${args[0]}`, ...(merged && JSON.parse(merged)) });
} else if (a === 'pr' && b === 'ready') {
  writeFileSync(file('ready', args[0]), '');
} else if (a === 'pr' && b === 'merge') {
  const [branch] = args;
  const head = git('ls-remote', 'origin', `refs/heads/${branch}`).split(/\s/)[0];
  if (existsSync(at('refuse'))) fail('the base branch policy prohibits the merge');
  if (!existsSync(file('ready', branch))) fail('Pull Request is still a draft');
  if (has('--match-head-commit') !== head) fail('Head branch was modified. Review and try the merge again.');
  git('fetch', '-q', 'origin');
  const parents = args.includes('--squash') ? [] : ['-p', head];
  const oid = git('commit-tree', `${head}^{tree}`, '-p', 'refs/remotes/origin/main', ...parents, '-m', `Merge pull request #1 from ${branch}`);
  git('push', '-q', 'origin', `${oid}:refs/heads/main`);
  writeFileSync(file('merged', branch), JSON.stringify({ state: 'MERGED', headRefOid: head, mergeCommit: { oid } }));
  if (existsSync(at('kill-merge'))) {
    rmSync(at('kill-merge'));
    process.kill(JSON.parse(readFileSync(path.join(path.resolve(git('rev-parse', '--git-common-dir')), 'slipway', 'auto.lock'), 'utf8')).pid, 'SIGKILL');
  }
} else if (a === 'release' && b === 'view') {
  if (!existsSync(file('release', args[0]))) fail('release not found');
  say({ url: `https://forge/release/${args[0]}` });
} else if (a === 'release' && b === 'create') {
  writeFileSync(file('release', args[0]), JSON.stringify({ args, notes: args.includes('--notes-file') ? readFileSync(has('--notes-file'), 'utf8') : null }));
} else if (a === 'run' && b === 'list') {
  const sha = has('--commit');
  const n = text(at(`run-${sha}`)).length;
  appendFileSync(at(`run-${sha}`), '.');
  const green = text(at('ci'));
  const fixed = green ? new RegExp(green).test(git('log', '-1', '--format=%s', sha)) : git('log', '--format=%s', sha).includes(' auto ');
  const run = (status, conclusion) => [{ headSha: sha, status, conclusion, url: 'https://forge/run/1', databaseId: 1 }];
  say(n === 0 ? [] : n === 1 ? run('in_progress', null) : run('completed', fixed ? 'success' : 'failure'));
} else if (a === 'run' && b === 'view') console.log('the failing log');
