# Keep the pull request list fresh in oxd

## Goal

`oxd` fetches the pull request list only when a page asks for it and the last
fetch is at least a minute old. Nothing is fetched until someone opens the Pull
requests view, the first look waits for GitHub, and the list can lag GitHub by
about a minute and a half.

When the change is done, `oxd` fetches once at startup and then every 15
seconds, whether or not any page shows the view. `github/list_pull_requests`
answers with the latest fetch; only a call made before the first fetch has
landed waits for it. The page asks `oxd` on every tick of its clock while the
view shows, so the list it shows lags GitHub by little more than 15 seconds.

## Related code

- `internal/github/github.go` — `Client`, `New`, and `PullRequests`: the cache
  (`last`, `refresh`, `maxAge`) and the request-triggered refresh this change
  replaces. `fetch` and everything beneath it stay as they are.
- `cmd/oxd/main.go:73` — builds the client with a one-minute `maxAge` and passes
  it to `run`, which owns startup and shutdown.
- `internal/server/methods.go:70` — `github/list_pull_requests` calls
  `PullRequests`; unchanged.
- `cmd/ox/web/src/PullRequests.tsx:46-52` — the view's comment and its
  `createPoll(..., 15)`.
- `cmd/ox/web/src/poll.ts` — `createPoll`, which runs only while its owner is
  mounted and pauses with the page's clock while the tab is hidden; unchanged.
- `cmd/ox/web/e2e/services.ts:56-117` — the stand-in gh and GraphQL API, whose
  state tests set after `oxd` has started.
- `cmd/oxd/main_test.go:470-494` — starts a full `oxd` with the real `PATH`, so
  the startup fetch would run the user's real `gh`.

## Decisions

- **One owner, one loop.** `github.Client` owns the cache and the goroutine
  that fills it. `github.Start(gh, api string, every time.Duration) *Client`
  starts the loop and returns the client; there is no unstarted client.
  `(*Client).Close()` cancels the loop's context, which kills a running `gh`
  through `exec.CommandContext` and aborts a running post, and waits for the
  loop to return. The loop fetches, stores the outcome, then waits for the next
  tick of a `time.Ticker` of period `every` or for cancellation. A fetch slower
  than `every` delays the next one to the following tick; fetches never
  overlap. Each fetch keeps its one-minute timeout, derived from the loop's
  context.
- **Construction.** The client holds `last atomic.Pointer[outcome]` and
  `first chan struct{}`, which the loop closes after storing its first outcome.
  `PullRequests` is `<-c.first`, then returns `c.last.Load()`'s listing and
  error. The loop stores before it closes `first`, so a reader past `first`
  always finds an outcome; the nil check and the mutex go. `outcome` loses
  `started`, which only `maxAge` read. `refresh`, `maxAge`, and `refreshLast`
  are removed.
- **Interval.** `run` in `cmd/oxd/main.go` starts the client with
  `github.Start("gh", githubAPI, 15*time.Second)` once the listener and store
  are open, passes it to `server.New`, and `defer gh.Close()`. `run` takes the
  endpoint string in place of the client. 15 seconds costs one GraphQL point per
  account per fetch, 240 of each account's 5,000 points an hour.
- **Page cadence.** `PullRequests.tsx` calls `createPoll(() => ox.listPullRequests())`,
  every tick. The answer comes from `oxd`'s cache over the local socket and
  costs no GitHub quota, so the page shows a fetch within a second of `oxd`
  storing it.
- **E2E stand-in state is set before `oxd` starts.** With the fetch at startup,
  stand-in state a test sets after `oxd` starts would not show until the next
  fetch 15 seconds later. The e2e fixtures gain a `github` option, applied by
  `startServices` before it launches `oxd`, and `Services.github`'s mutators go.
  `oxd` keeps no test-only interval flag.
- **Requirements.** *Pull request updates* changes (below). *Pull request list*
  and *GitHub sign-in* hold unchanged: the listing, groups, and errors are
  `fetch`'s, untouched. Through a page's request lifecycle: a lost reply or
  reconnect leaves `createPoll` keeping its last answer and asking again on the
  next tick; navigating away unmounts the poll and coming back shows `oxd`'s
  cache at once; a second page reads the same cache; no harness is involved.
- **Settling.** The one wait is a call before the first fetch lands. The fetch's
  one-minute timeout bounds it, and `Close` cancels it; either way the loop
  stores an outcome and closes `first`, so the call returns the listing or the
  error.
- **Ownership.** New state: the loop goroutine and its ticker, owned by
  `github.Client`; started by `run` at startup and stopped by `Close` when `run`
  returns. User-visible behavior that needs it: the list stays current with no
  page asking, and opening the view never waits after startup. Races: calls
  reading `last` while the loop stores it, handled by the atomic pointer and
  the happens-before of closing `first`. Cleanup: `Close` kills a running `gh`
  and waits for the loop. The commit body repeats this.
- **Trust boundaries.** Unchanged: `oxd` runs the same `gh` with the same
  environment and posts to the same endpoint, now on a timer.

## Check your assumptions

