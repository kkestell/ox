# Make every check pass reliably

## Goal

Every check Ox has should pass on `main` whenever the code is correct. One run
of each check on `main` at d554cc0:

- `make test`: passed. Two of its tests fail intermittently under load:
  - #301: `TestViewImage/absolute_path` failed 2 of 1,500 runs (10 parallel
    copies of the test binary, `-race`) with `TempDir RemoveAll cleanup: …/002:
    directory not empty` and `…/002/ur: directory not empty`.
  - #254: `TestWorktreeCreationsInTwoWorkspaces` failed 2 of 1,000 runs, and 2
    of 1,500 more, the same way. With the message printed, it reads
    `create worktree: Preparing worktree (checking out 'ox/7n86FJDX94K')`
    `fatal: failed to read .git/worktrees/DMeBaEmijFM/commondir: Undefined error: 0`.
- `make mac-test`: passed.
- `apple/iOS/test.py`: fails every run at `PhoneUITests.swift:27` (#328).
- `make live`: `TestLiveUr` failed at `live_test.go:1463` waiting for the
  generated title, after the log line `title: OpenRouter 429 Too Many Requests:
  Provider returned error`. Its rerun passed.

Causes:

- **#301 is a test defect.** `run.launch`'s cleanup in `internal/ur/ur_test.go`
  calls `Stop`, which sends `ur` SIGTERM and returns without waiting.
  `absolute_path` returns at the tool result, while `ur` is still recording the
  turn: `conversation.append` (`internal/ur/engine/conversation.go`) runs
  `MkdirAll` and appends to `<dir>/ur/<token>.jsonl`, so it can recreate the
  directory Go's `TempDir` cleanup is removing. The `002` directory is
  `filepath.Join(t.TempDir(), "ur")`, `ur`'s conversation directory. With the
  cleanup also waiting on `Reaped`, 3,000 runs under the same load passed.
  oxd itself waits on `Reaped` wherever a directory goes away after a stop
  (`discardUnpublished`, delete).
- **#254 is a defect in `oxd`.** `git worktree add` reads every registered
  worktree's admin files (`.git/worktrees/<name>/commondir`) and dies on one
  that a concurrent `git worktree add` in the same repository has created but
  not yet written. `oxd` runs `addWorktree` for each creation off `Server.mu`,
  so two creations in one repository run their adds at once. Normal use reaches
  it: an orchestrating session starting several worktree sessions at once, or
  two new worktree sessions in one repository. The second creation fails with
  git's error, against **Worktrees**, which promises failure only when Ox
  cannot make the worktree.
- **#328 is a test defect.** The iPhone file viewer is a `UITextView`
  (`SourceView`), which XCUITest exposes as a text view whose value is
  `Hello from Ox.\n`, not as static text. The failure's UI hierarchy shows
  `TextView … value: Hello from Ox.\n`.
- **`TestLiveUr`'s failure is #52.** `client.post` in
  `internal/ur/engine/stream.go` makes one attempt, so a 429 or 5xx from
  OpenRouter, or a connection error before the response starts, ends a turn
  or a title request at once. Ur retries those, as the OpenAI and Anthropic
  SDKs do by default.

Resolves #52, #254, #301, and #328.

## Related code

- `internal/server/worktree.go` — `addWorktree`, `discardWorktree`,
  `removeWorktree`: every git command Ox runs against a repository's worktree
  registrations.
- `internal/server/create.go` — `createTopLevel` calls `addWorktree` off
  `Server.mu`; `abandonWorktree` calls `discardWorktree`.
- `internal/server/session.go:403` — delete calls `removeWorktree` on its own
  goroutine.
- `internal/server/worktree_test.go` — `gitGate` holds `git worktree add` until
  the test opens it; `TestWorktreeCreationsWithOneID` and
  `TestWorktreeCreationsInTwoWorkspaces` hold two adds at once with
  `waiting(2)`.
- `internal/ur/ur_test.go` — `run.launch` registers the cleanup that stops the
  agent.
- `apple/iOS/Tests/PhoneUITests.swift` — the iPhone UI test.
- `apple/Sources/Ox/SourceView.swift` — the file viewer's `UITextView`.
- `internal/ur/engine/stream.go` — `client.post`, the one place Ur posts to
  OpenRouter, for turns (`engine.request` in `turn.go`) and for `ur -ask`
  (`client.ask`, run from `main.go`), which titles sessions.
- `internal/ur/engine/turn.go` — `finish` cancels the turn's context on an
  interrupt, and `onStreamed` ignores a `streamed` event of a turn that has
  ended.

## Decisions

- **One lock for worktree git commands.** A package-level `sync.Mutex`,
  `worktreeGit`, in `internal/server/worktree.go` serializes Ox's git commands
  that read or change a repository's worktree registrations. It is
  process-wide because the race is in each repository's `.git/worktrees`, which
  any creation, discard, or removal in `oxd` can touch; one lock for all
  repositories is simpler than a lock per repository and costs only that
  creations in different repositories wait for each other's checkout.
  - `addWorktree` takes it after its two `rev-parse` calls, which read no
    worktree registrations, and holds it to its return, so its own discards on
    failure run under it.
  - `discardWorktree` runs with the caller holding it; `abandonWorktree` takes
    it around its call.
  - `removeWorktree` takes it for its whole body.
- **Ownership:** `worktreeGit` is never held with `Server.mu`: every caller
  already runs git off `Server.mu`. It is held only for the git commands and
  file copies of one creation, discard, or removal, and releases on every
  return. The user-visible behavior that needs it is **Worktrees**: concurrent
  worktree creations in one repository both succeed. Its race is the one it
  removes; it adds no cleanup. A git command the user or an agent runs in the
  repository at the same moment is outside it.
- **Requirements:** **Worktrees** and **Sessions can start top-level
  sessions** (each in its own new worktree) hold through concurrent creations: each creation makes
  its worktree, or fails with a reason other than another creation running.
  **Deleting a session**'s worktree removal is serialized with creations and
  otherwise unchanged. **Ur sessions** changes as Requirement changes gives.
  **Session labels** holds: a title that fails after its retries, or past
  the title limit, leaves the first-prompt label, as now. **Stop** holds for
  Ur during a retry's wait.
- **#301's fix is in the test.** `run.launch`'s cleanup waits on
  `a.Reaped()` after stopping, for every Ur test. `Stop` kills `ur` after
  `killAfter`, so the wait ends.
- **#328's fix is in the test.** The test finds the file viewer by its value,
  `app.textViews.matching(NSPredicate(format: "value == %@", "Hello from Ox.\n")).firstMatch`.
- **Ur retries a transient OpenRouter failure (#52).** `client.post` makes up
  to three attempts of the same body. It retries when:
  - OpenRouter answers 429 or any 5xx status, or
  - `http.DefaultClient.Do` fails, so no response started, and the context
    is not done.

  It retries nothing once a 200 response has begun: a mid-stream error
  chunk, a cut connection, or an unfinished stream ends the turn as now, since
  the deltas already streamed are saved and published. Any other status fails
  at once with `statusError`, as now. Each refused response's body is read for
  `statusError` and closed before the wait; the last attempt's error is the
  one returned.
  - **Wait:** before the second attempt 500 ms, before the third 1 s, the
    OpenAI SDK's default schedule without its jitter. A `Retry-After` header
    of whole seconds or an HTTP date, from 0 to 60 seconds away, replaces
    that wait, as both SDKs honor it up to 60 seconds; any other value is
    ignored. A helper in `stream.go`, `retryDelay(resp, attempt)`, decides
    it.
  - **Both callers get it:** turns and `ur -ask` both go through `post`, so a
    title request retries the same way within oxd's one-minute title limit,
    which still bounds it (`titleLimit` kills `ur -ask`).
  - **What the user sees:** nothing new. The turn stays running, with no
    update, until an attempt streams or the last one fails; the failure
    result is the last attempt's error, worded as now. Each retry writes one
    stderr line, `OpenRouter <error>; retrying in <delay>`, which oxd logs
    under the session's ID.
  - **Interrupt and stop:** the wait selects on the request's context and
    `time.After`. An interrupt runs `finish`, which cancels the turn's
    context, and a stop cancels it in `engine.stop`; the wait returns the
    context's error, and `onStreamed` ignores the `streamed` event of the
    ended turn. The interrupt answers at once, as it does mid-request.
- **Ownership (retry):** the retry's only state is the attempt counter and
  timer local to one `post` call, on the request goroutine `engine.request`
  already starts; nothing outlives the call. The user-visible behavior that
  needs it is **Ur sessions** and **Session labels**: a turn or title survives
  a brief rate limit or OpenRouter outage. Its races: an interrupt or stop
  during the wait, settled above by the context; and a request OpenRouter
  accepted before a 5xx or a dropped connection, which a retry sends again
  and OpenRouter may bill twice, though the conversation holds it once since
  nothing is saved before a response streams. Its cleanup: each refused body
  closed before the wait. The commit body states these.

## Check your assumptions

1. **Ur retries a transient OpenRouter failure.** Changed, by the user's
   decision: Ur retries a request OpenRouter refuses with 429 or a 5xx, or
   that fails to connect before the response starts, twice with short
   backoff, honoring `Retry-After`, for turns and titles; a failure after the
   stream has started is not retried. Resolves #52. Its requirement text is
   under Requirement changes, for the user's approval.

## Test plan

- Concurrent worktree adds never overlap (server): `gitGate` takes the git
  command it holds, and records an overlap whenever a `git worktree add` starts
  while another is running; a cleanup it registers fails the test on an
  overlap. `TestWorktreeCreationsWithOneID` and
  `TestWorktreeCreationsInTwoWorkspaces` hold `rev-parse --show-prefix`, the
  first git command a creation runs after admission, so `waiting(2)` still
  means both creations were admitted before either publishes; released
  together, their adds overlap without `worktreeGit`. The other `gitGate` users
  hold `worktree add` as now.
- Both tests print the refused creation's error message instead of the
  response's error pointer.
- #301 (Ur): no new test; the changed cleanup applies to every Ur test.
  The work log records a bounded load loop: `go test -race -c` the
  `internal/ur` package, then 10 parallel copies of the binary, run by its
  absolute path, with `-test.run 'TestViewImage/absolute_path' -test.count=300`.
- #254 (server): the work log records the same load loop on the
  `internal/server` test binary with
  `-test.run '^TestWorktreeCreationsInTwoWorkspaces$' -test.count=150`, and
  with `TestWorktreeCreationsWithOneID`.
- #328 (iPhone): `apple/iOS/test.py <simulator-id>` passes.
- Retries (Ur, `internal/ur/ur_test.go`, against the existing OpenRouter
  stand-in; a refused attempt sends `Retry-After: 0` so the test does not wait):
  - In the request-failure table, the two 502 cases that check
    `statusError`'s wording become a status Ur does not retry (400), so they
    still make one request.
  - A new `TestRetry` with subtests built on `start`:
    - **429 then success:** the first request answers 429, the second
      streams `ok`; the turn's result is `ok`, the two recorded bodies are
      equal, and no error update comes before the result.
    - **5xx every time:** 503 to every request; the turn fails with
      `OpenRouter 503 Service Unavailable` after exactly three requests, and
      the next send's request follows them.
    - **Connection error before the response:** the first request's handler
      panics with `http.ErrAbortHandler` before writing; the second streams
      `ok`, which is the result.
    - **Interrupt during the wait:** the first request answers 429 with
      `Retry-After: 30`; `interrupt` answers within its bound, and the next
      send's request is that send's, with roles `user, user`, not a retry.
  - The table's "mid-stream error chunk", "cut connection", and "unfinished
    stream" cases keep one request each, which shows a failure after the
    stream started is not retried.
  - `TestAsk`: a model the stand-in refuses with 429 once and then answers
    returns its reply.
- `make live`'s `TestLiveUr` titles its session through a rate limit.

## Implementation plan

1. `internal/server/worktree.go`: add `worktreeGit` with a comment naming the
   git race it prevents; take it in `addWorktree` after the `rev-parse` calls
   and in `removeWorktree`; state in `discardWorktree`'s comment that the
   caller holds it.
2. `internal/server/create.go`: `abandonWorktree` takes `worktreeGit` around
   `discardWorktree`.
3. `internal/server/worktree_test.go`: give `gitGate` the held command and the
   overlap check; hold `rev-parse --show-prefix` in the two concurrent-creation
   tests and `worktree add` in the rest; print error messages in their
   `Fatalf`s.
4. `internal/ur/ur_test.go`: `run.launch`'s cleanup waits on `a.Reaped()`.
5. `apple/iOS/Tests/PhoneUITests.swift`: find the file's text by the text
   view's value.
6. `internal/ur/engine/stream.go`: the retry loop in `client.post` and
   `retryDelay`, as Decisions describes.
7. `internal/ur/ur_test.go`: `TestRetry`, the table's 502 cases, and the
   `TestAsk` case.
8. `docs/architecture.md`: add `worktreeGit` to the state ownership and
   locking table, and say in **Worktrees** step 2 that creation holds it.
9. `docs/functional-requirements.md`: the approved **Ur sessions** text.
10. The commit body names the lock's and the retry's user-visible need, races,
    and cleanup, as `AGENTS.md` requires.

## Requirement changes

- **Changed:** **Ur sessions.**
  - Old: "Ur chats through OpenRouter with the user's OpenRouter API key,
    streaming its replies; a send to an Ur session without a key is refused
    with an error that says to set one in Settings. An Ur session parks and
    resumes its conversation like a Claude session, including a reply cut off
    partway."
  - New: "Ur chats through OpenRouter with the user's OpenRouter API key,
    streaming its replies; a send to an Ur session without a key is refused
    with an error that says to set one in Settings. When OpenRouter turns a
    request away as rate-limited or with a server error, or cannot be reached,
    before a reply starts, Ur tries it twice more after a short wait, or after
    the wait OpenRouter asks for, before the turn or title fails with
    OpenRouter's reason. An Ur session parks and resumes its conversation like
    a Claude session, including a reply cut off partway."

## Documentation updates

- `docs/architecture.md`: the new lock, its scope, and that it is never held
  with `Server.mu`.
