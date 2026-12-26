// Stands in for `gh` in the runner's tests, keeping what it was told in the folder FAKE_GH names. Its runs start late and
// are red until the lane has a fix; with a file `fail` there, holding a number, that many readings of the pull requests fail.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const [a, b, ...args] = process.argv.slice(2);
const at = (f) => path.join(process.env.FAKE_GH, f);
const has = (flag) => args[args.indexOf(flag) + 1];
const text = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const file = (name, branch) => at(`${name}-${branch.replace(/\W/g, '-')}`);
const say = (value) => console.log(JSON.stringify(value));

if (a === 'pr' && b === 'list') {
  const fails = Number(text(at('fail')));
  if (fails > 0) {
    writeFileSync(at('fail'), String(fails - 1));
    console.error('HTTP 502');
    process.exit(1);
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
  say({ number: 1, state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', url: `https://forge/pr/${args[0]}` });
} else if (a === 'run' && b === 'list') {
  const sha = has('--commit');
  const n = text(at(`run-${sha}`)).length;
  appendFileSync(at(`run-${sha}`), '.');
  const fixed = execFileSync('git', ['log', '--format=%s', sha], { encoding: 'utf8' }).includes(' auto ');
  const run = (status, conclusion) => [{ headSha: sha, status, conclusion, url: 'https://forge/run/1', databaseId: 1 }];
  say(n === 0 ? [] : n === 1 ? run('in_progress', null) : run('completed', fixed ? 'success' : 'failure'));
} else if (a === 'run' && b === 'view') console.log('the failing log');
