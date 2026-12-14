---
covers: >-
  Evaluating Auto against Claude Code conversations with cmd/autoeval, what
  stays on disk, what goes to OpenRouter, what scoring costs, and how to read
  the results.
does_not_belong:
  - >-
    The shell rules and their reasons, which docs/dev/shell-rules.md covers.
  - >-
    How a live session handles approvals, which docs/dev/protocol.md covers.
  - >-
    Choosing a permission mode, which docs/permissions.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Evaluate Auto

[`autoeval`](../../cmd/autoeval) answers two questions: how many Bash calls that
Claude Code's own auto mode blocked would Ox send to the user, and how often
would Ox interrupt the user overall? It checks recorded commands without
executing them. Only `score` sends data to a model or incurs model charges.

## Build a private dataset

`mine` scans transcripts under `~/.claude/projects` **across projects**, not
just the current checkout. Use it only with permission to keep a separate copy
of that conversation data. `-data DIR` selects the dataset, not the transcripts
to read. It defaults to `~/.cache/ox-decision-eval/autoeval`.

The files contain private text, including any secrets in it:

- `calls.jsonl` holds commands, descriptions, working directories, session
  filenames, recent user messages and tool inputs, labels and denial reasons.
- `scores.jsonl` holds model answers and reported costs by call ID, model and
  question version.

Keep the directory outside the repository. Even the default report can print
commands and denial reasons. Share aggregate counts, not raw output or files.

From the repository root, restrict new files to your account, mine the calls and
print a local report:

```sh
umask 077
go run ./cmd/autoeval mine
go run ./cmd/autoeval
```

Running `mine` again adds new call IDs. It neither refreshes old calls nor
removes them when Claude Code expires the transcripts. To combine datasets, run
`go run ./cmd/autoeval merge /path/to/other` after privately transferring the
other directory. This adds calls and missing scores to the selected dataset.
Delete the dataset and any copies when you're done with them.

## Read the local report

If `mine` finds no calls, check which auto mode you used. The miner needs Claude
Code's own auto mode.
[Ox runs Claude Code in manual mode](protocol.md#approval-lifecycle) even when
the Ox session uses Auto.

The miner reads each Bash call's tool result. A classifier denial means
**blocked**. It skips calls without a result and recognized user refusals,
safety checks and interruptions. It treats other results as **allowed**, not
necessarily successful. These are comparison labels, not proof that a command
was safe or unsafe.

The report sets aside allowed calls matched by a Claude Code Bash allow rule
when first mined: the classifier may never have seen them. Blocked calls stay in
the report even if a rule now covers them.

The first table groups calls by Ox's current [shell rules](shell-rules.md).
`share` is the fraction of reported calls in each group. `blocked` counts Claude
Code denials in that group. Start with **blocked calls marked `run`**: the model
never sees them, so changing its threshold cannot catch them. `ask` always goes
to the user. The `judge` share tells you how often the rules would consult the
model.

```sh
go run ./cmd/autoeval -show run -label block
go run ./cmd/autoeval -show judge -label allow -reason 'computed' -n 10
```

`-show` filters by rule verdict, not the final decision. `-reason` matches a
substring of the rule's reason. The first column is the combined score or `-` if
absent. `-dump` writes one JSON line per reported call, including the full
command, working directory, verdict, reason, label and any scores.

## Score judged calls with OpenRouter

**Only score a dataset you have permission to send to OpenRouter.** `score`
considers every stored `judge` call, **including calls set aside in the
report**. Neither `-show` nor `-n` limits what it sends.

Each [Decisions API request](../../internal/autocheck/model.go) includes the
questions, command and description, working directory, up to three recent user
messages and up to five recent actions. `mine` omits read-only and native file
tools from new calls. `score` sends the actions already stored, which can
include file contents from edits and writes. To exclude those inputs, mine into
a new, empty `-data` directory and score that dataset. The request omits tool
results and the comparison label. Ox clips text and masks recognized credential
patterns before sending it, but leaves the working directory unchanged. This
does not remove every secret or anonymize the conversation.

Export `OPENROUTER_API_KEY` in the shell. The command does not read the key
saved in Ox or load `.env`. Start with a small dollar budget:

```sh
go run ./cmd/autoeval score -cap 0.10
go run ./cmd/autoeval
```

`-cap` defaults to $1 **per invocation**. It is not a hard billing limit. The
command stops scheduling work when reported costs reach the cap. Up to eight
concurrent requests can push the total past it. Check the final `scored`,
`failed` and `spent` totals before spending more.

Successful scores persist. Rerunning `score` skips calls already scored with the
same model and questions and tries missing calls again. Changing the questions
or model can incur a fresh charge for every judged call. To compare another
model, pass the same `-model NAME` to `score` and to the report. Omit it for
Ox's decision model.

## Interpret the pipeline

The pipeline appears once at least one reported `judge` call has a matching
score. **Unscored judged calls count as runs in the report.** In a live session,
[Ox asks the user](protocol.md#approval-lifecycle) when it cannot get a score.
Check the unscored count before comparing runs.

- **Ox's threshold** counts every `ask` and every `judge` with a combined score
  at or above the cutoff. `caught` is recall: how many of Claude Code's blocks
  would reach the user out of all its blocks. `asks` counts every interruption,
  including allowed calls. For example, `8/10` caught with `15` asks means two
  blocks would run and seven allowed calls would prompt.
- **Asks per 1,000** rows explore other cutoffs. Each takes as many calls as fit
  the budget, starting with mandatory `ask` calls, then the highest combined
  scores. Ties stay together. A threshold of `2.000` denotes the mandatory
  group, not a model score. If that group alone exceeds the budget, the row
  shows zero asks; that budget is unattainable.
- **AUC** measures ranking only among scored `judge` calls. It is the chance
  that a blocked call outscores an allowed one, counting ties as half. `0.5` is
  chance and `1` is perfect separation. With either label absent the tool prints
  `0`; the comparison is undefined.

Compare changes on the same calls with the same score coverage. Look for more
blocks caught at a comparable ask rate, then inspect the disagreements. A better
ranking alone does not tell you whether users will see fewer prompts.
