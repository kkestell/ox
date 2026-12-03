# Offer Worktree only in workspaces that are Git repositories

## Goal

In a workspace whose directory is not in a Git repository, the new-session
view offers Worktree and selects it by default, so the first prompt fails with
`create worktree: fatal: not a git repository …` until the user switches to
Local. The view should offer only Local there, and the session should run in
the workspace directory. Resolves
[#272](https://github.com/kkestell/ox/issues/272).

## Related code

- `cmd/ox/web/src/Changes.tsx` — `createListing` polls
  `workspace/list_changes` for a root on every tick of the page's clock and
  exposes its latest answer as `changes()` or `error()`.
- `cmd/ox/web/src/Workspace.tsx` — creates one listing per selection, a draft's
  root being `{ workspace_id }`, and passes it to the chat view.
- `cmd/ox/web/src/App.tsx` — `chat.view(listing, openChanges)` renders
  `NewSessionView` for a draft, without the listing today.
- `cmd/ox/web/src/NewSessionView.tsx` — `createDraft` holds the user's
  `worktree` choice (default `true`, saved with the draft); the view renders the
  Location `Select` from the fixed `locations` list and passes
  `draft.worktree()` to `control.create`.
- `cmd/ox/web/src/SettingsFields.tsx` — `Select` adds its value as an extra
  option when the value is not among `options`, so the value passed must be one
  of the offered locations.
- `cmd/ox/web/src/protocol.ts` — protocol constants such as `notFound`.
- `internal/server/changes.go` — `listChanges` returns `errNotRepository`, which
  `docs/protocol.md` (`workspace/list_changes`) documents as `-32000`
  `not a git repository`.

## Decisions

- **Source of the fact.** The issue proposes adding a Git flag to
  `workspace/list`. `oxd` already reports it: the page polls
  `workspace/list_changes` for the draft's workspace every tick, and that
  request answers `not a git repository` exactly when the directory is outside
  a Git work tree. The view reads that answer. A flag in `workspace/list` would
  be a second copy of Git's state, read once per connection, so a workspace
  that becomes a repository after the page connects (including every e2e spec
  that runs `gitRepo` after adding the workspace) would offer only Local until a
  reload. The listing follows Git within a tick in both directions, and the
  change stays in the web client: no protocol, `oxd`, or store change.
- **Construction.** Worktree is withheld only when the listing's latest answer
  is the error `not a git repository`. One derived value in `NewSessionView`,
  `location()`, is `"worktree"` when `draft.worktree()` is set and Worktree is
  offered, and `"local"` otherwise. Both the `Select`'s value and the
  `worktree` argument to `control.create` read `location()`, so the page cannot
  show Local and send a worktree creation, or the reverse. The offered options
  are derived from the same test. `draft.worktree()` stays the user's choice and
  is saved with the draft unchanged, so a draft keeps it if the directory
  becomes a repository.
- **Before the first answer, and other errors.** Until the listing first
  answers, and when it answers with any other error, both locations stay
  offered, as today. A Git repository, the common case, therefore never loses
  the Worktree choice to a slow or failing listing, and a send in a non-Git
  workspace before the first answer fails with the reason, as it does today. The
  page compares the message with a constant `notRepository` in `protocol.ts`,
  the text `docs/protocol.md` documents.
- **Requirements.**
  - *Worktrees* changes as below.
  - *New-session defaults* and *Unsent text*: a saved draft keeps its location
    choice; the view only overrides what it shows and sends while the workspace
    is not a repository.
  - *Failed creation*: the choice the draft keeps after a failure is the user's
    choice, unchanged.
  - *Lost connection*: `createPoll` keeps the last answer through a dropped
    connection, so the offered locations do not flip while the page
    reconnects, and Send is held until it has caught up.
  - *Every page in sync*: each page polls its own listing; a second page shows
    the same offer within a tick.
- **Session-started top-level sessions** (`create_top_level_session`) keep
  their default of a new worktree; see Check your assumptions.

## Check your assumptions

1. **The Worktrees requirement names the non-Git case.**
   - **Plan:** In a workspace that is not a Git repository, the Location menu
     lists only Local, and the session runs in the workspace directory. The
     requirement changes from "Before sending, the user can choose to run a new
     session in its own git worktree, the choice a draft starts with, or in the
     workspace directory." to "Before sending, in a workspace that is in a git
     repository, the user can choose to run a new session in its own git
     worktree, the choice a draft starts with, or in the workspace directory;
     in any other workspace, a new session runs in the workspace directory."
     The rest of the requirement is unchanged.
   - **Alternative:** Hide the Location menu entirely in such a workspace. The
     status line under the composer would then be empty, and nothing would say
     where the session runs.
2. **Sessions that start top-level sessions still default to a worktree.**
   - **Plan:** When an agent starts a top-level session in a non-Git workspace
     without choosing the workspace directory, the start still fails with the
     reason, and the agent tries again with the workspace directory. This change
     covers only the new-session view.
   - **Alternative:** Make the agent's default the workspace directory in a
     non-Git workspace too. Agents would not spend a failed call, at the cost of
     a second rule in `oxd` for what the page decides, and a change to the
     *Sessions can start top-level sessions* requirement.

## Test plan

All page behavior, in `make e2e`:

- New test in `cmd/ox/web/e2e/session.spec.ts`, beside "a session created in a
  worktree runs in it…": in the default (non-Git) workspace, the Location menu
  lists only Local, holds `local`, and the sent session's heading description
  is the workspace directory. No existing test covers a non-Git draft's offer.
- New test beside it: a draft opened in a non-Git workspace offers only Local;
  after `gitRepo(services.workspace)`, it offers Local and Worktree and holds
  `worktree`.
- Replace "a failed worktree creation keeps the draft's text and its Worktree
  choice", which relies on a non-Git workspace offering Worktree: run
  `gitRepo(services.workspace)` first and fail the creation with
  `hold(page, "session/create").fail(...)`, then check the text and the
  `worktree` value return with the error.
- `cmd/ox/web/e2e/drafts.spec.ts` "a draft's text and settings survive a
  reload; images do not" selects Worktree in the default workspace: run
  `gitRepo(services.workspace)` first.

## Implementation plan

1. `cmd/ox/web/src/protocol.ts`: add `notRepository = "not a git repository"`,
   commented as `workspace/list_changes`'s error for a directory outside a Git
   repository.
2. `cmd/ox/web/src/App.tsx`: pass `listing` to `NewSessionView`.
3. `cmd/ox/web/src/NewSessionView.tsx`: take `listing: Listing`; derive
   whether Worktree is offered (`props.listing.error() !== notRepository`), the
   offered options, and `location()`; render the `Select` from them; pass
   `location() === "worktree"` to `control.create`. Leave `createDraft` and the
   saved draft as they are.
4. Update and add the e2e tests above.
5. `docs/functional-requirements.md`: the *Worktrees* text, once the user
   approves it.

## Requirement changes

- **Changed:** *Worktrees*.
  - Old: "Before sending, the user can choose to run a new session in its own
    git worktree, the choice a draft starts with, or in the workspace
    directory."
  - New: "Before sending, in a workspace that is in a git repository, the user
    can choose to run a new session in its own git worktree, the choice a draft
    starts with, or in the workspace directory; in any other workspace, a new
    session runs in the workspace directory."
  - The requirement's remaining sentences are unchanged.
