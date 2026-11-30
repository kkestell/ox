# Show the last pull request list at once and refresh it in the background

## Goal

Opening the Pull requests tab shows "Loading pull requests…" for as long as a
full GitHub fetch takes whenever oxd's last fetch is more than a minute old,
which is every time the tab is opened after a minute away: the page drops its
list when the tab unmounts, and `Client.PullRequests` holds its mutex through a
fresh fetch before it answers.

When the change is done, `github/list_pull_requests` answers at once with the
last outcome oxd fetched. When that outcome is older than a minute, the call
also starts one background fetch, never more than one at a time, and later
calls keep getting the old outcome until the new one lands. Only the first call
after oxd starts waits for a fetch. oxd still asks GitHub only in answer to a
call. The page is unchanged: its next 15-second poll picks up the refreshed
list.

## Related code

- `internal/github/github.go` — `Client` and `PullRequests`: the mutex held
  through a fetch, `outcome`, and the one-minute fetch timeout. The only code
  that changes behavior.
- `internal/github/github_test.go` — `stub` (stand-in gh and GraphQL server
  whose per-token answer functions the test supplies), `TestFetchReused`, and
  `TestAuthStatusFails`.
- `internal/server/methods.go` — `github/list_pull_requests` calls
  `s.github.PullRequests()` and replies; unchanged.
- `internal/server/methods_test.go` — `TestListPullRequests`; unchanged, since
  its single call is a first call, which still waits.
- `cmd/oxd/main.go` — builds the client with a `maxAge` of one minute;
  unchanged.
- `cmd/ox/web/src/PullRequests.tsx`, `cmd/ox/web/src/poll.ts` — the page polls
  every 15 ticks and shows the latest answer; only the component's comment
  changes.

## Decisions

- **Requirements:** **Pull request updates** changes (below). **Pull request
  list** and **GitHub sign-in** hold unchanged: the listing and the errors are
  the same values, only their age differs. Through the request lifecycle: a
  call never waits except the first after oxd starts, so a lost reply or a
  reconnect costs at most the next poll; navigating away and back mounts the
  component again, whose first call answers at once with the last outcome;
  several pages share one client, so they get the same outcome and start at
  most one fetch between them. oxd still asks GitHub only when a call finds
  the outcome stale, so no fetch starts while no page shows the tab.
- **Freshness bound:** an outcome's age is measured from when its fetch
  started, so the age reflects how old its data is. A change on GitHub just
  after a fetch starts is seen by the page within one minute of age, plus up
  to 15 seconds until a poll finds the outcome stale, plus the refresh's own
  duration, plus up to 15 seconds until the next poll: about a minute and a
  half. Two fetches start at least a minute apart, since a fetch starts only
  when the last one landed and is at least a minute old by its start time.
- **Ownership:** `Client` owns its state, guarded by `mu`, which is held only
  to read or swap fields, never across a fetch. Two fields:
  - `last *outcome` — the latest fetch's outcome, nil until the first fetch
    lands. Existing.
  - `refresh chan struct{}` — new. Non-nil exactly while a fetch runs; the
    fetch's goroutine stores its outcome in `last`, sets `refresh` to nil, and
    closes the channel, all under `mu`. User-visible need: at most one fetch
    at a time, and the first callers wait on the fetch already running rather
    than starting their own. Races: callers that arrive while it runs either
    read `last` (when it is non-nil) or wait on the channel (when it is nil);
    both happen under `mu`, so a caller cannot miss the close. Cleanup: the
    goroutine ends when its fetch ends, bounded by the existing one-minute
    timeout; at oxd's exit a running fetch dies with the process, as a
    request's fetch does today.
- **Construction:** "a fetch is running" and "the signal of its end" are one
  value, `refresh`, so no flag can say a fetch runs without a channel to wait
  on, or the reverse. The fetch goroutine is the only writer of `last` and of
  a nil `refresh`; `PullRequests` is the only writer of a non-nil `refresh`.
- **`PullRequests` logic, under `mu`:**
  1. If `refresh` is nil and `last` is nil or at least `maxAge` old, start a
     fetch: make the channel, store it in `refresh`, and run the fetch on a
     goroutine with the start time.
  2. If `last` is nil, take `refresh`, unlock, wait for it to close, and
     lock again. `last` is then non-nil.
  3. Return `last.listing, last.err`.
