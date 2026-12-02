# Structural audit since the November 27 structural audit

## Scope and evidence

The whole repository at `24b2b63` on `main`, with a clean working tree. The
history covered is `17356ea..24b2b63`, from the
[previous structural audit](2026-11-27-structural-audit.md) to `main`: 82 commits, pull
requests #190 to #286. The defects in scope are the `Fix` and `Record`
findings of the 31 reviews in `agents/reviews/` added in that range, the
findings of the [November 29 sweep](2026-11-29-sweep.md), and the
`bug` issues from #187 to #265.

Read for earlier dispositions: every audit in `agents/audits/`, chiefly the
[November 27 structural audit](2026-11-27-structural-audit.md), the
[workflow defect audit](2026-11-28-workflow-defect-causes.md), and the
November 29 sweep; and all `bug` issues, open and closed.

Every `Plan` finding of the November 27 audit has landed: F1 (#187) in #192,
which moved `deleting` under `Server.mu`; F2 (#188) in #191, which routes
every top-level creation through `createTopLevel`; and F3 (#189) in #190,
which reads Ox's tool names in one helper. Of the November 29 sweep's issues,
#258, #261, and #262 have closed. #257 (Working… during a tool call's input),
#259 (drafts lost across tabs and during a creation), and #260 (a refused first
prompt still creates the session) are open; F1 below is the structure behind
#260 and the creation half of #259. #108 is edited to list `ignoreUpdates`,
which the sweep's F12 said it would add and did not.

Gaps:

- No live Claude Code or `make e2e` run. F1 rests on the source and a Go probe
  against the server.
- The scroll-following fixes (#255, #267) and the open flaky Jump to bottom
  spec (#265) were read but not traced to a structure.

## Summary

| ID | Cost   | Action   | Title                                                               | Places |
| -- | ------ | -------- | ------------------------------------------------------------------- | ------ |
| F1 | Medium | Plan     | The page creates a session and sends its first prompt in two requests | 7      |
| F2 | Low    | Rejected | A session's lifecycle is held in separate fields                    | 9      |
| F3 | Low    | Rejected | The page keeps a sent prompt until the agent takes it               | 3      |

## F1. The page creates a session and sends its first prompt in two requests

Medium · Plan

Tracked in [#289](https://github.com/kkestell/ox/issues/289).

A session another session starts gets its first message inside the creation:
`createTopLevel` and `addChild` store the session, launch its harness, hand it
the message, and publish it only once the agent holds it. A session the user
starts from a draft does not. The page sends `session/create`, which stores and
publishes a parked session with no prompt, and only after its reply sends the
prompt with `session/send`. Between the two, `oxd` holds a session the user
never asked for: one with no prompt.

That gap lets the code build three wrong states:

- A first prompt `oxd` refuses, such as `/model sonnet` or one over 1 MiB, is
  refused only after the session, and its worktree, exist. The draft is gone
  and the text sits in a new, empty session's composer (#260).
- A reload while `session/create` is in flight, which lasts seconds with a
  worktree, loses the prompt: `take` emptied the composer, so the draft's
  storage mirror dropped it, and the page never sends the second request. `oxd`
  keeps an empty parked session labeled with its ID (#259, sweep F4).
- A lost `session/create` reply leaves the session created and the prompt
  unsent. The page recovers it by matching the draft's ID to a session that
  appears, returning the prompt to the composer, and asking the user to review
  the settings and send. The **Lost creation reply** requirement describes this
  recovery, which exists only because the prompt is not part of the creation.

### Places

- `internal/server/methods.go:484-514` — `createSession` takes no prompt and
  calls `createTopLevel` with no first message.
- `internal/server/methods.go:560-601` — `sendSession` holds the only checks
  of a user's prompt: text present, 1 MiB, images, and the harness's
  `CheckPrompt`.
- `internal/server/create.go:32-91` — `createTopLevel` branches on `first`:
  with it, the session is launched and holds its message before publication;
  without it, the session is stored at publication with nothing to run.
- `cmd/ox/web/src/sessionControl.ts:337-369` — `create` posts the prompt with
  `session/send` only once `session/create` has answered, and returns it to the
  composer when the reply is lost or says `existing`.
- `cmd/ox/web/src/sessionControl.ts:107-109, 254-260, 316-318` —
  `unconfirmed`, `recover`, and `recoverable`, the state of a creation whose
  prompt was not sent.
- `cmd/ox/web/src/App.tsx:235-246` — the effect that reattaches a draft to a
  session that appeared without its prompt and shows "Session recovered".
- `cmd/ox/web/src/NewSessionView.tsx:15-26` — `createDraft` gives a restored
  draft a new ID, the ID it creates its session under, and saves only the
  composer's text, which `take` has emptied while the creation is in flight.

The protocol states the split in [`session/create`](../../docs/protocol.md#sessioncreate):
"The first `session/send` starts the harness, so startup errors surface after
it."

### Defects

- #260 (sweep F6): a refused first prompt still creates the session. Open.
- #259, its F4 half (sweep F4): a reload during a creation loses the prompt and
  leaves an empty session. Open.

Both are open, so neither has been guarded yet. The sweep's action for #260
offers either a creation that carries the prompt or a shared check the create
path calls first; the shared check would guard the refusal and leave the other
two states.

### Evidence

A temporary Go test against the server with the fake harness and a
`CheckPrompt` that refuses `/model`: `session/create`, then `session/send` with
`/model sonnet`, returned `-32602` "refused slash command", and `workspace/list`
still listed the session, `parked`, labeled with its ID. The reload and
lost-reply states are traced in the source above; the sweep reproduced the
reload in a Playwright spec. The test was removed.

### Replacement

The creation carries the prompt. `session/create` takes the first prompt's
text, images, and `message_id`, checks it as `session/send` does before
admitting the creation, and passes it to `createTopLevel` as the first message,
so a page-created session is launched, holds its prompt, and is published in
one step, as every session another session starts already is. A refused prompt
then creates nothing, and a session `oxd` lists always holds the prompt it was
created with.

It removes `createTopLevel`'s branch that stores a session with no first
message, the page's second request and its ordering after the reply,
`unconfirmed`, `recover`, `recoverable`, the recovery effect in `App.tsx`, and
the lost-creation specs' use of `cutReply`, which #108 lists; the cut-off send
spec still uses it. A repeated `session/create` with the same ID still answers
`existing`, which now means the session exists with the prompt, so the page
opens it.

Cost: `session/create`'s parameters, its Go tests, `sessionControl.create`, the
draft view, and the lost-creation and refused-prompt specs. It changes what the
user sees in two places, which `/ox-plan` settles with the user: **Lost
creation reply** would open the session with the prompt sent, not returned to
the composer, and a harness that cannot launch would fail the creation, so its
error returns to the draft instead of showing in the new session. Saving a
draft under its own ID during a creation (#259's remedy for F4) is no longer
needed for the prompt; #259's F5, two tabs overwriting each other's drafts,
stays.

## F2. A session's lifecycle is held in separate fields

Low · Rejected

A session's lifecycle is spread across `archived` and `state` (guarded by
`Server.mu`), `deleting` (written by its goroutine under `Server.mu`), and
`agent` and `ended` (owned by its goroutine). Nine places check combinations of
them: `startForInput` (`session.go:311`), `start` (`session.go:322`),
`configure` (`session.go:231`), `destroy` (`session.go:387`),
`checkStarterLocked` (`create.go:268-276`), `report` (`report.go:90`),
`reportersLocked` (`report.go:122`), `readyLocked` (`report.go:137-144`), and
`familyIdleLocked` (`archive.go:100-107`). It has the shape of a state the
types allow but the design forbids.

### Places

- `internal/server/session.go:45-81` — the fields and their owners.
- The nine checks above.

### Defects

#187 (a refused delete dropped reports) came from `deleting` living outside
`Server.mu`; #192 moved it under the lock, which was the November 27 audit's
replacement. None since.

### Evidence

Traced in the source. The one forbidden combination, an archived session with
an agent, has one entrance, `startForInput`, which refuses it; `configure`
refuses an archived parked session. The other combinations are valid: an
archived session can be deleted. `TestLifecycle` (#219) runs every session role
against every destructive action in every pending state.

### Replacement

Rejected: the fields are separate facts with separate owners, and their valid
combinations are not one sequence. Folding them into one lifecycle value would
put the goroutine-owned agent under `Server.mu` or copy it there, and no defect
or reachable wrong state remains to pay for that.

## F3. The page keeps a sent prompt until the agent takes it

Low · Rejected

`Outgoing` holds a sent prompt past `session/send`'s reply, until the agent
takes it or drops it, while `oxd`'s queue holds the same prompt. It has the
shape of state copied across a boundary and kept in sync.

### Places

- `cmd/ox/web/src/sessionControl.ts:9-12, 166-192` — `Outgoing`, `restore`,
  `finishPrompt`, and `reconcilePrompt`.
- `cmd/ox/web/src/ox.tsx:273` — reconciles it on each loaded snapshot.
- `cmd/ox/web/src/ox.tsx:341` — finishes it on `prompt` and
  `prompt_cancelled`.

### Defects

None in scope.

### Evidence

Traced in the source. A dropped prompt returns to the sending page's composer
with its images as the `File` objects the user attached; `oxd` deletes a
dropped prompt's images (`session.go:506-507`) and holds none as files.

### Replacement

Rejected: the copy holds what only the page has, the attached files a dropped
prompt returns to the composer, and its matching by the page-chosen
`message_id` leaves nothing to drift.

## Checks run

- A temporary Go test in `internal/server`: a first prompt refused by
  `CheckPrompt` after `session/create` left the session listed and parked.
  Removed; the working tree is clean.
- Reviews, plans, commit messages, and `bug` issues in scope, read for the
  defects above.
