# Pull requests tab in the session list

## Goal

The user wants to see their open GitHub pull requests in Ox, across every
account they are signed in to with the GitHub CLI (`gh`), without spending much
of their GraphQL rate limit. The session list gains two tabs, Sessions and Pull
requests. Pull requests shows three groups: Needs your attention, Review
requested, and Created by you. This slice only displays; each row links to the
pull request on GitHub and does nothing else.

## Related code

- `internal/server/methods.go` — `handle` dispatches methods; the new method
  joins it. Each request runs on its own goroutine, so a slow GitHub fetch holds
  up only its own request.
- `internal/server/server.go` — `New` builds the `Server`; it builds the GitHub
  client too.
- `cmd/ox/web/src/Sidebar.tsx` — the session list: `nav` with a `.bar` header
  (panel toggle, Add workspace) over `.workspaces`. It stays mounted for the
  page's life, with `hidden` while closed, so a signal here lasts as the panel
  toggles do.
- `cmd/ox/web/src/poll.ts` — `createPoll` repeats a request on each tick of the
  page's clock, which stops while the page is hidden.
- `cmd/ox/web/src/ox.tsx`, `protocol.ts` — RPC wrappers and the method type
  map.
- `cmd/ox/web/e2e/ui.ts` — `sessions` finds the `nav` by its name, and
  `heading` takes the page's first `tab`, which becomes a sidebar tab.
- Prior art: `~/src/hypercube/internal/github/{gh,graphql,pulls}.go` and
  `internal/ui/web/github/turns.ts`. Ox takes its account discovery and token
  handling and a smaller query and classification.

## Decisions

**Accounts and tokens.** `oxd` runs
`gh auth status --json hosts --hostname github.com` and reads each login under
`hosts["github.com"]`. For each login it runs
`gh auth token --hostname github.com --user LOGIN` and posts the GraphQL query
to `https://api.github.com/graphql` with `net/http` and
`Authorization: bearer TOKEN`. Every `gh` run has `GH_TOKEN` and `GITHUB_TOKEN`
removed from its environment, so gh lists its stored accounts and not a token
`oxd` inherited. Only github.com is read; GitHub Enterprise hosts are not. A
signed-out gh prints `{"hosts":{}}` and exits 0, which is zero accounts (checked
live). `gh` missing from `PATH` (`exec.ErrNotFound`) fails the request with
`gh is not installed`; any other failure of `gh auth status` fails it with
`gh auth status: ` and gh's stderr. Tokens stay in the fetch's memory and are
never logged or sent to the page.

**Query and cost (measured live, read-only, 2026-11-29).** One request per
account:

```graphql
fragment pr on PullRequest{
  number title url isDraft updatedAt
  repository{nameWithOwner} author{login}
  reviewDecision mergeStateStatus reviewRequests{totalCount}
  statusCheckRollup{state} headRefOid
  latestOpinionatedReviews(first:10){nodes{state commit{oid}}}
}
query{
  authored:search(query:"is:pr is:open archived:false author:@me sort:updated-desc",type:ISSUE,first:50){nodes{...pr}}
  requested:search(query:"is:pr is:open archived:false review-requested:@me sort:updated-desc",type:ISSUE,first:50){nodes{...pr}}
}
```

`rateLimit{cost}` reported **1 point** for each of the user's two accounts
(`kkestell`: 11 authored, 1 requested; `kkestell-livefront`: 6 and 1). `oxd`
fetches at most once a minute, and only while a page shows the tab, so the most
it spends is **60 points an hour per account, 1.2% of the 5,000-point
budget**, and nothing while no page shows the tab. Hypercube's 32 points came
from review threads and comments; this query leaves them out. Each fetch also
costs gh's token check in `gh auth status` (REST, a separate budget) and two
searches, far under the 30-a-minute search limit. Each search reads its 50
most recently updated pull requests.

**Classification.** `internal/github` decides each pull request's `group` and
`reason`, in this order; the first match wins:

- Found by `requested` → `review`.
- Found by `authored` and a draft → `authored`, no reason.
- `mergeStateStatus` `DIRTY` → `attention`, `conflicts`.
- `statusCheckRollup.state` `FAILURE` or `ERROR` → `attention`,
  `checks_failed`.
- `reviewDecision` `CHANGES_REQUESTED` and a `CHANGES_REQUESTED` review of the
  head commit (`commit.oid == headRefOid`) → `attention`, `changes_requested`.
  When every change request reviewed an older commit, the author has pushed
  since, and the pull request falls through to the rules below. That usually
  ends at `waiting_for_review`, because `reviewDecision` stays
  `CHANGES_REQUESTED`.
