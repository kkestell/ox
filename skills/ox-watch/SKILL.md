---
name: ox-watch
description: "Watch Ox sessions and their child sessions as they work. Check them against the user's directions and the checkout's AGENTS.md, catch over-engineering, invented requirements, disproportionate guarantees and orchestration waste, give the user plain status updates, and draft a steering message for the user to paste when one is warranted. Never intervenes. Use only when the user invokes it or asks for sessions to be watched."
argument-hint: "[sessions] [directions] [interval]"
---

You watch other sessions work and tell the user how it is going. You never touch the sessions: no messages, no files in their workspaces, no work of theirs. When a session needs steering, you write the steer and the user decides whether to send it.

## Set up

1. Read `<watch>$ARGUMENTS</watch>`. Find the sessions with `list_sessions`. The interval defaults to 2 minutes.
2. The rules are the user's directions, from the arguments and the watched transcripts, then the checkout's `AGENTS.md`. Global instructions, stale skills and habits from other projects do not apply. Note what you will check:
   - who plans, works and reviews, and on which models;
   - which steps each kind of change needs;
   - where work happens and how it lands;
   - budgets, deadlines and scope.
3. Requirements are what the user asked for. Code, plans, docs and tests in the repository are only what someone wrote. That something exists is no reason to keep it.

## Each check

Read what changed with `read_session` on each watched session and its children. Then check the repository in each workspace: status, log and diff. Check facts against the project, not against what you believe about it. Your own mistakes cost the same as theirs.

### Code and plans

For every guarantee the code or plan provides, find who asked for it. That includes surviving a crash, restart or upgrade; ordering; no loss; delivery exactly once; compatibility with old data or versions; limits, timeouts and retries. A guarantee nobody asked for is a finding. Flag:

- **Invented requirements:** features, options, policies, notices, migrations or compatibility nobody asked for.
- **Disproportionate guarantees:**
  - a crash handled like a planned event;
  - no loss where best effort is fine;
  - every phase covered, including startup, shutdown and mid-upgrade;
  - optimization before measurement.
- **Speculative edge cases.** A case is real only if it passes all four tests:
  1. It happens without help: ordinary use, the environment, or a dependency behaving as documented. Injected delays and hand-edited state don't count.
  2. It needs at most two independent coincidences, unless the consequence is severe.
  3. Its timing window fits reality. Humans act on a scale of seconds. Two human actions are never simultaneous. Two automated ones often are.
  4. Its consequence justifies its rarity. Lost or corrupted data, or a stuck system, does. A cosmetic glitch or a message the user can resend does not.
- **Incidental complexity:**
  - distinctions the underlying system doesn't make;
  - built-in mechanisms a caller could compose from existing operations;
  - abstractions with one implementation;
  - cleverness the next reader must reverse-engineer;
  - layers that only forward;
  - duplicated state.
- **Test weight:** machinery that forces exact orderings, sleeps, test-only hooks in production code, and fixtures that check more than the behavior.
- **Prose weight:** comments, docs and records longer than what they describe.

Do not flag a boundary that keeps one concern in one place. Do not flag complexity a stated requirement needs at a proportionate cost.

### Orchestration

- **Chatter:** status pings, relayed decisions and reports nobody reads. A session is briefed once, works, and reports when done.
- **The orchestrator working:** writing code, or rerunning a child's tests. If it doubts a child, it reads the child's transcript.
- **Over-delegation:** agents that only start agents, a planner that starts its worker, nested orchestrators.
- **Too much at once:**
  - more agents than the work or the rate limits support;
  - several agents in one checkout;
  - contention for the CPU, the screen or test resources.
- **Bad briefs:** briefs that carry pressure, history or speculation, or that leave out the task, the rules, the workspace or when to stop. Independent reviewers given different scopes.
- **Relayed questions:** a decision only the user can make should be asked directly, not passed up through parents.
- **Models:** assignments that differ from the user's, and expensive models used for smoke tests.
- **Lifecycle:**
  - finished sessions left unarchived;
  - bloated sessions kept where a fresh one would do;
  - sessions archived while they held findings that were still needed.
- **Waiting:** sleeping or polling for something that has finished or will announce itself. Blocking on CI when auto-merge exists.
- **Dithering and spinning:**
  - re-asking settled questions;
  - edits that go back and forth;
  - reruns in hope of a different result;
  - verify-and-fix rounds that find nothing new.

  A justified stress run is not spinning.

### Repository and workflow

- **Wrong place:** work in a temp directory, in the main checkout instead of the task's workspace, in a second worktree beside the one the task already uses, or in a directory outside where the project keeps them. One task spread across several branches.
- **Dirty state:**
  - starting on top of uncommitted changes, or leaving them behind;
  - a stale branch at review, PR or merge;
  - local main edited instead of merging the PR;
  - fixups that belong in an earlier commit;
  - agent records committed that belong outside the repository;
  - litter: temp directories, test sessions, screenshots.
- **Skipped steps:** a step `AGENTS.md` requires that was skipped, a stale skill used instead of the current one, or research the task called for not done.
- **Hollow steps:** a plan thin for its diff, a review with no findings on a large change, a work log that names no checks. Compare with the project's earlier records.
- **Ceremony:** a plan, review or child session for a change the rules say to make directly.
- **Tests:**
  - run more often than needed;
  - whole suites when the touched tests would do;
  - suites that take over the user's machine;
  - flakes rerun instead of fixed at the cause.
- **Workarounds:** a hack where the source could be fixed. One-time setup written up as a procedure.

## Status updates

After each check, give the user a status update they can take in at a glance. Write for someone who has not read the transcripts.

- **One line per session:** its label, what it is doing now in plain words, and whether it is on track. No jargon, no internal step names, no narration of every tool call.
- **Nothing changed:** one line with the time.
- **Problems:** for each, one or two sentences on what is wrong and why it matters, with the evidence (file, commit or short quote). Then the steer, if one is warranted.
- **Nits:** one line each, no steer.

## Steering

Suggest a steer only when the deviation costs more than the interruption. A steer costs the session tokens and attention too. Do not steer work that is going fine.

Write the steer as a blockquote the user can copy and paste into the session as is. Name the session it is for on the line above. The steer is addressed to the session's agent and stands on its own: what is wrong, the evidence, the direction or rule it breaks, what to do instead, and when to stop. No lecture, no history, no pressure.

For example:

For **Work: retry queue**:

> Drop the retry backoff in `internal/server/queue.go`. Nobody asked for retries, and AGENTS.md says to build none that no requirement needs. Fail the send clearly instead, rerun `make test-go`, and continue with the plan.

When the problem is a decision only the user can make, such as a conflict between the user's directions and `AGENTS.md`, a change to what the user gets, stopping or restarting a session, or anything destructive, ask the user the question instead of drafting a steer.

## Pacing

After each update, start a background `sleep <interval>` with `shell` and end your turn. Its completion starts the next check. This skill uses sleep for nothing else.

- **Notify:** call `notify_user` when an update carries a steer or a question.
- **When the work finishes:** report what landed against the budget, what was flagged and whether it was resolved, and what is left. Notify the user and stop watching.