- **A fetch's error:** the new outcome replaces `last` whatever it holds, so a
  failing refresh replaces an older good listing with its error until the next
  refresh. The tab shows what GitHub and gh say now, and recovers on its own
  within a minute of gh recovering. Per-account failures stay inside the
  listing as today; only gh missing or `gh auth status` failing make an error
  outcome.
- **Settling:** the only wait is the first call's wait on the first fetch,
  bounded by the fetch's one-minute timeout, after which the outcome carries
  the context error. Every other call returns without waiting.
- **Trust boundaries:** unchanged; the same gh runs and the same endpoint.

## Check your assumptions

1. **Opening the Pull requests tab shows the last list at once.**
   - **Plan:** The tab opens straight to the list Ox last fetched, which can
     be up to about a minute and a half behind GitHub, and updates itself
     within one more poll. Only the first open after Ox starts waits for
     GitHub. The requirement **Pull request updates** changes from "While the
     Pull requests tab shows on a visible page, its list stays within about a
     minute and a half of GitHub. Ox asks GitHub at most once a minute however
     many pages show it, and not at all while none does." to the text under
     Requirement changes.
   - **Alternative:** Keep waiting for a fresh fetch when the last one is over
     a minute old, which costs a wait of several seconds on most opens of the
     tab.

## Test plan

- First calls wait and share one fetch; calls within `maxAge` reuse it without
  running gh: server-free client layer, the first half of `TestFetchReused`,
  kept as is.
- A stale outcome is answered at once while one background fetch replaces it:
  client layer, replacing the second half of `TestFetchReused` (whose
  "each call fetches with a maximum age of zero" no longer holds) with a new
  `TestStaleListingRefreshed`, since no existing test has a gated server. One
  account; client `maxAge` 0. The answer function serves listing A on its
  first post. On every later post it increments an in-flight counter (an error
  if it exceeds one), signals an `arrived` channel once, waits for a `release`
  channel, then serves listing B and decrements the counter. Steps: the first
  call returns A; the second returns A and the test waits on `arrived`; three
  more calls return A while the refresh is held; the test closes `release`;
  calls repeat until one returns B, which ends the wait on the event of the
  refresh landing.
- An error outcome is reused within `maxAge` without running gh:
  `TestAuthStatusFails`, unchanged.
- `github/list_pull_requests` answers with the client's listing: server layer,
  `TestListPullRequests`, unchanged.
- No e2e change: the page sends and shows the same thing.

## Implementation plan

1. `internal/github/github.go`: add `refresh chan struct{}` to `Client`,
   change `mu`'s comment to say it guards `last` and `refresh` and is never
   held across a fetch, and rewrite the `Client` and `PullRequests` comments
   to describe answering with the last outcome and refreshing it in the
   background. Rewrite `PullRequests` as in Decisions, with the fetch's
   goroutine as a small method that runs `c.fetch` under the existing
   one-minute timeout and stores `outcome{listing, err, start}`.
2. `internal/github/github_test.go`: trim `TestFetchReused` to its first half
   and update its comment; add `TestStaleListingRefreshed`.
3. `cmd/ox/web/src/PullRequests.tsx`: change the component's comment to say
   oxd answers with its last fetch and refreshes it in the background once it
   is a minute old, so the list is at most about a minute and a half behind
   GitHub.
4. `docs/functional-requirements.md`, `docs/protocol.md`,
   `docs/architecture.md`: as below. Run `make docs`.

## Requirement changes

- **Changed:** **Pull request updates.**
  - Old: "While the Pull requests tab shows on a visible page, its list stays
    within about a minute and a half of GitHub. Ox asks GitHub at most once a
    minute however many pages show it, and not at all while none does."
  - New: "Opening the Pull requests tab shows the last list Ox fetched at
    once; only the first look after Ox starts waits for GitHub. While the tab
    shows on a visible page, its list catches up to GitHub within about a
    minute and a half. Ox asks GitHub at most once a minute however many pages
    show it, and not at all while none does."

## Documentation updates

- `docs/protocol.md`, `github/list_pull_requests`: replace "The daemon reuses
  the last fetch, or its error, for a minute, so it asks GitHub at most once a
  minute however many clients call." with: the daemon answers with its last
  fetch's listing or error at once, and when that fetch started more than a
  minute ago, starts one new fetch in the background that later calls see once
  it finishes; only the first call after the daemon starts waits for a fetch.
  It asks GitHub at most once a minute however many clients call.
- `docs/architecture.md`, the `github` row: "reusing the last fetch for a
  minute" becomes "answering with the last fetch and refreshing it in the
  background once it is a minute old".