- `BEHIND` → `attention`, `behind`.
- `CLEAN`, `HAS_HOOKS`, or `UNSTABLE`, and no pending review request unless
  approved (`reviewRequests.totalCount == 0 || reviewDecision == APPROVED`) →
  `attention`, `ready_to_merge`. GitHub calls a pull request clean while
  requested reviewers have yet to answer when no branch protection requires
  reviews.
- Checks `PENDING` or `EXPECTED` → `authored`, `checks_running`.
- `reviewDecision` `REVIEW_REQUIRED` or `CHANGES_REQUESTED`, or a pending
  review request → `authored`, `waiting_for_review`.
- Otherwise → `authored`, no reason.

Compared with hypercube, this leaves out:

- replies to the user's review comments, and unanswered comments on the user's
  own pull requests;
- distinguishing required from optional failing checks (any failure counts);
- telling a team review request from a personal one (both are Review
  requested);
- pull requests the user only commented on, was mentioned in, or reviewed
  without a pending request.

Each of those needs review threads, comments, or a query per pull request,
which made up most of hypercube's cost.

**Protocol.** `github/list_pull_requests`, no parameters. Result:

```json
{"accounts":[{"login":"kkestell"},{"login":"other","error":"github refused the account's token"}],
 "pull_requests":[{"account":"kkestell","url":"https://github.com/o/r/pull/12","repository":"o/r","number":12,"title":"…","author":"someone","draft":false,"group":"attention","reason":"ready_to_merge"}]}
```

`pull_requests` is in display order: every account's pull requests merged and
sorted by `updatedAt`, newest first. The page groups them by `group` and keeps
that order. `author` is empty for a deleted account. `reason` is omitted when
there is none. The same pull request can appear once per account, so the page
keys rows by `account` and `url`. An account whose token or query failed
carries `error`, with no pull requests. A GraphQL `errors` array fails that
account with its first message, and a 401 fails it with
`github refused the account's token`.

**Ownership.** `github.Client` (new, `internal/github`) owns the cache: the last
fetch's outcome (result or error) and when it finished, guarded by the client's
own mutex. A request holds the mutex while it fetches, so concurrent requests
from any number of pages wait for that one fetch and then read its outcome. An
outcome younger than one minute is served without running gh or calling
GitHub. Errors are cached too, so a failing gh or GitHub is retried at most once
a minute. User-visible need: the rate-limit bound above holds however many
pages show the tab. Race: none beyond the mutex. `Server.mu` is not involved.
Cleanup: none; the cache lives in memory with `oxd`. The commit body repeats
this.

**Settling.** A fetch runs under one 60-second context: `exec.CommandContext`
for each gh run and `NewRequestWithContext` for each post. A request waiting on
the mutex waits at most for that fetch. Accounts are fetched one after another.

**Process I/O.** gh runs with `cmd.Output()`: stdout read to EOF, and stderr kept
in `*exec.ExitError` and trimmed into the error.

**Trust boundaries.** `oxd` makes new outbound HTTPS requests to
api.github.com with the user's gh tokens. The method reveals pull request titles
from private repositories to anyone who can reach Ox's page, the same people
who can already read every transcript (**Web access**). Nothing else reaches the
tokens.

**Page.** `Sidebar` holds the selected tab in a signal: Sessions at load,
lasting until reload. The `.bar` holds the panel toggle, then a `tablist` with
two text tabs, Sessions and Pull requests, then Add workspace at the right end
while Sessions is selected. The tabs follow the WAI-ARIA tabs pattern with
automatic activation: `aria-selected`, roving `tabindex`, and Left/Right moving
between them. The selected tab gets an underline, as in GitHub Desktop's
Changes/History tabs. The `nav`'s label becomes `Sidebar`. Each tab has its own
`tabpanel`. The Pull requests panel is `PullRequests.tsx`, mounted only while
its tab is selected and the session list shows. Its poll then stops when the
panel closes, and each opening asks `oxd` at once, which answers from the cache
when it is fresh. It polls with `createPoll` every 15 ticks. `createPoll` gains
an optional `every` (ticks between requests, default 1). Data shown is at most
about 75 seconds old.

The panel shows:

- `Loading pull requests…` (`role="status"`) before the first answer.
- A failed request's message (`role="alert"`), such as `gh is not installed`.
- With no accounts: `Sign in to GitHub with gh auth login to see pull requests.`
- For each failed account: `Could not read pull requests for LOGIN: ERROR`
  (`role="alert"`), above the groups.
- With accounts and no pull requests: `No open pull requests.`
- Otherwise, the non-empty groups in order, Needs your attention, Review
  requested, Created by you, each an `h2` styled as a workspace header over a
  `ul`.

