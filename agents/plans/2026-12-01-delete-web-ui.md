# Delete the web UI

## Goal

Ox.app (`macos/`) becomes Ox's only UI. Delete the web client, its relay
(`cmd/ox`), the Playwright suite, and the `oxd` methods and packages only the
web client uses. `make dev` runs `oxd` and Ox.app built from the checkout.
Requirements and docs describe Ox.app. Linux and phone UI support go, as the
user decided.

Closes #265, #108, #233, #232, #4 (see Issues).

## Related code

- `cmd/ox/` — the relay (`main.go`, `main_test.go`) and the web client
  (`web/`, with its `AGENTS.md`, unit tests, and `e2e/` Playwright specs).
  Deleted whole.
- `cmd/ox/web/dev.mjs`, `stack.mjs`, `stack.test.mjs` — `make dev`'s runner. They
  import only `node:` modules. Moved to `scripts/` and kept.
- `internal/server/methods.go:60-77` — dispatch of `workspace/list_folder`,
  `workspace/read_file`, `workspace/read_image`, `workspace/reveal`,
  `workspace/list_changes`, and `github/list_pull_requests`. Neither
  `macos/Sources/OxKit/Wire.swift:43-80` nor `internal/server/mcp.go` calls any
  of them. Ox.app uses `workspace/get`, which stays.
- `internal/server/files.go`, `internal/server/changes.go`,
  `internal/server/changes_test.go`, `internal/github/` — the handlers and
  the package behind those methods.
- `internal/server/methods.go:31-44` — `catalog.OS`, served as `harness/list`'s
  `os` only so the web client could label `workspace/reveal`.
- `internal/server/server.go:34-35,71,82` and `cmd/oxd/main.go:23,36,92` — the
  `github` client and the `-github-api` flag.
- `cmd/oxd/scene.go`, `cmd/oxd/noscene.go`, `cmd/oxd/main.go:68`,
  `cmd/oxd/main_test.go:313-…`, `internal/fake/scene.go`,
  `internal/fake/scene_test.go`, `docs/screenshots/`, `docs/images/`,
  `cmd/ox/web/e2e/hero.spec.ts` — the README screenshot pipeline.
- `cmd/oxd/main.go:143` — registers the `fake` harness by name in `oxd`, which
  only the e2e suite's configurations named. `internal/server` tests build
  their own harness maps from `internal/fake`.
- `internal/config/config.go:21,42-47,134-…,161-167` and `default.json:94` —
  `web_address`, `tailscale_ip`, `tailscale_port`, `WebHost`, `Tailnet`. Only
  `cmd/ox` read them.
- `internal/server/worktree_test.go:306-314`,
  `internal/server/mcp_test.go:442-450` — check a session's directory
  through `workspace/list_folder`.
- `internal/server/methods_test.go:122-166` — `TestHarnessListServesCatalog`
  checks `os` and uses `TailscaleIP` as a field that must not leak.
- `internal/server/live_test.go` — `TestLive` and its `live.turn` helper, which
  answers each approval with a function. Line 589 uses `session/image`, which
  stays.
- `macos/Sources/Ox/OxApp.swift:29-44` — Ox.app's `--socket` flag, and
  `Connection.swift` `defaultSocketPath`. The store redials every second
  while `oxd` is down.
- `Makefile`, `.github/workflows/ci.yml`, `scripts/metrics.py` — web targets,
  the e2e job, and Biome-based TypeScript metrics.

## Decisions

- **What goes from `oxd`.** The six methods above, `files.go`, `changes.go`,
  `internal/github`, `catalog.OS`, the `-github-api` flag, the `-scene` build
  tag, the scene player, and the `fake` entry in `oxd`'s harness map. Helpers
  in `files.go` or `changes.go` that other server code still calls move to
  the file that uses them. `session/send`'s `images` and `session/image` stay.
  They carry images through history for both harnesses and Claude's tool
  results, and `TestLive` checks them.
- **Configuration.** `web_address`, `tailscale_ip`, and `tailscale_port` go from
  `Config`, its checks, `default.json`, and its tests. `oxd` keeps
  `DisallowUnknownFields`, so a configuration that still has them fails at
  startup with the unknown field named (Check your assumptions 3). A linked
  worktree's `.state/config.json` is disposable; delete it.
