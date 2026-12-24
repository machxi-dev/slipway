---
name: build
description: Build a lane's unchecked steps — one step-builder agent per step, one bounded review after each, confirmed findings back to the same builder, one pull request comment per step.
argument-hint: "[D<n> | D<n>.<k>] [--one]"
disable-model-invocation: true
---

# Build $ARGUMENTS

The design's §4.3, §4.4 and §4.6. You orchestrate: dispatch agents, read their short reports, decide continue or stop. You write no code and run no check, test or build in this context; the agents do. They run in the background: start one, end the turn, and its completion notice starts the next; when the call itself returns the report, go on in the same turn. One builder at a time: start none, and review nothing, while one is running; the plan's boxes and `git log` say what is done. A tool named here that you do not see may be deferred: look for it with ToolSearch before calling it missing.

1. **The lane.** Run `slipway lane`, with `D<n>` alone when an argument names one (never `D<n>.<k>`: that prints the step's text, which is the builder's). The lane comes from the current branch; elsewhere the argument names it. It prints the status, `CI:`, the branch, the plan, the decisions file, the worktree and the next step.
   - The branch printed as `(checked out)`: this session is in the lane's checkout, whatever the worktree line says. Go on.
   - Anywhere else, also where it finds no plan, with `D<n>` named: `EnterWorktree` with the lane's worktree path (`lane.worktree` in `slipway config`, `{repo}` the main checkout's folder name, relative to that checkout), then `slipway lane` again. From inside another lane's worktree, `ExitWorktree` first, keeping it. Without the tool, or on a refusal, stop and say to start a session in the worktree; with no worktree there, say the lane is not open here.
   - Then stop unless the status is `in progress`. `D<n>.<k>` builds that one step; `--one` builds the next step only. Every step built: say so and point to `/slipway:ship`.
2. **Owed reviews first.** `slipway forge comments` prints a line `D<n>.<k> reviewed: …` for each step already reviewed. A ticked step with no such line was interrupted after its build: when `git log --oneline` shows a `D<n>.<k> review findings` commit, only its comment (step 6) is owed; otherwise its review (step 5, on the range from the commit before its first `D<n>.<k>` commit to its last) and then its comment, before any new step is built. Its builder is gone: confirmed findings go to a new `slipway:step-builder` whose prompt says "D<n>.<k> is built in <hash>; do not build: apply only your Findings section to these findings", with the list.
3. **Build one step.** Note the head, `git rev-parse HEAD`, as the step's base. The `Agent` tool, `subagent_type: slipway:step-builder`. The prompt: `D<n>`, the step's number, and "build it as your instructions say" — nothing else from the plan; it reads its own section. Keep its agent id and end the turn. When its report arrives, it gives the commit hash, the step check's last lines, the provisional lines it wrote, the part each changed path belongs to, or what blocks it.
   - Blocked, or on the repository's "ask before" list: stop (step 8).
   - A transient failure (a network error, a timeout, a refused push): one retry, by message to the same builder. A second failure stops.
4. **Check the commit**, when the builder's report has arrived: `git show --stat --format=%B <hash>`. The body holds `Built:`, `Step check:`, `Review:`, `Flakes:` and `Time:`, and the commit ticks the step's box in the plan; otherwise tell the builder, once, to push a commit whose body carries the missing sections, and if it cannot, stop. The step's range is `<base>..HEAD`: a fix-forward or a merge of the default branch the builder pushed first is in it. `git diff <base> HEAD -- <decisions file>` shows the provisional lines it wrote.
5. **Review.** By what the diff touches, any of:
   - `slipway:code-reviewer` for code;
   - `slipway:adr-reviewer` when it writes, amends or accepts records, or builds mostly what a record governs;
   - `slipway:security-reviewer` when it touches authentication, sessions, authorisation, input handling, secrets, configuration or deployment.
   When the plan's step names `- Parts:`, one reviewer per part, given that part's paths. Launch them **together**, in one message, each given the range `<base>..HEAD`, the plan's path with the step's number, and the decisions file, and end the turn. Go on when every report has arrived. A finding is confirmed when the lines it names say what it says; read those lines, not more. Drop what is wrong; keep an uncertain one for the builder to judge.
   Confirmed findings go **back to the same builder** by `SendMessage` to its agent id: it already holds the step, fixes them, re-runs the step check and pushes `fix(<scope>): D<n>.<k> review findings`, the step's one findings commit and its last. End the turn; when its report arrives, read the hash. There is no second review.
6. **Comment.** With a forge, first `slipway forge pr-open --plan <the plan's path>`: it prints the lane's pull request, opening the draft, its body built from the plan, when scope could not. Write to a file outside the repository: the first line `D<n>.<k> reviewed: clean` or `D<n>.<k> reviewed: <m> findings, fixed in <hash>`, a blank line, the step commit's message, then the findings commit's message when there is one. `slipway forge comment --body-file <file>`. Under `forge: none` the comment is kept in the repository's git dir; either way the next run reads it in step 2.
7. **Next.** Unless `--one` or `D<n>.<k>`, back to step 3 with the next unchecked step. State is the plan's boxes, git and these comments, so the same command resumes an interrupted run.
8. **Report**, short: each step built — its hash, the review's outcome, the provisional lines written, any flakes — and, when it stopped early, where and why, with what the operator must decide. Every step built: the next move is `/slipway:ship`.

Under `CI: on` the builder reads the last run itself before it builds; you never wait for CI.

Never: run `slipway run`, a test or a build here; edit code, the plan or the decisions file yourself; build two steps at once; let a builder review its own diff; review a step twice; push or merge the default branch.
