# Orchestrating multiple agents

Ox runs as many sessions at once as the work needs, and any session can start
more. Starting them is easy. The decisions that matter are what each one holds,
what crosses back, and when to stop.

The idea underneath every pattern here: **the session that talks to you keeps
the intent, and every other session is a disposable specialist with a written
brief.** Context is the scarce resource. A session that does everything
accumulates detail it no longer needs, and a fresh session starts small but
knows nothing. Delegation trades one for the other, so it pays off only when the
brief is cheaper to write than the work is to keep.

## Who does what

- **You.** You decide what to build, start the top-level session, and answer the
  questions and approvals that come back to you. When you start a session by
  hand, its first message is the brief, and you write it.
- **The top-level session's agent.** It orchestrates: holds the intent, writes
  each child's brief, decides the order, and integrates the results. This
  document describes what a good orchestrator does, so you can ask for it and
  judge what comes back.
- **Child sessions.** They are specialists with none of your context and none of
  the parent's. A child's permission requests and questions appear in its own
  chat and wait for you there; its parent cannot answer them.

A session that starts another is its parent, and the parent writes the brief.
That is usually the top-level session; a child that starts a grandchild does the
same.

## What Ox gives you

- **Top-level sessions** are the ones you start from the app. Each works in the
  workspace directory or in its own worktree.
- **Child sessions** are the ones an agent starts with `create_session`, given a
  name unique among its children, a title, and a first message. A child takes
  its parent's harness, model, effort, and directory unless the parent chooses
  others, and always its parent's permission mode. Children can start children,
  up to `max_child_depth` levels below a top-level session, 2 by default.
- **Top-level sessions from a session** (`create_top_level_session`) can be
  started only by a session you created, in its own workspace or another. The
  new session runs in its own new worktree unless the starting session chooses
  the workspace directory, and keeps running if the session that started it is
  archived or deleted.
- **Messages** (`send_message`) reach any session that is not archived. A
  message arrives as a prompt would: taken into the running turn after its
  current step, run next, or queued in order, and a parked session starts for
  it.
- **Reports** arrive on their own when a child, or a top-level session another
  session started, ends a turn: the first 400 characters of its final reply,
  delivered once the starting session is idle or parked, with the full reply
  left in the transcript. No report is sent when the session's last action was a
  message to the session that started it.
- **Transcripts.** `list_sessions` lists the sessions that are not archived,
  with each one's label, directory, worktree, settings, and status;
  `read_session` reads a session's transcript.
- **Parking** stops an idle session's process after five minutes by default, and
  a message or a prompt starts it again with its conversation intact.
- **Worktrees** run a session in a git worktree made outside the repository, on
  a new branch from the workspace's current commit, with the committed files and
  the ignored files `.worktreeinclude` lists. A worktree starts without your
  uncommitted edits.
- **Settings per session** give each session its own harness, model, and effort.

## Choosing to delegate

Delegate when most of these hold:

- The work is **independent** of what the parent is doing next.
- It is **bounded**: a goal you can state, and a "done" you can recognize.
- It is **self-contained**: answerable from a written brief, without the
  parent's conversation.
- It **produces an artifact** — a commit, a file, a diff, a report with evidence
  — that someone else can check.
- It is **long or noisy**: a whole-codebase survey, a log hunt, a test run, a
  matrix of trial runs. This is the case where a fresh context helps most.
- It benefits from a **different model, effort, or isolation**: an independent
  reviewer, a cheap implementer, a separate worktree.

Keep the work in one session when:

- It is small enough to finish in a few steps.
- Each step needs what the previous step found, so no brief can be written in
  advance.
- It needs decisions from the user, or the user's approval, as it goes.
- It edits files another session is editing.

## Writing the brief

A child starts with its first message and the directory it works in, including
the repository's own agent instructions. Everything else it needs from the
parent's conversation has to be in the message, or in a file it can read.

A brief that works has this shape:

```text
Objective: the outcome, in the user's words.
Read: the files and documents to start from, and what is already known
  or already decided.
Steps: what to do in order, each with its done condition.
Boundaries: the files the child may change, what not to run, what not to
  spend, and which sibling sessions own which files.
Evidence: what the report must show — a command and its output, file and
  line, a number, a commit hash.
Format: the shape of the final reply, and its length.
Stop: when to stop and report instead of continuing, and which questions to
  bring back rather than decide.
```

The parts that are easy to skip are the ones that fail:

- **Sibling ownership.** Two children in one directory will edit the same file,
  or the same registry, index, or module list, if nobody says which files are
  whose.
- **The stop condition.** Without one, a child that hits a wall improvises, and
  an improvised fix is a new change nobody planned.