- **`make dev`.** `scripts/dev.mjs` runs two services through
  `scripts/stack.mjs`: `bin/oxd` and
  `macos/build/Ox.app/Contents/MacOS/Ox`, built with `make build mac`. Running
  the bundle's executable directly, rather than through `open`, lets the stack
  signal the app and see it exit. It also lets a worktree's Ox.app run beside
  the user's own. In a linked worktree `oxd` keeps its `.state` flags as
  today, and Ox.app gets `--socket <.state>/oxd.sock`. The main checkout
  passes no flags to either, so both use the default socket. Ox.app redials
  while `oxd` starts or restarts, so the start order does not matter.
- **Ox.app's exit does not stop the stack.** "Work outlives the app" requires
  that quitting Ox.app leave `oxd` and its sessions running, including under
  `make dev`. A service in `runStack` gains `detached: true` (a field on its
  spec). Its own exit is logged and leaves the other services running. A
  rebuild, from Enter or `make restart`, starts it again when its binary
  changed or it is not running. `oxd` exiting still stops the stack, Ox.app
  included. Owner: the service's record in `runStack`, which already holds its
  process and hash. Race: a rebuild while the app is exiting either sees the
  process gone and starts a new one, or retires it and starts a new one.
  Either way one instance runs. Cleanup: unchanged. Stopping the stack
  signals every current process.
- **Node stays only for the dev runner.** `scripts/stack.mjs` and its test need
  Node and no npm packages. `make test` runs `node --test
  scripts/stack.test.mjs`. CI's test job keeps `actions/setup-node` without
  the npm cache.
- **`make live`'s approval coverage moves to `TestLive`.** See Test plan.
- **README screenshots are removed, not retargeted.** The pipeline is the
  Playwright `hero.spec.ts`. It creates the scene's workspaces, sessions,
  worktrees, children, parked and archived states through the page, and
  captures light and dark. Retargeting means a new driver that stages all of
  that over the socket and waits on each state, plus a light and dark capture
  that Ox.app's `--snapshot` lacks. That driver, the scene player, its build
  tag, and its fixtures would be kept only for four images. Removing them
  deletes `cmd/oxd/scene.go`, `noscene.go`, `internal/fake/scene*.go`,
  `docs/screenshots/`, and `docs/images/` (Check your assumptions 2).
- **Requirements.** Every remaining requirement that named a page, reload, URL,
  phone, Tailscale, or tab now names what Ox.app does. Requirements for
  behavior Ox.app does not have yet stay, reworded only where they name the
  web client. Each is tracked by an `enhancement` issue (see Issues). The full
  text is under Requirement changes.
- **Trust boundaries.** The HTTP listener, its host and origin checks, and the
  Tailscale listener go. `oxd`'s only listener is its Unix socket, reachable by
  the user's own processes, as today. `workspace/reveal` no longer runs `open`
  or `xdg-open`. `oxd` no longer runs `gh` or reaches api.github.com.

## Check your assumptions

1. **Requirements for features Ox.app does not have are kept and tracked.**
   Changed. Ox.app has no image attachments or image views, shows no
   subscription usage, has no Copy Path or Copy Session ID, shows a sent
   message as a tool call, and doesn't expand a tool call to its full input
   and result.
   - **Plan:** Keep Copying paths and IDs, Attaching images, Attached images in
     the composer, Images in the transcript, Messages sent, and Subscription
     usage. Keep the image and expansion clauses in Composer after a send,
     Blank prompts, Prompts as sent, and Tool calls. Reword each only where it
     names the web client. `oxd` keeps its image and usage support. The pull
     request opens one `enhancement` issue per missing feature group (see
     Issues).
2. **The README loses its screenshots.** Kept.
   - **Plan:** Remove the four web screenshots and the pipeline that made them.
     The README describes Ox.app in words.
   - **Alternative:** Retarget the pipeline to Ox.app. That costs a new staging
     driver and a light and dark capture mode in Ox.app, kept up for four
     images.
3. **An existing configuration file must lose three fields.** Kept.
   - **Plan:** `oxd` refuses to start with a configuration that still has
     `web_address`, `tailscale_ip`, or `tailscale_port`, and names the field.
     The user deletes those lines from `~/.config/ox/config.json` once.
   - **Alternative:** `oxd` ignores those three fields forever, a compatibility
     rule with no other use.
