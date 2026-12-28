// `slipway forge <verb>`: the forge adapter, `github` through `gh` and `none` locally (docs/design.md §3.3, §4.5, §4.6).
// The verbs: pr-open, pr, comment, comments, ready, merge (the pull request), and run (the last CI run on a commit).
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { currentBranch } from './git.mjs';
import { parsePlan } from './plan.mjs';
import { mergeCommitOf } from './release.mjs';

const usage = (message) => Object.assign(new Error(message), { code: 'EUSAGE' });
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

/** `gh`, or a Node script standing in for it (SLIPWAY_GH, for tests). */
function gh(root, args) {
  const fake = process.env.SLIPWAY_GH;
  const r = fake ? spawnSync(process.execPath, [fake, ...args], { cwd: root, encoding: 'utf8' }) : spawnSync('gh', args, { cwd: root, encoding: 'utf8' });
  if (r.error?.code === 'ENOENT') throw new Error('gh is not installed; forge "github" needs the GitHub CLI, signed in (gh auth login)');
  if (r.status !== 0) throw new Error(`gh ${args[0]} ${args[1] ?? ''}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** forge none keeps a branch's step comments in the repository's common git dir, one JSON string per line. */
export const localComments = (root, branch) => {
  const common = path.resolve(root, git(root, ['rev-parse', '--git-common-dir']).stdout.trim());
  return path.join(common, 'slipway', 'comments', `${branch.replace(/[^\w.-]+/g, '-')}.jsonl`);
};

/** The comments recorded for a branch; a line cut short by a crash is skipped. */
function readLocalComments(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        return l ? [JSON.parse(l)] : [];
      } catch {
        return [];
      }
    });
}

const hasOrigin = (root) => git(root, ['remote', 'get-url', 'origin']).status === 0;

/** The commit origin has for a branch, or null. */
function remoteHead(root, branch) {
  const r = git(root, ['ls-remote', '--heads', 'origin', branch]);
  return r.status === 0 ? (r.stdout.split(/\s/)[0] || null) : null;
}

/** The worktree that has `branch` checked out, or null. */
function worktreeOn(root, branch) {
  const out = git(root, ['worktree', 'list', '--porcelain']).stdout ?? '';
  let dir = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) dir = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return dir;
  }
  return null;
}

/**
 * A lane's pull request from its plan: the title `D<n> — <title>`, and a body of the plan's goal (the prose
 * between its header lines and its first section), its step titles and the plan's path. Not its CI value, which may
 * change while the body stays (record 0009).
 */
export function prFromPlan(root, planFile) {
  const plan = parsePlan(readFileSync(planFile, 'utf8'));
  const end = plan.lines.findIndex((l) => l.startsWith('## '));
  const headerLines = new Set(Object.values(plan.headerLines));
  const h1 = plan.lines.findIndex((l) => l.startsWith('# '));
  const goal = plan.lines
    .slice(h1 + 1, end < 0 ? plan.lines.length : end)
    .filter((l, i) => !headerLines.has(h1 + 1 + i))
    .join('\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const rel = path.relative(root, path.resolve(planFile)).replaceAll('\\', '/');
  const body = [
    goal,
    '## Steps',
    plan.steps.map((s) => `${s.k}. ${s.title}`).join('\n'),
    `Plan: \`${rel}\``,
  ].filter(Boolean);
  const name = plan.n === null ? plan.title : `D${plan.n} — ${plan.title}`;
  return { title: name, body: `${body.join('\n\n')}\n` };
}

/**
 * Classify the runs on one commit: green, red, running, cancelled or none. Each workflow's newest run counts
 * (a re-run supersedes the one before it); the commit is red when any workflow's is.
 */