1. **The Pull request updates requirement.**
   - **Plan:** Ox keeps the list current on its own from the moment it starts,
     so opening the view always shows a list at most about 15 seconds behind
     GitHub, and an open view catches up within about 15 seconds. Ox asks
     GitHub every 15 seconds for as long as it runs, about 240 of each
     account's 5,000 hourly GitHub API points.
   - **Alternative:** Keep "and not at all while none does", fetching only while
     some page shows the view. Opening the view after a quiet spell would then
     show an old list, or wait for GitHub, until the next fetch.
   - Old text: "Opening the Pull requests view shows the last list Ox fetched
     at once; only the first look after Ox starts waits for GitHub. While the
     view shows on a visible page, its list catches up to GitHub within about a
     minute and a half. Ox asks GitHub at most once a minute however many pages
     show it, and not at all while none does."
   - New text: "Ox fetches the pull request list when it starts and every 15
     seconds after, whether or not any page shows it. Opening the Pull requests
     view shows Ox's latest list at once; only a look before Ox's first fetch
     has finished waits for GitHub. While the view shows on a visible page, its
     list catches up to GitHub within about 15 seconds."

## Test plan

- Startup and periodic fetch, with no call driving either (Go, `internal/github`):
  replace `TestStaleListingRefreshed` with `TestListingRefreshedOnItsOwn`.
  `Start` with a 10ms interval; the stand-in API answers its first post with
  `first` and holds each later post until the test releases it, signalling
  each arrival. The test makes no call until the second post arrives, which
  shows both the startup fetch and the timer; then a call answers `first` at
  once while that fetch is held; after release, calls reach `second`. Register
  the release with `t.Cleanup` after `newStub`, so a failed test does not hang
  the server's close. Fails on the old code, which fetches only on a call.
- Calls before the first fetch wait for it and share it; calls between fetches
  run no `gh` (Go): `TestFetchReused` with `Start(..., time.Hour)`, same
  assertions.
- A failing `gh auth status` is answered without running `gh` again until the
  next fetch (Go): `TestAuthStatusFails` with `Start(..., time.Hour)`.
- Every other `internal/github` test moves to `stub.client(every)`, which calls
  `Start` and registers `Close` with `t.Cleanup`; `TestGHMissing` does the same.
- `internal/server` `TestListPullRequests`: `github.Start(gh, ..., time.Hour)`
  and `t.Cleanup(c.Close)`.
- The page asks on every tick while the view shows (e2e, clocked): replace "the
  open view asks again after 15 seconds and not before" with "the open view
  asks again on the next tick", which runs the clock 1000ms after the first
  answer and waits for the next request. Fails on the old 15-tick cadence. Keep
  "not asked for while the Sessions view shows" and "while the panel is
  closed".
- The content e2e tests in `pullRequests.spec.ts` move their stand-in setup
  from `services.github.*` calls into `test.use({ github: ... })` in a
  `test.describe` per state.
- `cmd/oxd` startup test at `main_test.go:470-494`: add `gh` to the empty
  stand-ins written into `bin`, so `oxd`'s startup fetch never runs the user's
  real `gh`.

## Implementation plan

1. `internal/github/github.go`: replace `New`, the `Client` fields,
   `PullRequests`, and `refreshLast` with `Start`, the loop, `Close`, and the
   `first`/`last` read, as Decisions says. Rewrite the `Client` and
   `PullRequests` doc comments for the new behavior.
2. `cmd/oxd/main.go`: start the client inside `run` with a 15-second interval,
   pass it to `server.New`, and close it when `run` returns. `run` takes the
   endpoint string.
3. `internal/github/github_test.go`, `internal/server/methods_test.go`,
   `cmd/oxd/main_test.go`: the Go tests above.
4. `cmd/ox/web/src/PullRequests.tsx`: poll every tick, and rewrite the comment
   at lines 46-49: the view asks `oxd` on each tick of the page's clock, `oxd`
   fetches every 15 seconds, so the list is a little more than 15 seconds
   behind GitHub at most.
5. `cmd/ox/web/e2e/services.ts`, `cmd/ox/web/e2e/ui.ts`: replace the `GitHub`
   mutators with a state type, `{ accounts?: Record<string, { body: object; status?: number }>; failStatus?: string }`,
   where each key of `accounts` is a signed-in login in order and its value is
   GitHub's answer to its query. `startServices` takes it and writes the
   stand-in's status, failure, and answers before launching `oxd`; the fixture
   passes a `github` option, default signed out.
6. `cmd/ox/web/e2e/pullRequests.spec.ts`: the e2e tests above.
7. Docs, below.

## Requirement changes

- **Changed:** **Pull request updates.**
  - Old: Opening the Pull requests view shows the last list Ox fetched at once;
    only the first look after Ox starts waits for GitHub. While the view shows
    on a visible page, its list catches up to GitHub within about a minute and
    a half. Ox asks GitHub at most once a minute however many pages show it,
    and not at all while none does.
  - New: Ox fetches the pull request list when it starts and every 15 seconds
    after, whether or not any page shows it. Opening the Pull requests view
    shows Ox's latest list at once; only a look before Ox's first fetch has
    finished waits for GitHub. While the view shows on a visible page, its list
    catches up to GitHub within about 15 seconds.

## Documentation updates

- `docs/protocol.md`, `github/list_pull_requests`: replace the paragraph on the
  daemon's answer (lines 126-131) with: the daemon fetches at startup and every
  15 seconds, and answers with its latest fetch's listing or error; only a call
  made before the first fetch lands waits for it.
- `docs/architecture.md`, the `github` row of the package table: "answering with
  the latest fetch, which it refreshes at startup and every 15 seconds".
