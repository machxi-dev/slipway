---
name: adr
description: Write a new record, supersede one, or accept a proposed one at the head of the step that builds on it.
argument-hint: "<title or topic> | accept <n>"
disable-model-invocation: true
---

# Record: $ARGUMENTS

Governed by the design's §2, §5 and §14, and by the repository's process record. Run `slipway config` once to learn the records folder (`docs.records`) and the plans folder (`docs.plans`).

## Accept: `accept <n>`

1. Run `slipway adr accept <n>`. It marks the record `accepted`, marks each record its `- Supersedes:` line links `superseded by` it, updates the index, and prints the files it changed. It refuses a record that is not `proposed`, and a parent that is missing or already superseded.
2. For each parent it superseded, check that the successor's `## Rules` carries every rule line of the parent that stays in force, with `(with: <parent>)` added. A line it dropped by mistake is restored in the successor now.
3. Run `slipway digest`, then `slipway docs-check`. Report the files changed; they belong in the step's commit, not a commit of their own.

## Write or supersede: `<title or topic>`

1. Read `${CLAUDE_PLUGIN_ROOT}/skills/adr/writing-a-record.md` with Read, and follow it whole.
2. **Report** the path and three lines: the decision, what it supersedes, and what it constrains. Offer the commit `docs(adr): <number> <title>`.

Never: edit a digest by hand; edit an accepted record outside its window; accept a record before the step that builds on it; write a record for a choice that is cheap to reverse.