export function runState(runs, sha) {
  const latest = new Map();
  for (const r of runs.filter((x) => x.headSha === sha)) {
    const key = r.workflowName ?? r.name ?? '';
    if (!latest.has(key)) latest.set(key, r);
  }
  const mine = [...latest.values()];
  if (!mine.length) return { state: 'none' };
  const running = mine.find((r) => r.status !== 'completed');
  if (running) return { state: 'running', run: running };
  const passed = (r) => ['success', 'skipped', 'neutral'].includes(r.conclusion);
  const red = mine.find((r) => !passed(r) && r.conclusion !== 'cancelled');
  if (red) return { state: 'red', run: red };
  const cancelled = mine.find((r) => r.conclusion === 'cancelled');
  if (cancelled) return { state: 'cancelled', run: cancelled };
  return { state: 'green', run: mine[0] };
}

/** The address of a branch's open pull request, or null when the forge says that it has none. Throws when it cannot be read. */
export function openPullRequest(root, config, branch) {
  if (config.forge === 'none') return null;
  const open = JSON.parse(gh(root, ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url', '--limit', '1']) || '[]');
  return open.length ? open[0].url : null;
}

/**
 * How the default branch on origin holds a lane's head: { commit, url }, the commit that brought it there, a squash's
 * included, and its pull request, or null while it has not merged. Throws when that cannot be read.
 */
export function mergedAs(root, config, branch, head) {
  const target = config.defaultBranch;
  const fetch = () => {
    const r = git(root, ['fetch', '-q', 'origin', target]);
    if (r.status !== 0) throw new Error(`git fetch origin ${target}: ${r.stderr.trim()}`);
  };
  if (config.forge === 'none') {
    fetch();
    const commit = mergeCommitOf(root, `refs/remotes/origin/${target}`, head);
    return commit && { commit, url: null };
  }
  const pr = JSON.parse(gh(root, ['pr', 'view', branch, '--json', 'state,headRefOid,mergeCommit,url']));
  if (pr.state !== 'MERGED' || pr.headRefOid !== head || !pr.mergeCommit?.oid) return null;
  fetch();
  return { commit: pr.mergeCommit.oid, url: pr.url };
}

/**
 * Whether the forge merges into the default branch through a merge queue: it then takes a merge as a request, and merges
 * the lane, or not, at a time of its own.
 */
export function hasMergeQueue(root, config) {
  if (config.forge === 'none') return false;
  const query = 'query($owner: String!, $name: String!, $branch: String!) { repository(owner: $owner, name: $name) { mergeQueue(branch: $branch) { id } } }';
  let out;
  try {
    out = gh(root, ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `branch=${config.defaultBranch}`, '-f', `query=${query}`]);
  } catch (err) {
    if (/'mergeQueue' doesn't exist/.test(err.message)) return false; // a GitHub server from before merge queues
    throw err;
  }
  return Boolean(JSON.parse(out).data?.repository?.mergeQueue);
}

/** Turn auto-merge off for a branch's pull request, whoever turned it on. False when it is on still. */
export function stopAutoMerge(root, config, branch) {
  if (config.forge === 'none') return true;
  const on = () => Boolean(JSON.parse(gh(root, ['pr', 'view', branch, '--json', 'autoMergeRequest'])).autoMergeRequest);
  if (!on()) return true;
  try {
    gh(root, ['pr', 'merge', branch, '--disable-auto']);
  } catch {} // the forge's own word follows
  return !on();
}

const SKIP_CI = 'skip ci|ci skip|no ci|skip actions|actions skip';
/**
 * The body of a squash: the messages of the commits it takes, as the forge's own default has them, without what would
 * keep CI from running on it. A lane's commits say `[skip ci]` for the lane's branch, not for the default one.
 */
function squashBody(root, config, tip) {
  const r = git(root, ['log', '--reverse', '-z', '--format=* %B', `refs/remotes/origin/${config.defaultBranch}..${tip}`]);
  if (r.status !== 0) throw new Error(`git log ${tip}: ${r.stderr.trim()}`);
  return r.stdout
    .split('\0')
    .map((m) => m.trim())
    .join('\n\n')
    .replace(new RegExp(`^[ \\t]*(?:\\[(?:${SKIP_CI})\\]|skip-checks:[ \\t]*true)[ \\t]*$`, 'gim'), '')
    .replace(new RegExp(`\\[(${SKIP_CI})\\]`, 'gi'), '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Publish a tag's GitHub Release, its notes from a file or, without one, the forge's own. One that is there already is left. */
export function publishRelease(root, { tag, title, notesFile = null }) {
  try {
    gh(root, ['release', 'view', tag, '--json', 'url']);
    return;
  } catch {
    // None yet, or the forge could not be read: then making it fails too, and says why.
  }
  gh(root, ['release', 'create', tag, '--verify-tag', '--latest', '--title', title, ...(notesFile ? ['--notes-file', notesFile] : ['--generate-notes'])]);
}

/** The whole hash of a commit named by the caller. */
function commitNamed(root, sha) {
  const full = git(root, ['rev-parse', '--verify', '-q', `${sha}^{commit}`]);
  if (full.status !== 0) throw usage(`--sha ${sha}: not a commit git knows`);
  return full.stdout.trim();
}

/**
 * Run one verb. `opts`: plan, title, bodyFile, sha, wait, log, mine, branch. Resolves to { code, lines } — lines to print.
 */
export async function forge(root, config, verb, opts = {}) {
  const branch = opts.branch ?? currentBranch(root);
  const none = config.forge === 'none';
  const lines = [];
  switch (verb) {
    case 'pr-open': {
      if (opts.bodyFile) throw usage('pr-open takes no --body-file: the body is built from --plan');
      if (none) return { code: 0, lines: ['forge none: no pull request; the lane is its branch'] };
      if (!opts.plan) throw usage('pr-open needs --plan <the lane plan>; the body is built from it');
      if (!existsSync(opts.plan)) throw usage(`--plan ${opts.plan}: no such file`);
      const inside = path.relative(root, path.resolve(opts.plan));
      if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw usage(`--plan ${opts.plan}: not in this repository`);
      const pr = prFromPlan(root, opts.plan);
      const title = opts.title ?? pr.title;
      const open = openPullRequest(root, config, branch);
      if (open !== null) return { code: 0, lines: [open] };
      // A lane just opened has no commit of its own, and a forge refuses a pull request with nothing in it:
      // the pull request waits for the first step, whose build opens it with the same verb.
      git(root, ['fetch', '-q', 'origin', config.defaultBranch]);
      // What the forge compares is origin's branch, not this checkout's.
      const head = remoteHead(root, branch) ?? branch;
      const ahead = git(root, ['rev-list', '--count', `origin/${config.defaultBranch}..${head}`]);
      if (ahead.status === 0 && ahead.stdout.trim() === '0') {
        return { code: 0, lines: [`no commits on ${branch} beyond ${config.defaultBranch} yet: the pull request opens with the first step`] };
      }
      const dir = mkdtempSync(path.join(tmpdir(), 'slipway-pr-'));
      try {
        const body = path.join(dir, 'body.md');
        writeFileSync(body, pr.body);
        const url = gh(root, ['pr', 'create', '--draft', '--base', config.defaultBranch, '--head', branch, '--title', title, '--body-file', body]);
        return { code: 0, lines: [url.split('\n').at(-1)] };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    case 'pr': {
      if (none) return { code: 0, lines: ['forge none: no pull request'] };
      const pr = JSON.parse(gh(root, ['pr', 'view', branch, '--json', 'number,url,state,isDraft,mergeable,mergeStateStatus,headRefOid']));
      return { code: 0, lines: [`#${pr.number} ${pr.state.toLowerCase()}${pr.isDraft ? ' draft' : ''} mergeable=${pr.mergeable} ${pr.url}`] };
    }
    case 'comment': {
      if (!opts.bodyFile) throw usage('comment needs --body-file');
      if (none) {
        const file = localComments(root, branch);
        mkdirSync(path.dirname(file), { recursive: true });
        appendFileSync(file, JSON.stringify(readFileSync(opts.bodyFile, 'utf8')) + '\n');
        return { code: 0, lines: [`forge none: recorded in ${file}`] };
      }
      return { code: 0, lines: [gh(root, ['pr', 'comment', branch, '--body-file', opts.bodyFile])] };
    }
    case 'comments': {
      let bodies;
      if (none) {
        bodies = readLocalComments(localComments(root, branch));
      } else {
        // On a public repository anyone may comment: --mine keeps what the account gh is signed in with wrote.
        bodies = JSON.parse(gh(root, ['pr', 'view', branch, '--json', 'comments']))
          .comments.filter((c) => !opts.mine || c.viewerDidAuthor === true)
          .map((c) => c.body);
      }
      return { code: 0, lines: bodies.map((b) => b.trimStart().split(/\r?\n/)[0]) };
    }
    case 'ready': {
      if (none) return { code: 0, lines: ['forge none: nothing to mark ready'] };
      gh(root, ['pr', 'ready', branch]);
      return { code: 0, lines: ['ready'] };
    }
    case 'merge': {
      // With --sha that commit alone is merged, whatever the branch has by now.
      const sha = opts.sha && commitNamed(root, opts.sha);
      if (none) return localMerge(root, config, branch, sha);
      const pin = sha ? ['--match-head-commit', sha] : [];
      if (config.merge === 'squash') {
        git(root, ['fetch', '-q', 'origin']);
        const dir = mkdtempSync(path.join(tmpdir(), 'slipway-squash-'));
        try {
          const body = path.join(dir, 'body.md');
          writeFileSync(body, `${squashBody(root, config, sha || `refs/remotes/origin/${branch}`)}\n`);
          gh(root, ['pr', 'merge', branch, '--squash', '--body-file', body, ...pin]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      } else gh(root, ['pr', 'merge', branch, '--merge', ...pin]);
      git(root, ['fetch', '-q', 'origin', config.defaultBranch]);
      return { code: 0, lines: [`merged ${branch} into ${config.defaultBranch}`] };
    }
    case 'run': {
      if (none) return { code: 0, lines: ['off: forge none runs no CI'] };
      const sha = opts.sha ? commitNamed(root, opts.sha) : remoteHead(root, branch);
      if (!sha) return { code: 3, lines: [`none: ${branch} is not on origin`] };
      const args = ['run', 'list', '--commit', sha, '--json', 'databaseId,headSha,status,conclusion,url,createdAt,workflowName', '--limit', '50'];
      if (config.ci.workflow) args.push('--workflow', config.ci.workflow);
      const deadline = Date.now() + (opts.noneGraceMs ?? 180_000);
      for (;;) {
        const s = runState(JSON.parse(gh(root, args) || '[]'), sha);
        const settled = s.state !== 'running' && !(s.state === 'none' && Date.now() < deadline);
        if (!opts.wait || settled) {
          lines.push(`${s.state} ${sha.slice(0, 12)}${s.run ? ` ${s.run.url}` : ''}`);
          if (s.state === 'red' && opts.log) lines.push(gh(root, ['run', 'view', String(s.run.databaseId), '--log-failed']));
          return { code: { green: 0, red: 1 }[s.state] ?? 3, lines };
        }
        await sleep(opts.pollMs ?? 20_000);
      }
    }
    default:
      throw usage('slipway forge pr-open --plan <plan> [--title <t>] | pr | comment --body-file <f> | comments [--mine] | ready | merge [--sha <sha>] | run [--sha <sha>] [--wait] [--log]');
  }
}

/** Why the default branch's checkout can take no merge at all now, or null. */
function checkoutProblem(root, target) {
  const dir = worktreeOn(root, target);
  if (!dir) return `no worktree has ${target} checked out; check it out in the main checkout first`;
  return git(dir, ['status', '--porcelain', '--untracked-files=no']).stdout.trim() ? `${dir} has uncommitted changes on ${target}` : null;
}

const inside = (dir, commit, ref) => git(dir, ['merge-base', '--is-ancestor', commit, ref]).status === 0;

/**
 * What the default branch's checkout has that origin's does not: null for nothing, `merge` for one merge of the lane's
 * commit `sha`, or of one before it, that changes nothing itself, as a run cut off between its merge and its push leaves
 * it, and `more` for anything else.
 */
function unpushed(dir, target, sha) {
  const origin = `refs/remotes/origin/${target}`;
  if (inside(dir, 'HEAD', origin)) return null;
  const [, onto, merged, ...others] = git(dir, ['rev-list', '--parents', '-n', '1', 'HEAD']).stdout.trim().split(' ');
  const tree = (commit) => git(dir, ['rev-parse', `${commit}^{tree}`]).stdout.trim();
  const own = sha && merged && !others.length && inside(dir, onto, origin) && inside(dir, onto, merged) && inside(dir, merged, sha) && tree('HEAD') === tree(merged);
  return own ? 'merge' : 'more';
}

const notOnOrigin = (dir, target) => `${target} in ${dir} has commits that are not on origin, which the merge would publish; push them, or take them out`;

/**
 * Why a script may not merge a lane into the default branch's checkout now, under forge none, or null. `sha` is the
 * lane's proved commit, once there is one.
 */
export function mergeProblem(root, config, sha) {
  if (config.forge !== 'none') return null;
  const target = config.defaultBranch;
  const problem = checkoutProblem(root, target);
  if (problem) return problem;
  const dir = worktreeOn(root, target);
  return unpushed(dir, target, sha) === 'more' ? notOnOrigin(dir, target) : null;
}

/**
 * forge none: merge the lane into the default branch with a merge commit, where that branch is checked out (§4.5 step 7).
 * With `sha`, that commit of the lane and no later one, and onto nothing but what it was proved with: origin's default
 * branch, which has to be in it.
 */
function localMerge(root, config, branch, sha) {
  const target = config.defaultBranch;
  if (branch === target) throw usage(`run the merge from the lane's branch, not ${target}`);
  const problem = checkoutProblem(root, target);
  if (problem) throw usage(problem);
  const dir = worktreeOn(root, target);
  if (hasOrigin(dir)) {
    // Bring the default branch up to origin's first, or the push after the merge is refused.
    const fetched = git(dir, ['fetch', '-q', 'origin', target]);
    if (sha) {
      if (fetched.status !== 0) throw new Error(`git fetch origin ${target}: ${fetched.stderr.trim()}`);
      const left = unpushed(dir, target, sha);
      if (left === 'more') throw usage(notOnOrigin(dir, target));
      if (left === 'merge') git(dir, ['reset', '-q', '--keep', `refs/remotes/origin/${target}`]);
    }
    const ff = git(dir, ['merge', '--ff-only', '-q', `origin/${target}`]);
    if (ff.status !== 0) throw new Error(`${target} in ${dir} has diverged from origin/${target}: ${(ff.stderr || ff.stdout).trim()}`);
    if (sha && (unpushed(dir, target) || !inside(dir, 'HEAD', sha))) throw new Error(`origin/${target} has moved since ${sha.slice(0, 12)} was proved, and is not in it`);
  }
  const before = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  const m = git(dir, ['merge', '--no-ff', '-m', `Merge branch '${branch}'`, sha ?? branch]);
  if (m.status !== 0) {
    git(dir, ['merge', '--abort']);
    throw new Error(`git merge --no-ff ${branch}: ${(m.stderr || m.stdout).trim()}`);
  }
  const lines = [`merged ${branch} into ${target} in ${dir}`];
  if (hasOrigin(dir)) {
    const p = git(dir, ['push', 'origin', target]);
    if (p.status !== 0) {
      // Left here, the merge would keep the next one from coming up to origin. --keep touches no change of the operator's.
      git(dir, ['reset', '-q', '--keep', before]);
      throw new Error(`git push origin ${target}: ${p.stderr.trim()}; the merge was taken back`);
    }
    lines.push(`pushed ${target}`);
  }
  return { code: 0, lines };
}
