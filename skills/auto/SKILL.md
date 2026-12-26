---
name: auto
description: Work through the queue of scoped lanes with nobody there — show what a run would take, what each lane may do and spend, start `slipway auto` on the operator's yes, and report how it ended.
argument-hint: "[D<n> ...] [--max <lanes>]"
disable-model-invocation: true
---

# Work through the queue $ARGUMENTS

The design's §4.2. `slipway auto` is a script: it takes the lanes one at a time, starts a Claude session for each step, runs the gate itself, and merges only where a plan says `to-merge`. This skill shows the queue, starts the script and reports; it builds and merges nothing itself.

1. **The main checkout.** `slipway auto` runs there. A session inside a lane's worktree leaves it first: `ExitWorktree`, keeping it. One that started in a worktree cannot leave it: give the operator step 4's command to run in the main checkout, and stop.
2. **Show the queue.** `slipway auto $ARGUMENTS --dry-run` starts nothing. Show the operator all it prints, then say in a few lines:
   - which lanes it would take, in which order, and of each `to-merge` lane that it is merged into the default branch and tagged with nobody asked, or, where the queue names a reason to stop, that it will not merge;
   - the most they may cost together at list prices, from the spend limits shown, and that usage credits should be off or capped for the account: a lane's limit is not the account's;
   - that a run may take hours, needs this machine awake, and may be stopped at any time: run again, it goes on where it was.
   No lane can start: say what each waits for, and stop.
3. **Ask, and wait.** Ask whether to start this run. Only a yes given after step 2 was shown counts: one in the arguments or from before does not. Anything but a yes: start nothing. When the operator changes something first, such as a plan's `- Autonomy:` or the lanes named, go back to step 2.
4. **Start it.** `slipway auto $ARGUMENTS`, exactly what was shown and without `--dry-run`, in the background of this session, with the longest timeout the tool takes. Tell the operator that it is running, that it ends with this session, and that the notices go to each pull request and to `auto.notify`. Then end the turn.
   Do not start it where this session cannot hold it: in `claude -p`, in a cloud session, or where the tool ends a background command sooner than the run may take. Give the operator `slipway auto $ARGUMENTS` to run in a terminal in the main checkout instead, and stop.
5. **Report** when it ends, from the end of its output: the lanes merged with their tags, ready, stopped with the reason and what to decide, and waiting, and the cost. A lane that is ready goes on with `/slipway:ship D<n>`; a stopped one once its reason is settled, by a run that names it. Exit code 1: something outside the lanes ended the run; say what, and that running it again goes on. Do not start it again unasked.

Never: start a run before the operator's yes to the queue as shown; raise a lane's `- Autonomy:` or mark a decisions line; work in a lane's worktree while the run goes on; take away a reason to stop to get past it.