4. **Under `make dev`, quitting Ox.app leaves `oxd` running.** Kept.
   - **Plan:** Quitting the app leaves the sessions running. Enter or
     `make restart` reopens the app. Ctrl-C in the `make dev` terminal stops
     both.
   - **Alternative:** Quitting Ox.app ends `make dev`, which stops `oxd` and
     every session it runs.

## Test plan

- **Approvals against real Claude (live).** A new `approvals` section in
  `TestLive` (`internal/server/live_test.go`) replaces `approval.spec.ts`'s
  three cases. It creates a `manual` session with `l.create("manual")` and
  drives `l.turn` with an answer function per case:
  - Allow runs the tool. The prompt asks for `touch allowed.txt`. The answer
    is `allow(r)`. After idle, `allowed.txt` exists in the workspace.
  - A typed reply denies with that message. The prompt asks for
    `touch denied.txt` and to reply "stopped" if denied. The answer is
    `{"behavior":"deny","message":"Do not create files."}` with no
    `interrupt`. After idle, `denied.txt` does not exist, and the Bash call's
    `tool_result` in `session/get` history contains "Do not create files.".
  - An AskUserQuestion is answered. The prompt asks for one single-select
    question, "Which color?", with Red and Blue. The answer allows with the
    original input plus `answers: {"Which color?": "Red"}`, per
    `docs/harnesses/claude-code.md` ("`AskUserQuestion`"). After idle, the
    AskUserQuestion `tool_result` contains "Red".
  Assert on the files and tool results, not the reply wording.
- **`runStack` detached service (Node unit).** Add two cases to
  `scripts/stack.test.mjs`, with stand-in services as its existing cases use.
  The first: a detached service exiting on its own leaves the stack and the
  other service running. The second: a rebuild starts a detached service that
  is not running even when its hash is unchanged. Existing cases keep the
  rule that a non-detached exit stops the stack.
- **Directory checks without `list_folder` (server).** In
  `worktree_test.go` and `mcp_test.go`, replace the `workspace/list_folder`
  calls with `os.ReadDir` of the session's `directory`. Assert the same
  entries, filtered as the old assertion's set was.
- **Catalog shape (server).** `TestHarnessListServesCatalog` expects keys
  `defaults`, `harnesses`, `permission_modes`. Its leak check uses
  `AutoParkMinutes` in place of `TailscaleIP`.
- **Removed behavior.** Delete `TestListPullRequests` and every other
  `methods_test.go` test of the removed methods, `changes_test.go`,
  `internal/github`'s tests, `internal/fake/scene_test.go`,
  `cmd/oxd/main_test.go`'s screenshots-build test, `config_test.go`'s
  `TestWebAddress` and Tailscale cases, and `cmd/ox/main_test.go`.
- **Checks to run:** `make test`, `make live`, `make mac-test`, and `make dev`
  in this worktree. With `make dev`, Ox.app opens on the worktree's `oxd`.
  Quitting it leaves `oxd` up, Enter reopens it, and `make restart` after an
  `oxd` change restarts `oxd` while Ox.app reconnects.

## Implementation plan

Leave the parent session's uncommitted edit to
`macos/Sources/Ox/Notifier.swift` as it is.

1. Move `cmd/ox/web/dev.mjs`, `stack.mjs`, and `stack.test.mjs` to `scripts/`
   with `git mv`. In `dev.mjs`, set `checkout` to the parent of `scripts/`.
   Replace the `ox` service with Ox.app (`detached: true`, `--socket` in a
   linked worktree) and the build command with `make build mac`. Drop
   `freePort` and the web address. Update its comment and the start message.
   Add `detached` to `runStack` and its doc comment.
2. Delete `cmd/ox/` whole.
3. Remove the six methods from `internal/server/methods.go`. Delete `files.go`
   and `changes.go`, moving any helper other code still calls. Remove
   `catalog.OS`, the `github` field and `New`'s `gh` parameter in `server.go`,
   and every `newServer` or `New` caller's argument. Delete `internal/github/`.
4. In `cmd/oxd/main.go`, remove `-github-api`, `github.Start`, `playScene`,
   and the `fake` harness entry. Delete `cmd/oxd/scene.go`, `noscene.go`, and
   the screenshots test in `main_test.go`. Delete `internal/fake/scene.go` and
   `scene_test.go`.
5. Remove `web_address`, `tailscale_ip`, `tailscale_port`, `tailscaleRange`,
   `WebHost`, and `Tailnet` from `internal/config`, `default.json`, and
   `config_test.go`.