- **The output format.** A one-line report from twenty children is a status
  board. A page each is a stack of reading delegation was meant to avoid.
- **Facts, not instructions to find facts.** Include the paths, names, ports,
  and commands already known. Point at files instead of pasting them, except for
  what the child cannot read itself.

## Where a child works

- **The parent's directory** is the default, and children of a worktree session
  work in its worktree. It suits a child that needs the parent's uncommitted
  files, or whose result the parent integrates itself. Several children can
  share it, each with disjoint files and its own list of what its siblings own.
- **A directory the parent picks**, such as a separate checkout, keeps a child
  out of what the parent is editing. Ox refuses a directory inside another
  session's worktree.
- **A worktree of its own**, reached by starting a top-level session, suits
  independent changes that will each become a branch or pull request.

Whatever the choice: one writer per file, and one owner of integration. When two
pieces of work need the same file, split the file, separate the worktrees, or
sequence the work.

## Choosing the model and the depth

- The strongest model goes where a wrong decision is expensive: what to build,
  how it is shaped, and whether it is right. A mid-range model implements a
  settled plan, and a cheap one does mechanical work and bulk reading.
- A reviewer works on a different model or harness from the author's when the
  answer matters. Models share blind spots with themselves.
- Effort is the second dial. Spend it on open design questions, not test runs.
- One level of children is usually enough. A grandchild reports to its parent,
  not to the top-level session, which has to read its transcript or message it
  to follow along. Flatten a tree before going deeper, or replace the middle
  level with a file.

## What comes back

- A child's final reply arrives on its own when its turn ends, so the parent
  **ends its turn instead of polling**.
- Reports are short, and several that arrive together come as one message. The
  work product goes in a file, commit, or branch that the report names.
- A follow-up goes to the child that did the work, not to a new child. It has
  the context; a new child has only the parent's account of it.
- A message from a child is a teammate's request, not the user's approval.
  Decisions that change what the user sees go to the user.

## Patterns

Use the smallest pattern that takes the work all the way to a result.

### Stage pipeline

One change, one fresh session per stage: plan, implement, review. Each stage
reads the previous stage's artifact, not its chat, and the session that started
the pipeline integrates. Fixes and their verification follow the review and
repair pattern below.

- **Use when:** the change is large enough that a planner, an implementer, and a
  reviewer would each want a fresh context.
- **Why fresh contexts:** the implementer no longer carries the exploration, and
  the reviewer does not inherit the implementer's justifications.
- **The parent:** writes the request once, checks the plan against it, and
  commits. It does not re-plan or re-review what the stages produced.
- **Cost:** a session per stage. Plan it for changes worth that, not for copy
  edits.

### Partitioned build

One plan, several children on disjoint parts at once, one reviewer over the
whole. Shared pieces — a type, a protocol field, a helper the parts call — are
written by the parent before the children start, or the parts stop at an
interface that does not exist yet.

- **Use when:** the parts are substantial and edit different files.
- **The parent:** keeps the plan, decides the split, and runs the checks on the
  combined result, because no child sees the other children's edits.

### Sweep, then fix fleet

Read-only children survey by area — one per module, package, service, or concern
— and report findings. The parent confirms each one, merges duplicates, and
decides what is worth fixing. Then one child per area fixes its own findings,
and a final pass checks the combined result.

- **Use when:** the question is "what is wrong with all of this", not "fix
  this".
- **Why split the survey from the fix:** findings that survive confirmation are
  cheaper to fix than to discuss, and an unfiltered survey becomes a redesign.

### Review and repair

A session that did not write the code reviews it, with the plan, the diff, and a
required form for findings. Findings go back to the session that wrote the code,
then the same reviewer checks the repair. Cap the rounds in the brief; when the
cap is reached, the parent takes the remaining findings to the user instead of
starting another.

- **Use when:** a change will be hard to undo, touches state, persistence, or an
  interface others rely on, or the author is an agent that is confident.
- **Require:** file and line, what goes wrong, and how it was confirmed, so the
  parent can reject speculation without redoing the review.
- **Why the same reviewer:** it already holds the standard it applied, and a new
  reviewer restarts the argument.

### Research fan-out and synthesis

Several read-only children ask different questions about the same subject, each
told what its siblings cover so they do not duplicate. The parent reads the
answers, confirms the facts it will act on, and writes the conclusion.

- **Use when:** the answer needs breadth — every caller, every platform, every
  candidate — that one context would struggle to hold.
- **Keep the decision in the parent.** Children gather evidence; they do not
  settle what to build.

### Measurement and comparison

Build the measuring tool first, then run the comparison: the same task across
models or approaches, controls with the change omitted, and grading by a session
that does not know which run is which.