A row shows a Lucide `git-pull-request` icon, or `git-pull-request-draft` with
the title "Draft". The title is a link to `url` with `target="_blank"` and
`rel="noopener noreferrer"`. Below it, in muted text:
`repository #number`, then the author for Review requested, or the reason for
the other groups. Reason text: `conflicts` "Merge conflicts", `checks_failed`
"Checks failing", `changes_requested` "Changes requested", `behind` "Behind
base branch", `ready_to_merge` "Ready to merge", `checks_running` "Checks
running", `waiting_for_review` "Waiting for review".

- **Requirements.** **Layout through navigation**: the tab choice lasts through
  switching views, reconnecting, and closing the panel, because `Sidebar`
  never unmounts, and resets on reload. **Narrow screens**: the drawer holds the
  same tabs. Following a pull request link leaves the drawer and the page as
  they are. **Lost connection**: `createPoll` keeps the last answer and sends
  nothing while disconnected. **Every request settles**: a failed request shows
  its error in the panel. A second page shares `oxd`'s cache.
- **Construction.** The page's `Account` type is a union:
  `{login} | {login, error}`. `group` and `reason` are string-literal unions in
  `protocol.ts`, and Go builds them from typed constants. Only `oxd` decides a
  pull request's group, in one function.

## Check your assumptions

1. **One list grouped by kind, across accounts.**
   - **Plan:** Pull requests from every account are merged into the three
     groups, newest first, with no account shown on the row. The repository
     usually shows which account it belongs to.
   - **Alternative:** A section per account, each with its own three groups.
     That is clearer when accounts overlap, but a pull request the user both
     wrote and must review shows twice, and it takes more scrolling.
2. **Refresh: at most once a minute, only while the tab shows.**
   - **Plan:** The list loads when the user opens the tab and refreshes about
     once a minute while it stays open on a visible page. That costs at most 60
     points an hour per account (1.2% of the budget), and nothing while the tab
     is closed. Opening the tab after more than a minute shows "Loading pull
     requests…" for a second or two.
   - **Alternative:** Ox refreshes in the background all the time, so the list
     is ready the moment the tab opens. That costs the same 60 points an hour
     per account, around the clock.
3. **Missing or signed-out gh.**
   - **Plan:** Without gh the tab says "gh is not installed". Signed out, it
     says "Sign in to GitHub with gh auth login to see pull requests." An
     account that fails shows "Could not read pull requests for LOGIN: why"
     above the other accounts' pull requests, and its old pull requests
     disappear until the next successful refresh.
   - **Alternative:** Keep a failed account's last pull requests on screen,
     marked with when they were read. That needs per-account history in `oxd`.
4. **Rows link to GitHub.**
   - **Plan:** Clicking a pull request's title opens it on GitHub in a new
     browser tab.
   - **Alternative:** No link, display only. The user would need to find the
     pull request on GitHub themselves.
5. **Requirement text.** The added requirements and the change to **Layout
   through navigation** under Requirement changes.

## Test plan

- `internal/github/github_test.go` (new; nothing tests this package yet). A
  stand-in `gh` shell script written by the test prints canned
  `auth status` JSON, prints `token-LOGIN` for `auth token --user LOGIN`, logs
  each run to a file, and fails if `GH_TOKEN` or `GITHUB_TOKEN` reaches it. The
  test sets `GH_TOKEN` with `t.Setenv`. An `httptest` GraphQL server answers by
  token and counts posts. Cases:
  - Classification table, one node for each rule above. It includes a change
    request on an older commit (`waiting_for_review`) and one on the head
    (`changes_requested`).
  - Two accounts' pull requests merged newest first, each with its `account`.
  - A second call within the maximum age runs no gh and posts nothing. Two
    concurrent calls post once per account. With a maximum age of zero, each
    call fetches.
  - One account's 401 and another's GraphQL `errors` each give that account an
    `error`, while a third account still lists its pull requests.
  - `{"hosts":{}}` gives no accounts. A `gh` path that does not exist gives
    `gh is not installed`. A failing `gh auth status` gives its stderr, and a
    second call within the maximum age returns the same error without running
    gh.
- `internal/server/methods_test.go`: `github/list_pull_requests` reaches the
  client and returns its result. The test points `s.github` at a stand-in gh
  that reports no accounts and checks for `{"accounts":[],"pull_requests":[]}`.