6. Update the server tests as the Test plan says, and add the `approvals`
   section to `TestLive`.
7. `Makefile`:
   - `DEV := node $(CURDIR)/scripts/dev.mjs`, and `dev: build mac`.
   - `build` builds `./cmd/ox-mcp ./cmd/oxd ./cmd/ur` with no `web`
     prerequisite.
   - `test` runs `go test -race ./...` and `node --test
     scripts/stack.test.mjs`.
   - `lint` drops the `web` prerequisite, `go vet -tags screenshots`, and the
     npm lint.
   - `format` is `gofmt -w .`, and `live` runs only the `go test` line.
   - Delete `e2e`, `screenshots`, `web`, and the `node_modules` rule, and drop
     the `node_modules` prerequisite of `metrics`.
   - Update `.PHONY` and the comments.
8. `scripts/metrics.py`: drop the TypeScript and Biome parts and the
   `node_modules` note.
9. `.github/workflows/ci.yml`: delete the `e2e` job. `check` needs `[test]`.
   The test job's `setup-node` loses `cache` and `cache-dependency-path`.
10. `.golangci.yml` and `.worktreeinclude` have nothing web-specific. Leave
    them.
11. Apply the Requirement changes to `docs/functional-requirements.md`.
12. Apply the Documentation updates, then `make docs`.
13. Delete `docs/screenshots/` and `docs/images/`.
14. Grep the repository outside `agents/` for `cmd/ox/web`, `cmd/ox\b`,
    `bin/ox\b`, `web UI`, `web client`, `page`, `relay`, `browser`,
    `Playwright`, `e2e`, `Tailscale`, `web_address`, and the removed method
    names. Fix each hit in the files this plan names. List any other hits in
    the work log.

## Requirement changes

`docs/functional-requirements.md`. Titles are bold, as in the file.

### Removed

- **Session URL.** No URL. Ox.app keeps the selection while it runs.
- The whole **Pull requests** section (**Pull request list**, **Pull request
  updates**, **GitHub sign-in**). The user decided to remove it.
- **Web access** and **Home Screen app.** The web UI is gone.
- The whole **Layout** section (**Side panels**, **Tabs**, **Splitting tab
  groups**, **Chat status behind other tabs**, **Resizing panels**, **Layout
  through navigation**, **Narrow screens**, **Touch screens**). These
  describe the web layout.
- The whole **Files** section (**File tree**, **File tree updates**, **File
  viewer**, **File actions**, **File viewer updates**, **Syntax
  highlighting**, **Line numbers**, **Word wrap**, **File view modes**,
  **File tree expansion**, **Changes view**, **Change diffs**, **Changes
  updates**). The user decided to remove it.

### Kept unchanged

Ox.app does not do these yet. The `enhancement` issues under Issues track
them: **Attaching images**, **Attached images in the composer**, **Composer
after a send**, **Blank prompts**, **Prompts as sent**, **Tool calls**,
**Messages sent**, **Subscription usage**.

### Changed

- **Pinning sessions.**
  - Old: "…A pinned session is marked as pinned and stays pinned on every page
    and through `oxd` restarts."
  - New: "The user pins or unpins a top-level session from its menu. A pinned
    session is marked as pinned and stays pinned through `oxd` restarts."
- **Collapsing child sessions.**
  - Old: "…hiding never closes the open session, and reloading the page shows
    them all again."
  - New: "The user hides or shows every session beneath one that has children;
    children created while hidden stay hidden, hiding never closes the open
    session, and they all show again the next time Ox.app opens."
- **Copying paths and IDs.**
  - Old: "A workspace's menu copies its directory's path, and a session's menu
    copies the path of the directory it works in and its session ID, whether
    the page is open on this computer or over the Tailscale address."
  - New: "A workspace's menu copies its directory's path, and a session's menu
    copies the path of the directory it works in and its session ID."
- **Menus.**
  - Old: "Sessions, workspaces, and files and folders in the file tree each have
    a menu of actions; an unavailable action cannot be chosen."
  - New: "Sessions and workspaces each have a menu of actions; an unavailable
    action cannot be chosen."
- **Lost creation reply.**
  - Old: "If the page loses the reply to a creation but the session exists, the
    page opens the session…"
  - New: "If Ox.app loses the reply to a creation but the session exists, it
    opens the session with the prompt unsent and asks the user to review its
    settings and send."
