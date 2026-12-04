# Structural audit of recovery paths, client copies, and multi-phase operations

## Scope and evidence

The whole repository at `b515ce1` on `main`, with a clean working tree. The
history covered is `24b2b63..b515ce1`, from the
[November 30 structural audit](2026-11-30-structural-audit.md) to `main`: 107
commits, pull requests #256 to #363. Each candidate was also traced to its
origin, in any earlier history, with `git log -S` and the plans in
`agents/plans`.

This audit ran on a brief that treats every recovery path, retry, client-chosen
ID, client copy of `oxd`'s state, "existing" answer, reconcile step, and
operation that drops a lock between phases as suspect, kept only if a
requirement needs it and no simpler structure meets that requirement. Session
creation (#289, #260) is being redesigned on its own branch, where `oxd`
assigns session IDs and `session/create` carries the first prompt; this audit
raises nothing that redesign covers.

Read for earlier dispositions: every structural audit in `agents/audits/`,
chiefly the November 30 audit, whose F2 (a session's lifecycle in separate
fields) and F3 (the page keeps a sent prompt until the agent takes it) this
audit reconsiders as F4 and F6; the reviews in scope, and those of the changes
each structure came from; and all `bug` issues, open and closed. The November 30
audit's one `Plan` finding, F1 (#289), is the creation redesign and is still
open.

Gaps:

- No live Claude Code run. F1 rests on a Go probe with the fake harness and on
  the source; Claude's stop drops a turn the same way, through the same
  `session.stop`.
- The Mac and iPhone UI were not run. F2, F6, and F7 rest on the source and on
  `StoreTests` run with `swift test`.

## Summary

| ID | Cost   | Action   | Title                                                                         | Places |
| -- | ------ | -------- | ----------------------------------------------------------------------------- | ------ |
| F1 | Medium | Plan     | Delete and archive stop a session and remove its worktree in different orders | 9      |
| F2 | Low    | Plan     | Ox.app chooses the ID of each prompt it sends                                 | 8      |
| F3 | Low    | Rejected | Archive holds every family member's goroutine                                 | 3      |
| F4 | Low    | Rejected | Some session fields are guarded by Server.mu, not owned by the goroutine      | 7      |
| F5 | Low    | Rejected | Archive removes the worktree folder and start makes it again                  | 5      |
| F6 | Low    | Rejected | Ox.app infers a dropped prompt from its absence                               | 4      |
| F7 | Low    | Rejected | Ox.app's Store holds requests in flight and predicts oxd's refusals           | 6      |
| F8 | Low    | Rejected | Server operations that drop Server.mu between phases                          | 9      |
| F9 | Low    | Rejected | Behavior Ox.app took from the web page                                        | 3      |

## F1. Delete and archive stop a session and remove its worktree in different orders

Medium · Plan

Tracked in [#364](https://github.com/kkestell/ox/issues/364).

Delete and archive do the same work: refuse a worktree that holds unsaved work,
stop the agents, wait for their processes to exit, and remove the worktree.
Each was designed on its own and decides the sequence differently.

- **When the unsaved-work check runs.** Archive checks the worktree before
  anything stops, and checks again at removal. Delete stops the agent first and
  checks only at removal. A Delete refused for uncommitted changes has already
  stopped the session's turn: the running turn ends as an exit, a pending
  prompt is dropped back to the composer, messages are dropped with notices to
  their senders, and Claude's background tasks are killed. The error then says
  nothing was deleted. Ox.app offers Delete for any session without children,
  including one that is working.
- **Where the wait happens.** Delete waits for the processes and runs git off
  the session's goroutine, and covers the gap with `deleting`, a published state
  that `start`, `destroy`, `checkStarterLocked`, `report`, `reportersLocked`,
  and `readyLocked` each check. Archive waits on the goroutine, so requests to
  the archived session, and a `list_sessions` that read the family before its
  flags were set, wait for the reap (up to the 10-second kill) and the removal.

Each choice was a reasoned answer to one problem. The
[session worktrees plan](../plans/2026-11-22-session-worktrees.md) ran Delete's
check after the stop so that "nothing restarts the agent between the check and
the removal". Its review's F1
([2026-11-24](../reviews/2026-11-24-session-worktrees.md)) found that waiting on
the goroutine broke **Independent sessions**, since `list_sessions` posts to
every session, and moved the wait off it, which made `deleting` a state other
code must check; #187 then moved `deleting` under `Server.mu` after reports were
dropped. The [archive plan](../plans/2026-12-03-archive-removes-worktree.md)
answered the first reason differently, with a check before the stop and a
second at removal, and chose to block the goroutine because "this replaces any
`removing` flag". Both reasons still hold. Neither answer was carried to the
other operation, so the rule is decided twice.

### Places

- `internal/server/session.go:403-438` — `destroy` sets `deleting`, stops the
  agent, then waits for the processes and removes the worktree off the
  goroutine.
- `internal/server/session.go:445-473` — `finishDelete` takes a refusal back on
  the goroutine and leaves the session parked.
- `internal/server/session.go:311` — `start` refuses while `deleting`.
- `internal/server/archive.go:76-90` — archive's check of the worktree before
  any stop, with the family held.
- `internal/server/archive.go:91-110` — archive stops, waits for the processes,
  and removes the worktree on the goroutine.
- `internal/server/worktree.go:285-299` — `unsavedWork`, the check only archive
  runs before stopping.
- `internal/server/worktree.go:354-389` — `removeWorktree`, the check both run
  at removal.
- `internal/server/create.go:270-278` — `checkStarterLocked` refuses a
  `deleting` caller.
- `internal/server/report.go:86, 118, 133` — `report`, `reportersLocked`, and
  `readyLocked` read `deleting`.

### Defects

- Review F1 of [session worktrees](../reviews/2026-11-24-session-worktrees.md):
  Delete's wait on the goroutine held up other sessions' `list_sessions`. The fix
  moved the wait off the goroutine and added `deleting`, which every reader
  checks.
- #187: a refused delete dropped reports, because `deleting` was outside
  `Server.mu`. The fix moved it under the lock, another guard on the same
  in-between state.
- Reachable now: a refused Delete stops the turn it refuses to delete (Evidence
  below). No issue records it.

### Evidence

A temporary Go test in `internal/server` with the fake harness: a worktree
session sent `wait 5000`, reached `running`, and got an untracked file in its
worktree; `session/destroy` returned `-32004` `worktree has uncommitted
changes`, and the session's updates by then were `exited` (`stopped`) and
`parked`, with `session/get` reporting `parked`. The test was removed. The
archive order and its on-goroutine wait are traced in the source above.

### Replacement

One sequence for ending a session's processes and removing its worktree, which
Delete and archive both call: the unsaved-work check before anything stops, so a
refusal changes nothing; a state under `Server.mu` that marks the members as
ending, which `start`, unarchive, and a second Delete or archive refuse; the
stop; the wait for the processes and the removal, with the second check, off
the goroutine; and the outcome posted back. Delete then deletes the row; archive
keeps it archived.

It removes Delete's stop-before-check, archive's blocking of its goroutine for
the reap and the removal, and the second design of the same wait. Whether the
ending state is `deleting` widened or a new value, and whether archive's hold
(F3) is still needed once its members are marked under the lock, are for the
plan. It touches `destroy`, `finishDelete`, `archive`, `unsavedWork`'s callers,
and `TestWorktreeDelete`, `TestWorktreeArchive`, and `TestLifecycle`. It changes
what the user sees in one place: a Delete refused for unsaved work leaves the
session running as it was. #319 (Delete refused for a moved repository) is a
separate defect and stays open.

## F2. Ox.app chooses the ID of each prompt it sends

Low · Plan

Tracked in [#365](https://github.com/kkestell/ox/issues/365).

A prompt in `oxd`'s queue and history is `oxd`'s entity, but Ox.app chooses its
`message_id`: `Chat.take` mints a random base58 ID, `session/send` carries it,
and `oxd` uses it as given when it is well formed. `oxd` does not check it for
uniqueness, so two prompts can share an ID if a client repeats one. To mint IDs
`oxd` accepts, Ox.app carries its own copy of `oxd`'s ID format, a base58
encoder that must agree with `internal/server/id.go`.

The ID came from the web page. The
[optimistic UI plan](../plans/2026-11-23-optimistic-ui.md) (commit `d079e3a`)
gave `session/send` "an optional `message_id`" so that "its pending bubble and
`oxd`'s `prompt_queued` name the same prompt and the page never shows both":
`prompt_queued` reaches the client before `session/send`'s reply, which
already returns the ID. Ox.app ported it with the rest of the composer (#314).

That reason no longer needs a client-chosen ID. `oxd` refuses a user prompt
while any input is queued (**One prompt at a time**), so while Ox.app's send is
in flight, a queued prompt from no session is the one `oxd` accepted, or another
client's, in which case Ox.app's is refused. Ox.app can show `oxd`'s row in
place of its own from that moment and take the ID from the reply. Claude and Ur
take or drop an input only on a later event, after the reply; the fake harness,
which takes it at once, is already covered by the reconcile at the reply.

A client-chosen key is the one structure that would let Ox.app learn the fate of
a send whose reply was lost. Ox.app does not use it for that: a send cut off by
a lost connection returns its prompt to the composer with an error, as **Send
cut off** describes, and only a send `oxd` has answered is reconciled with the
next snapshot. On iPhone this path is reached whenever the app leaves the
foreground with a send in flight, since `suspend` fails every request at once.
Removing the client's ID keeps that requirement as it is.

### Places

- `internal/server/methods.go:504, 513-516` — `session/send`'s `message_id`
  and its format check.
- `internal/server/session.go:159-161` — `sendPrompt` uses the client's ID, or
  generates one.
- `internal/server/id.go:39` — `isID`, which exists for the client-chosen
  `message_id` and `session_id`.
- `apple/Sources/OxKit/Chat.swift:88` — `take` mints the outgoing prompt's ID.
- `apple/Sources/OxKit/Chat.swift:115-132` — `newID` and `encodeID`, Ox.app's
  copy of `oxd`'s ID format.
- `apple/Sources/OxKit/Store.swift:615-623` — `send` sends the minted ID.
- `apple/Sources/Ox/TranscriptView.swift:315` — the pending row hides when
  `oxd`'s queue holds the minted ID.
- `docs/protocol.md:34` — `message_id` is "chosen by the client or returned by
  `session/send`".

### Defects

None. The finding rests on the second authority for `oxd`'s IDs and on a reason
that no longer holds.

### Evidence

Traced in the source: `sendSession` passes `input.MessageID` to `sendPrompt`,
which uses it when it is not empty, and nothing compares it with the IDs the
session already holds. `claude.Agent.Send` and `ur.Agent.Send` accept the input
and take it only on a later event; `fake.Agent.Send` takes it at once.
`StoreTests.lostConnectionFailsASendAndReturnsItsText` and
`acceptedPromptReconcilesAtTheNextSnapshot` pass and show the two rules for a
cut-off and an answered send.

### Replacement

`oxd` assigns every `message_id`; `session/send` takes none and returns the ID
as it does now. Ox.app's outgoing prompt has no ID until the reply, shows until
`oxd`'s queue holds a user prompt, and then matches `prompt` and
`prompt_cancelled` by the replied ID.

It removes `session/send`'s `message_id`, `sendPrompt`'s two ID sources, and
Ox.app's minted prompt IDs. Once the creation redesign removes the
client-chosen `session_id`, it also removes `isID` and Ox.app's base58 encoder;
an attachment's local ID can be any unique string. It touches `sendSession`,
`Chat`, `Store.send`, `TranscriptView`'s pending row, the protocol, and the
Store and server tests that send an ID. It changes nothing the user sees.

## F3. Archive holds every family member's goroutine

Low · Rejected

`archive` walks the family breadth-first, dropping `Server.mu` between levels,
and holds each descendant's goroutine with a channel it later releases, so no
member starts between the check that the family is free and the flags. Each
hold hands back the member's exiting processes through a channel of channels.
It has the shape of coordination machinery that `AGENTS.md` says should prompt
a redesign.

### Places

- `internal/server/archive.go:16-44` — `held` and `hold`.
- `internal/server/archive.go:62-111` — the walk, check, release, and reap.
- `internal/server/session.go:300-308` — `startForInput`, the start it
  excludes.

### Defects

None since it was introduced with archiving (`15d5cc5`, November 20), through
auto-archive (#223), its removal (#347), and worktree removal (#356).

### Evidence

Traced in the source. The walk reads all children: a child is created only on
its parent's goroutine, which is held or running the archive when its children
are read. Posts go only from ancestor to descendant, so two archives in one
family cannot wait on each other.

### Replacement

Rejected. **Archiving a session** refuses unless every member is free, all or
nothing. Each member's busy state is owned by its goroutine, and a member moves
from free to busy on that goroutine, after it reads `archived`. The only other
ways to make the check and the flags atomic are to start harnesses under
`Server.mu`, which `AGENTS.md` forbids, or to let a member start in an archived
family and stop it afterwards, which allows the state the design forbids. Both
cost more than the hold. F1's plan may revisit it if marking members under the
lock leaves the hold with nothing to do.

## F4. Some session fields are guarded by Server.mu, not owned by the goroutine

Low · Rejected

`AGENTS.md` says a session's state is owned by its goroutine and reached by
posting. `archived`, `pinned`, `state`, `title`, `firstLine`, `deleting`,
`worktreeBranch`, and `reporting.reports` are instead guarded by `Server.mu`.
The November 30 audit's F2 rejected this as separate facts with separate owners;
its reason partly rested on the design as given, so it is reconsidered here.

### Places

- `internal/server/session.go:45-68` — the fields and their rules.
- `internal/server/session.go:487-517` — `update` writes `state` under the lock.
- `internal/server/title.go:73-85, 123-132` — `title` and `firstLine`.
- `internal/server/archive.go:117-131, 167-193` — `worktreeBranch` and
  `archived`.
- `internal/server/methods.go:645-683` — `pinned`, set on the request's
  goroutine.
- `internal/server/report.go:83-90, 132-143` — reports and readiness.
- `internal/server/methods.go:335-337` — `infoLocked`, which lists them.

### Defects

#187 (November 27), fixed by moving `deleting` under the lock. None since.

### Evidence

Traced in the source. Each field is a fact other code reads together with
membership, in one critical section: `workspace/list`, report readiness across a
family, and `list_sessions`' filter. Every field but `archived` and `pinned` has
one writer, its own goroutine, which writes under the lock. `archived` is written
for a family by the archiving goroutine while it holds the members (F3);
`pinned` belongs to the listing and no goroutine reads it.

### Replacement

Rejected. Reading these by posting to each session would make `workspace/list`
and report delivery wait on every session's goroutine, which breaks
**Independent sessions**. They are a published projection of the goroutine's
state, written by their owner. `AGENTS.md`'s ownership rule does not describe
that projection; the gap is in the rule's wording, not the code.

## F5. Archive removes the worktree folder and start makes it again

Low · Rejected

Archiving a top-level worktree session removes its folder; a start finds the
folder gone and makes it again. The branch to make it from has three sources,
tried in order: a stale git registration, the branch stored at archive
(`worktreeBranch`), and the name Ox gave it. The removal reads the registration
and folder live, so it finishes an earlier removal and clears the registration
of a folder removed by hand.

### Places

- `internal/server/archive.go:107-131` — the stored branch, written before the
  removal.
- `internal/server/worktree.go:354-389` — `removeWorktree`, with its cases for a
  folder or workspace already gone.
- `internal/server/worktree.go:391-440` — `restoreWorktree` and its three branch
  sources.
- `internal/server/worktree.go:335-345` — `clearMissingWorktree`.
- `internal/server/session.go:351-370` — `runDirectory`, which falls back to
  the workspace when the branch is gone.

### Defects

F1 of the [archive review](../reviews/2026-12-03-archive-removes-worktree.md):
a renamed branch sent the session to the workspace. The fix added the stored
branch. Renaming is normal use; this repository's own workflow renames each
worktree's branch.

### Evidence

Traced in the source and the archive plan. Each source serves one case: the
stored branch serves a branch renamed and then archived, the registration a
branch renamed and then removed by hand, and the default name a folder removed
by hand and pruned before any archive.

### Replacement

Rejected. **Archiving a session** requires the folder removed, because worktrees
piled up while only Delete removed them; **Working directory** requires a start
to make it again, including after a folder removed by hand. Both requirements
were approved for the problems the plan names, not as workarounds for an Ox
structure. Removal and restore run on different goroutines, but an archived
member cannot start and unarchive waits for the archive (F1 covers that wait).
The branch's three sources cost a few lines each.

## F6. Ox.app infers a dropped prompt from its absence

Low · Rejected

After a reconnect, `Chat.reconcile` keeps the outgoing prompt when the snapshot
queues it, ends it when the history shows it taken, and otherwise treats it as
dropped and returns it to the composer. `oxd` never says "dropped" in a snapshot;
the client infers it. The November 30 audit's F3 rejected this partly because the
page-chosen ID "leaves nothing to drift", a reason that rests on the design F2
replaces, so it is reconsidered here.

### Places

- `apple/Sources/OxKit/Chat.swift:105-112` — `reconcile`.
- `apple/Sources/OxKit/Store.swift:1307-1311` — on the selected session's
  snapshot.
- `apple/Sources/OxKit/Store.swift:1330-1334` — on `session/send`'s reply.
- `apple/Sources/OxKit/Store.swift:1114-1119` — `prompt` and
  `prompt_cancelled` settle it live.

### Defects

On the page: F16 of the
[November 24 review](../reviews/2026-11-24-go-and-typescript-review.md), a stale
phase read in `reconcilePrompt`, specific to Solid's signals. None in Ox.app.

### Evidence

Traced in the source. Every input `oxd` accepts is queued, taken, or dropped,
and `session/get` returns the queue and the history of taken prompts in one
response, so absence from both is dropped, including a queue lost when `oxd`
stopped. `oxd` deletes a dropped prompt's images, so the outgoing copy holds the
only images the composer can get back.

### Replacement

Rejected. The inference follows from `oxd`'s own invariant; recording
`prompt_cancelled` in the history would state the same fact in a second place.
The copy holds only what `oxd` discards. It does not depend on who chooses the
ID: with F2, it matches by the replied ID.

## F7. Ox.app's Store holds requests in flight and predicts oxd's refusals

Low · Rejected

`Store` (1,380 lines) holds, beside `oxd`'s listing and the selected transcript,
each session's one request in flight, the sidebar's actions in flight, the
OpenRouter key's change in flight, approval answers in flight, and predictions of
which actions `oxd` would refuse (`canArchive`, `canDestroy`, `canUnarchive`,
`canConfigure`, `canRemoveWorkspace`). It drops the selected session's updates
while `session/get` is pending.

### Places

- `apple/Sources/OxKit/Store.swift:1048-1080` — `apply`, which drops updates
  for a transcript that is loading.
- `apple/Sources/OxKit/Store.swift:541-575` — `free`, `canSend`, `canStop`,
  `canConfigure`.
- `apple/Sources/OxKit/Store.swift:930-982` — the sidebar's predictions and
  `busy`.
- `apple/Sources/OxKit/Store.swift:1135-1170` — `failRequests`.
- `apple/Sources/OxKit/Store.swift:1229-1241` — approval answers, including
  `.accepted`.
- `apple/Sources/OxKit/Chat.swift:17-33` — `ChatRequest`.

### Defects

None in Ox.app attributed to these.

### Evidence

Traced in the source and the protocol. `session/get` includes every update sent
before its response, so dropping them while it is pending loses nothing. `oxd`
handles each request on its own goroutine and "requests sent without waiting for
earlier responses can run in any order", so one request in flight per session is
what keeps a send, a setting change, and a Stop in the user's order. The
predictions serve **Menus**; every refusal still comes from `oxd` and is shown.
`ApprovalAnswer.accepted` handles a reply that precedes `approval_answered`,
which no harness produces: Claude, Ur, and the fake each publish
`approval_answered` before `Approve` returns, so the update always comes first
and the `.accepted` branch never runs.

### Replacement

Rejected. Each piece is either Ox.app's own fact, a request in flight, or what a
requirement asks Ox.app to show before `oxd` answers (**Actions show at once**,
**Menus**). The `.accepted` case is dead in practice and permits no wrong state;
it costs one enum case. Creation's recovery (`recover`, `recoverIfCreated`) is
out of scope.

## F8. Server operations that drop Server.mu between phases

Low · Rejected

`Server.mu` is released mid-operation in `createTopLevel`, `addChild`,
`destroy`, `runDirectory`, `tellDropped`, and most MCP tools.

### Places

- `internal/server/create.go:32-91` — `createTopLevel`: admit, worktree and
  launch, publish.
- `internal/server/create.go:185-211` — `addChild`: check, launch, publish.
- `internal/server/session.go:403-438` — `destroy` (F1).
- `internal/server/session.go:351-370` — `runDirectory`.
- `internal/server/session.go:537-553` — `tellDropped`.
- `internal/server/mcp.go:85-87, 324-327, 559-561, 630-632, 660-662` — tool
  calls that look up a session, then post to it.
- `internal/server/mcp.go:480-487, 503-507` — `create_top_level_session`'s
  lookups and checks.
- `internal/server/methods.go:208-211` — `onSession`.
- `internal/server/report.go:148-156` — `familyChangedLocked` posts after the
  lock.

### Defects

None in scope.

### Evidence

Traced each. Most look up a session pointer and then post to it; `post` reports a
session that has ended, which each caller answers as not found. The
check, launch, publish operations recheck under the lock at publication what can
change meanwhile: shutdown, the workspace, and the ID. `addChild`'s checks hold
because only the parent's goroutine creates its children and the parent is
running a tool call. `runDirectory` reads the worktree's branch, which only an
archive writes, while no member can start. The in-between states are an
admitted creation, counted for `Close`, and `deleting` (F1).

### Replacement

Rejected. No other request can observe or collide with an in-between state
except through the checks above; the cases that reach a client-chosen session
ID are the creation redesign's.

## F9. Behavior Ox.app took from the web page

Low · Rejected

Ox.app's composer and store were ported from the deleted page
(`cmd/ox/web`), which worked around reloads, `localStorage`, and tabs.

### Places

- `apple/Sources/OxKit/Store.swift:902-918` — `recover` and
  `recoverIfCreated`, from the page's lost-creation recovery.
- `apple/Sources/OxKit/Chat.swift:88` — the page-chosen `message_id` (F2).
- `apple/Sources/OxKit/Store.swift:1157-1159` — a cut-off send returns to the
  composer, from **Send cut off** (`099f708`, November 19).

### Defects

None beyond those above.

### Evidence

Searched Ox.app for the page's concepts (reloads, storage, tabs, page-only
phases) and traced each ported path to its origin.

### Replacement

Rejected as a finding of its own. Creation's recovery is the redesign's. The
message ID is F2. **Send cut off** predates message IDs: the page could not tell
whether a cut-off send arrived, and without a client-chosen key Ox.app cannot
either, so the requirement stands. Unsent text and drafts live in memory, as
**Unsent text** says, with nothing kept from the page's storage.

## Checks run

- A temporary Go test in `internal/server` with the fake harness: a Delete
  refused for uncommitted changes had already stopped the running turn (F1).
  Removed; the working tree is clean.
- `swift test --filter` for `lostConnectionFailsASendAndReturnsItsText`,
  `acceptedPromptReconcilesAtTheNextSnapshot`, and
  `suspendingSettlesAnApprovalAnswerBeforeReconnect`: all passed (F2, F6, F7).
- Plans, reviews, commit messages, and `bug` issues read for the origins and
  defects above, with `git log -S` for each structure.