- **Use when:** a decision rests on a number that does not exist yet.
- **Watch for:** a harness that measures its own assumptions. A judge that knows
  which run is the new one is not a judge.

### Second opinion and bounded debate

Two sessions answer the same question independently, or two go back and forth a
fixed number of times, and the parent keeps the stronger argument. If the
evidence cannot settle the disagreement, keep the disagreement and say so.

- **Use when:** a design decision is expensive to reverse and the first answer
  was confident rather than argued.

### Standing plan with per-step children

One long-lived session holds a written plan and the state of the world — what is
merged, what is waiting, what is blocked on a person. Each step of the plan is a
child: prepare a change, watch a run, update a secret, check a deployment. Steps
report in one or two lines, and the parent decides the next step.

- **Use when:** the work spans hours or days and waits on things outside the
  repository, and the parent's value is the sequencing rather than the detail.

### Multi-target campaign

The same change applied across several targets — repositories, services,
environments. One child per target, each with its own handoff document, its own
branch or pull request, and its own report. The parent tracks which target is
blocked on which, and in what order things can merge.

- **Use when:** the targets are similar but cannot share a branch or a schedule.
- **The parent** owns what is shared: the wording, the version, the decision to
  proceed target by target.

### Incident fan-out

When something is broken, independent children work in parallel: one diagnoses,
one mitigates, one builds the monitor that would have caught it, one checks the
blast radius. Boundaries are strict, because some of them may write to
production and some must not.

- **Use when:** the cost of waiting for one session to do it all is the outage.
- **The parent:** decides order where fixes collide, and tells the user what is
  happening rather than narrating the investigation.

### Worklist loop

A file holds the queue: one line per item, each with enough detail to start. The
session takes the next unchecked item, runs it through whatever pipeline the
item deserves, checks it off, and goes again, stopping at the first item it
cannot settle.

- **Use when:** there are many similar items and each is small, and the value is
  steady progress without a new decision each time.
- **Write the stopping rule down.** Otherwise the loop will invent work to stay
  busy.

### Peer sessions

Several top-level sessions work at once on one repository, each with its own
worktree and its own change. They tell each other what they are touching before
they start and before they land, and settle shared files by message rather than
by discovering the conflict at merge time.

- **Use when:** several changes are in flight that you do not want to sequence.
- **The rules:** one change per worktree and branch, one pull request, and one
  merge order that someone owns.

### Handoff and restart

When a session has run long enough to lose the thread, do not try to save it.
Write the state to a file — what was done, what remains, where the work sits,
what was decided and why — and start a fresh session with that file as its
brief.

- **Use when:** a session is confused about its own history, or when its context
  is full of detail that no longer matters.
- **The file is the product.** If the state cannot be written down, the work was
  not ready to hand off.

### Side quests

A tangent that matters but is not on the path gets its own child, and the main
thread continues. Bring the result back as a decision, not as a new direction.

- **Use when:** a question interrupts without being urgent.
- **Keep it small.** A side quest that needs a plan is a separate change.

## Costs and failure modes

- **Orchestration instead of delivery.** Stages that completed are not work that
  shipped. Measure the result — merged, committed, answered — and stop when the
  process is consuming more than the outcome is worth.
- **The relay tax.** Every hop between a question and the person who can answer
  it costs turns and tokens. If the parent is forwarding messages between two
  children, replace the hop with a file both can read, or with one session.
- **Unbounded loops.** Review-and-fix, retries, and "keep going until it is
  right" do not converge on their own. Every loop in a brief needs a cap and a
  stop condition.
- **Inherited permissions.** A child takes its parent's permission mode, so a
  manual parent with ten children means ten approval streams in ten chats. Use
  auto mode for work you have already scoped.
- **Reading everything.** A parent that reads every transcript to stay informed
  rebuilds the context it delegated away. Read reports, artifacts, and diffs.
- **Leftovers.** Sessions started in their own worktrees leave worktrees and
  branches behind. Delete those sessions once their work is merged: deleting
  removes the worktree and keeps the branch.

## A short checklist

Before a session starts a child:

- Is the work independent, bounded, and checkable by an artifact?
- Does the brief say what to read, what to do, what not to touch, what to
  report, and when to stop?
- Does the child need the user for anything? If so, either keep the work or say
  in the brief which questions to bring back.
- Does anyone else write these files? Then say who does.
- Which model and effort does this deserve, and does it need isolation?
- What ends the work: a commit, a file, a merged change, a number?

Before you accept the result:

- Did someone other than its author review it? If not, that is the missing step.
- Did you check the artifact, not the report's summary of it?
- Is there anything left running, unmerged, or unreviewed?