- **Only the user sends.**
  - Old: "…showing a view, reconnecting, or reloading sends nothing…"
  - New: "A prompt is sent only when the user submits it, and a message only
    when another session sends it or Ox reports a child's turn to its parent:
    showing a view, reconnecting, or reopening Ox.app sends nothing, and a
    failed send is never retried automatically."
- **Unsent text.**
  - Old: "…Reloading the page discards them."
  - New: "Unsent text in a session and an approval's unsent answers survive
    switching views and reconnecting; a question form stays on the question
    the user left it on. Quitting Ox.app discards them."
- **Enter to send.**
  - Old: "On a computer, Enter sends and Shift+Enter starts a new line; Enter
    while composing with an input method does not send. On a phone or tablet,
    Return starts a new line and only Send sends."
  - New: "Return sends and Shift+Return starts a new line; Return while
    composing with an input method does not send."
- **Stop.**
  - Old: "…its text returns to the composer of the page that sent it, ahead of
    anything typed since…"
  - New: "…a pending prompt is dropped, and its text returns to the composer it
    was sent from, ahead of anything typed since. Messages…" (the rest
    unchanged).
- **Session header.**
  - Old: "A session's chat tab shows its label and the directory it works in."
  - New: "A session shows its label and the directory it works in."
- **Messages in the transcript.**
  - Old: "…pending at the end of the transcript until the agent takes it, on
    every page and after a reload."
  - New: "A message shows in the recipient's transcript rendered as Markdown
    under the same rules as replies, headed with the label of the session that
    sent it, pending at the end of the transcript until the agent takes it."
- **Replies as Markdown.**
  - Old: "…unsafe links are not links, and links open in a new tab."
  - New: "The agent's replies stream in as Markdown. Raw HTML shows as text,
    images are not loaded, unsafe links are not links, and links open in the
    browser."
- **Images in the transcript.**
  - Old: "Clicking an image in the transcript, attached to a prompt or returned
    by a tool call, opens it as a tab showing the image as the agent received
    it; clicking it again shows that tab."
  - New: "Clicking an image in the transcript, attached to a prompt or returned
    by a tool call, opens the image as the agent received it."
- **One transcript.**
  - Old: "The transcript is the same on every page and after a reload."
  - New: "The transcript is the same after reconnecting and after reopening
    Ox.app."
- **Pending setting changes.**
  - Old: "…While it is pending, the page marks the changed setting as pending
    and holds Send. If it fails, the page shows the error…"
  - New: "A settings change reaches the agent before the next prompt. While it
    is pending, Ox.app marks the changed setting as pending and holds Send. If
    it fails, Ox.app shows the error and the settings the agent actually has."
- **Permission requests.**
  - Old: "A tool permission request appears in its session on every page,
    including after a reload, until…"
  - New: "A tool permission request appears in its session, including after
    reconnecting or reopening Ox.app, until it is answered or withdrawn. When
    several wait, they appear one at a time, oldest first."
- **Approvals wait.**
  - Old: "…It is withdrawn on every page when the agent cancels it…"
  - New: "An approval waits for an answer, and the session does not park
    meanwhile. It is withdrawn when the agent cancels it, goes idle, or
    exits."
- **One answer per approval.**
  - Old: "An approval already answered, from this page or another, refuses a
    second answer with an error."
  - New: "An approval already answered refuses a second answer with an error."
- **Deleting a session.**
  - Old: "…and the workspace on disk, and removes it from every page…"
  - New: "…and the workspace on disk, and removes it from the session list…"
    (the rest unchanged).
- **Archived sessions.**
  - Old: "…and stays archived through `oxd` restarts and on every page…"
  - New: "An archived session keeps its transcript and shows it, can be
    unarchived from it, refuses prompts, messages, and setting changes, and
    stays archived through `oxd` restarts. Its unsent text returns when it is
    unarchived."
- **Showing archived sessions.**
  - Old: "…a choice that lasts until the page reloads; shown, they keep their
    place, marked as archived. An archived session's URL opens it even while
    it is hidden."
  - New: "A workspace's archived sessions are hidden until the user shows them
    from the workspace's menu, a choice that lasts until Ox.app quits; shown,
    they keep their place, marked as archived."