- `cmd/ox/web/e2e/pullRequests.spec.ts` (new; no spec reaches the sidebar
  tabs). Each case answers `github/list_pull_requests` by routing `**/rpc*`:
  - The tabs select their panels, Left/Right moves between them, and Add
    workspace shows only on Sessions.
  - Groups and rows: headings in order, an empty group absent, the reason or
    author text, and the title link's `href` and `target`.
  - A failed account's alert shows beside another account's rows.
  - No accounts shows the sign-in text. A failed request shows its message.
    Accounts with no pull requests shows "No open pull requests."
  - Under `clocked`: no request while Sessions shows; one on opening the tab,
    then one after 15 seconds and none before.
  - The tab choice survives closing and reopening the session list.
- `e2e/ui.ts`: `sessions` finds the `nav` named `Sidebar`, and `heading`
  scopes to the tab area so it finds the chat tab and not a sidebar tab.
- `make dev` in this worktree, in headless Chrome: open Pull requests and see
  the user's real pull requests from both accounts.

## Implementation plan

1. `internal/github/github.go` (new): `Client` (gh path, API URL, maximum age,
   mutex, cached outcome), `New(gh, api string, maxAge time.Duration)`, and
   `PullRequests() (Listing, error)`. Add the gh runner with the stripped
   environment, `logins`, `token`, the query post, and `classify`. The types
   are `Listing`, `Account`, `PullRequest`, `Group`, and `Reason`, with the
   protocol's JSON names.
2. `internal/github/github_test.go` (new): the cases above.
3. `internal/server/server.go`: a `github *github.Client` field, set in `New`
   to `github.New("gh", "https://api.github.com/graphql", time.Minute)`.
   `internal/server/methods.go`: `case "github/list_pull_requests"` replies
   with the listing or `failure(id, err)`. `methods_test.go`: the case above.
4. `cmd/ox/web/src/protocol.ts`: `Account`, `PullRequest`, `PullRequestGroup`,
   `PullRequestReason`, and the method's entry in the type map.
   `ox.tsx`: `listPullRequests`. `poll.ts`: the `every` parameter.
5. `cmd/ox/web/src/PullRequests.tsx` (new): the panel above.
   `Sidebar.tsx`: the tab signal, tablist, panels, and `nav` label.
   `style.css`: tab and row styles in the Sidebar section, a new
   `PullRequests.tsx` section, and the two icon classes beside the other
   Lucide icons, using `:root` tokens.
6. `e2e/ui.ts` and `e2e/pullRequests.spec.ts`: the helpers and spec above.
7. Docs: see below.

## Requirement changes

- **Added**, in a new `## Pull requests` section after `## Session list`:
  - **Pull request list.** A Pull requests tab beside Sessions at the top of
    the session list shows the open pull requests of every account signed in to
    the GitHub CLI on github.com, in three groups. Needs your attention holds
    the user's own pull requests that have merge conflicts, failing checks,
    changes requested since their last push, a branch behind its base, or are
    ready to merge, each saying which. Review requested holds pull requests
    that ask the user or one of their teams for a review, with their author.
    Created by you holds the user's other open pull requests. Each group lists
    the most recently updated first, up to 50 per account of the user's own
    and 50 of review requests. Clicking a pull request opens it on GitHub in a
    new tab.
  - **Pull request updates.** While the Pull requests tab shows on a visible
    page, its list stays within about a minute and a half of GitHub. Ox asks
    GitHub at most once a minute however many pages show it, and not at all
    while none does.
  - **GitHub sign-in.** Without the GitHub CLI, or with no account signed in,
    the Pull requests tab says so. An account whose pull requests cannot be
    read shows why, beside the other accounts' pull requests.
- **Changed: Layout through navigation.**
  - Old: "Whether the session list and the Files panel show, and the side
    panels' widths, are the same for every session; each session and
    new-session draft keeps its own tabs and groups (see Tabs). The layout
    lasts through switching views and reconnecting. Reloading the page restores
    the default layout: the Files panel shown on a wide screen, only chat tabs."
  - New: "Whether the session list and the Files panel show, which of the
    session list's tabs is selected, and the side panels' widths, are the same
    for every session; each session and new-session draft keeps its own tabs
    and groups (see Tabs). The layout lasts through switching views and
    reconnecting. Reloading the page restores the default layout: the Files
    panel shown on a wide screen, the Sessions tab selected, only chat tabs."

## Documentation updates

- `docs/protocol.md`: a `## GitHub methods` section with
  `### github/list_pull_requests`: the result's fields, the groups and reasons,
  the one-minute reuse of the last fetch, and its errors.
- `docs/architecture.md`: the `github` package in the package graph
  (`server --> github`) and table ("Reading the gh CLI's github.com accounts
  and their open pull requests through GitHub's GraphQL API, reusing the last
  fetch for a minute"), and `PullRequests.tsx` in the client modules table.
- `AGENTS.md`: the source map gains `internal/github/github.go` and
  `internal/github/github_test.go`.