- Section **Pages and connection** is renamed **Connection**.
- **Every page in sync** becomes **Live updates.**
  - Old: "Changes made from another page, to workspaces, sessions, settings, or
    a conversation, appear on every page as they happen."
  - New: "Changes made elsewhere, by a session or another client, to
    workspaces, sessions, settings, or a conversation, appear in Ox.app as
    they happen."
- **Actions show at once.**
  - Old: "Each action shows its result on the page as soon as the user takes
    it… If Ox refuses an action, the page goes back to how things stand and
    shows why where the action was taken."
  - New: "Each action shows its result in Ox.app as soon as the user takes it,
    and adding a workspace as soon as Ox has checked the directory. If Ox
    refuses an action, Ox.app goes back to how things stand and shows why
    where the action was taken."
- **Lost connection.**
  - Old: "When the connection drops, the page says so, fails its pending
    requests, and holds Send and settings until it has caught up. It
    reconnects by itself, unless `oxd` is still down when it tries, in which
    case it offers to reload."
  - New: "When the connection to `oxd` drops, Ox.app says so, fails its pending
    requests, and holds Send and settings until it has caught up. It
    reconnects by itself once `oxd` is back."
- **Work outlives the page** becomes **Work outlives the app.**
  - Old: "Closing every page leaves prompts, approvals, and Claude's own turns
    running."
  - New: "Quitting Ox.app leaves prompts, approvals, and Claude's own turns
    running."
- **Failed startup.**
  - Old: "…The prompt that started it is dropped, and its text returns to the
    composer of the page that sent it."
  - New: "A failed Claude startup does not hang and shows why, in Claude's own
    words when it gives a reason. The prompt that started it is dropped, and
    its text returns to the composer it was sent from."

## Documentation updates

Land by pull request:

- `docs/protocol.md`:
  - Remove the "GitHub methods" section and `workspace/list_folder`,
    `workspace/read_file`, `workspace/read_image`, `workspace/reveal`, and
    `workspace/list_changes`.
  - Remove `os` from `harness/list` and its example.
  - "recognizes `claude`, `ur`, and `fake`" becomes "recognizes `claude` and
    `ur`".
  - Fix every link to a removed anchor.
- `docs/architecture.md`:
  - Remove the `ox` binary bullet, the "Web UI" section, and the browser, `ox`,
    and GitHub nodes and edges in both diagrams. Ox.app connects to `oxd`'s
    socket.
  - Remove the `github` package row. Drop "`cmd/ox` uses it" from the `paths`
    row. The `fake` row drops the scene player.
  - "the page first hears of a child" (Child sessions) becomes "a client first
    hears of a child".
  - "as the web UI's session list" (macOS app, Sidebar and transcript) becomes
    a link to Session order.
  - Ox.app is named as the client in the opening list.
- `docs/configuration.md`:
  - Remove the sentence about `ox` reading the file, the `web_address` and
    Tailscale paragraph, and those fields in the example.
- `README.md`:
  - Remove both `<picture>` blocks.
  - Features: drop files and changes from the approvals bullet, the pull
    request bullet, and the tabs and Tailscale bullet. "close the browser"
    becomes "quit Ox.app".
  - Requirements: macOS with the Command Line Tools for Ox.app, and Node.js for
    `make dev`, no npm.
  - Quick start: `make dev` builds `oxd` and Ox.app and opens the app on that
    `oxd`. Quitting the app leaves `oxd` running, and Enter or `make restart`
    rebuilds, restarts what changed, and reopens the app. In a linked worktree
    the state stays under `.state/`, and the app uses that socket.
  - Running directly: `bin/oxd`, then `make mac` and `open macos/build/Ox.app`.
  - Files: "`ox` takes the same `-socket` flag" becomes "Ox.app takes
    `--socket`".
  - Development: drop `make e2e` and `make screenshots`. `make build` builds
    the Go binaries, and `make test` runs the dev runner's tests.
  - Rewrite the Ox.app paragraph as the UI's description, adding creating
    sessions and managing workspaces and sessions.
  - Documentation list: "web UI structure" becomes "Ox.app structure".

Land straight on `main` as workflow and meta work, committed alone, not in this
pull request:

- `AGENTS.md`:
  - Opening line: "side by side in a web UI" becomes "side by side in Ox.app,
    a native macOS app".
  - Source map:
    - Remove `cmd/ox`, `docs/images`, `docs/screenshots`, `internal/github`,
      `files.go`, `changes.go`, `changes_test.go`, `cmd/oxd/noscene.go`,
      `cmd/oxd/scene.go`, `internal/fake/scene*.go`, and the `bin/ox` entry.
    - Add `scripts/dev.mjs` (`make dev`'s runner), `scripts/stack.mjs`, and
      `scripts/stack.test.mjs`.
    - Change the architecture and configuration comments to "how oxd and
      Ox.app are built" and "the configuration file".
  - Correct by construction:
    - "In TypeScript, a state with its own fields is a discriminated union"
      becomes "In Swift, a state with its own fields is an enum case with
      associated values".
    - "A request the page has sent" becomes "A request a client has sent", and
      "the page's own fact" becomes "the client's own fact".
  - Conventions:
    - "and the web client all use" becomes "and Ox.app all use".
    - Delete the `createAttempt`/`<dialog>` bullet.
  - Defects: "on a typical macOS or Linux setup" becomes "on a typical macOS
    setup".
  - Workflow: "how the page shows something" becomes "how Ox.app shows
    something".
  - Verification:
    - Live tests "live in `TestLive`" (drop `approval.spec.ts`).
    - Delete the `make e2e`/Playwright bullet.
    - "`make test` and `make dev` build with the race detector".
    - The done-list drops `make e2e`, headless Chrome, and the phone, and adds
      "`make mac-test` when it changes Ox.app, and a look at Ox.app through
      `make dev` in the change's worktree when it changes what the app shows".
  - Documentation: delete the `cmd/ox/web/AGENTS.md` bullet. Architecture
    covers "`oxd` and Ox.app". Configuration covers "the configuration file
    `oxd` reads".
- `.claude/skills/`:
  - `ox-plan`:
    - Step 2 drops `cmd/ox/web/AGENTS.md`.
    - Step 8's Requirements lifecycle speaks of "a client's request" and "a
      second client", and drops "navigation away and back" and the page-offers
      sentence's "page" for "Ox.app".
    - Step 9's layers replace e2e, relay, and headless Chrome with "Ox.app
      logic: `macos/Tests/OxKitTests` through `make mac-test`".
    - Live drops `approval.spec.ts`.
    - Example paths become `macos/Sources/OxKit/Store.swift`.
  - `ox-work`, `ox-review`, `ox-sweep`, `ox-audit`, and `ox-docs`: the same
    `cmd/ox/web` references and example paths, and `ox-work`'s Checks example
    drops `make e2e` and headless Chrome.

## Issues

The top-level agent opens these `enhancement` issues when it opens the pull
request. Each names the requirements Ox.app does not yet meet. The pull request
links them without closing them:

- **Show and attach images in Ox.app.** Attaching images, Attached images in
  the composer, Composer after a send (its images), Blank prompts (a prompt of
  images alone), Prompts as sent (their images), Tool calls (the images a
  result returns), and Images in the transcript. `oxd` already serves them
  through `session/send`'s `images` and `session/image`.
- **Show tool call details and sent messages in Ox.app's transcript.** Tool
  calls (expanding shows the full input and the result's text) and Messages
  sent (a `send_message` call shows as a message headed with the recipient's
  label).
- **Show subscription usage in Ox.app.** Subscription usage.
- **Copy paths and session IDs from Ox.app's menus.** Copying paths and IDs.

The pull request closes these, each concerning only the web client or its e2e
suite:

- **#265** Jump to bottom spec fails intermittently. The flaky spec is in
  `session.spec.ts`, which is deleted. Ox.app's jump to bottom has its own
  `Follow` logic and tests.
- **#108** Three specs modify browser APIs. Every place it lists is in
  `cmd/ox/web/e2e/`, which is deleted.
- **#233** Ox loads 26 syntax grammars on startup. Shiki is in the web bundle,
  which is deleted.
- **#232** Chat downloads full Git diffs while the Files panel is closed. Both
  the web client's polling and `workspace/list_changes` are deleted.
- **#4** Consistent client state. It covers the web client's panel sizes,
  collapsed sessions, and open files across reloads.

These stay open:

- **#289** and **#260.** Ox.app also creates the session and then sends its
  first prompt in two requests (`Store.applyCreationReply`).
- **#244.** It was found in an e2e run, but the defect it waits to reproduce is
  in `oxd`'s socket handling after a crash.
- **#254** and **#33.** These concern `oxd`.
