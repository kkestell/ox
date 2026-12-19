# Reviving the SwiftUI apps

## Punch list

Ordered by priority. The details and file references for each item are in the
sections below.

### 1. `oxd` changes that break or degrade the app

- [x] Rename pairing to `remote/pairing`, `remote/unpair`,
      `remote/authenticate` and `EXPERIMENTAL-ox-remote`.
- [x] Mac app dials the running `oxd` instead of starting its own.
- [x] `session/read_file`: decode the reply when it carries an image instead
      of text.
  - `FileContent` (`.text` or `.image`) in `Wire.swift`, and
    `Store.fileContent` in place of `fileText`.
  - `FileView` shows images through the shared `LoadedImage`, which now takes
    the size to fit into.
  - Both apps build. It's not yet checked by opening an image in the running
    app.
  - `FileImageView` stands on its own:
    - It decodes each payload once (`.task(id: data)`) through
      `decodeImage`, with the longer side capped at 3072 pixels.
    - It shows the image `.resizable().scaledToFit()`, limited to its
      natural size in points, so it never enlarges.
    - It uses no `GeometryReader` and skips the image cache.
    - Transcript thumbnails (`LoadedImage`) are back to the original.
  - The OxKit tests still use `.file(String)` and `fileText`, so the test
    target won't compile until they're updated.
- [x] Recognize Ox's shell tool (`mcp__ox__shell`) as a shell call, and
      render its command and structured output. It's the only shell tool new
      sessions have:
  - Claude Code runs with `--disallowedTools=…Bash…`
    (`internal/claude/claude.go:79`).
  - Pi runs with `--exclude-tools bash` (`internal/pi/harness.go:88`).
  - agy's agent file lists no shell tool (`internal/agy/agentfile.go:13-17`).

  The app's existing `Bash` handling stays, only for transcripts recorded
  before the switch. The web client does the same in `toolInput.ts:94-95`.
- [x] Decode `shell_completion` input and render it as a command completion,
      not a blank user message.
  - `Tool.finish` in `Transcript.swift` decodes the JSON result of
    `mcp__ox__shell` and `mcp__ox__shell_process`: output, exit or signal,
    and process ID.
  - `shell_process` list and write results are rendered.
  - Shell completions get their own transcript row.
  - Mac rows are confirmed through accessibility on session `eBJKxVWDjmi`.
    The iPhone app connected, but its rows weren't checked.
  - Screenshots: `swiftui-screens/mac-shell.png` and `ios-shell.png`.
  - Rerun the capture with `.agents/scratch/capture-swiftui-shell.sh`. It
    fetches the pairing code from `oxd` in memory, with no `/tmp`.
- [x] Stop, pause and resume: model the paused state. Stop pauses input from
      other sessions, and resuming or sending directly unpauses it. Handle
      `session/paused` and `session/resumed`.
  - `Session.paused`, Resume in the session context menu and the Mac
    Session menu. Plan: `plans/swiftui-pause-followups.md`.
  - Mac checked through accessibility on a disposable session: Stop paused
    it, Resume unpaused it.
- [x] Follow-ups: handle `session/follow_ups`, the ordered queue that can be
      edited and replaced, separate from Send and Stop.
  - Queue, edit (text and images), remove; Up edits the last one on Mac.
    Mac checked for queue, edit text, and remove. Image edits and Up are
    unchecked.
  - Accessibility labels of SwiftUI controls are only in
    `AXAttributedDescription`, which System Events can't read. Use
    `.agents/scratch/ax.swift`.
- [x] Skill completion: send a bare `/name` instead of `/ox:name`, and offer
      the built-in `/clear` and `/compact`.
  - `Catalog.commands` decodes `harness/list`'s built-ins. Every session
    offers them; skills only where the harness has skills, minus any a
    built-in shadows.
  - Typing `/` drops the skills listed before and any `skill/list` in
    flight, so only the built-ins show until the fresh list arrives.
  - Mac checked through accessibility: `/` lists `/clear`, `/compact`, then
    the bare skill names.
- [x] Show prompt-cancel errors instead of dropping them. Build and code
      review only; no live trigger without the fake harness.
- [x] Handle the archive reply's `worktree_warning`.
  - `Reply.archived(worktreeWarning:)` queues the warning in
    `Store.archiveWarnings`. An alert titled as the web client's dialog
    shows each in its body, one at a time until acknowledged. Build and code
    review only; no live trigger.
- [x] Handle `workspace/renamed`.
  - `Workspace.name` is oxd's optional name, from `workspace/list` and the
    broadcast; `displayName` falls back to the folder. The new-session
    workspace picker labels workspaces that share a name by path
    (`pickerLabel`). Mac checked through
    accessibility: renaming through `oxrpc.py` changed the sidebar heading.
- [x] Handle the `processes` notification and the newer fields in the session
      list and snapshots. Plan: `plans/swiftui-processes-sidebar.md`.
  - `Session` holds `sidebarRecency`, `processStarts` and `pending`. The
    listing is pending's one source; `Snapshot` no longer reads it.
  - `Transcript.finish` decodes tool results with `.iso8601`, which the
    shell rows' `started_at` needs.
  - Mac checked through accessibility on disposable sessions: recency order
    (live `prompt` update moved a row up), the sidebar's "Has active shell
    commands", the toolbar's "Processes · 1 running", the list with a
    ticking elapsed time, and Stop from the row's context menu.
  - Not checked live: surfacing children, the pending archive rule, the
    iPhone UI beyond its build, and how the badges look.

- [ ] Deferred: see "Data-driven harness capabilities" in
      `docs/dev/roadmap.md`. `/compact` is offered on `agy` but always refused there
      (`internal/acp/agent.go:328`). The web client has the same bug, so fix
      both together.

### 2. Parity with the web client

- [x] Composer: steering a running turn and seeing it taken, editing and
      removing follow-ups, and stop-and-send. The iPhone composer is built
      but unchecked.
- [x] Processes: a list of running commands, stopping one at a time, elapsed
      time and badges, and completions of commands left running in the
      background. The Mac shows the list in the inspector in place of the
      file tree; the iPhone pushes it over the session.
- [ ] Transcript: an elapsed-time row while the turn works, sender and child
      names, and tool calls with linked file paths.
- [ ] Sidebar:
  - [x] renaming workspaces: Rename… in the workspace heading's context
        menu opens the session Rename prompt, retargeted (`Renaming.Target`).
        It sends `workspace/rename` and shows the name from
        `workspace/renamed`.
  - [x] ordering by the server's record of recent use
  - [x] surfacing child sessions that need attention (unread, running or
        waiting; code only, not checked live)
  - [x] process status and pending settings without opening a session.
        Pending settings only disable Archive, with no sidebar mark, as in
        the web client.
- [ ] File viewer:
  - [ ] clickable paths scoped to the checkout and the transcript
  - [ ] Markdown with heading anchors, a source toggle, YAML and relative
        images
  - [ ] zooming raster images
- [ ] Settings and usage:
  - [ ] a searchable model picker
  - [ ] the `agy` icon, with no effort control where a model has none
  - [ ] fuller quota and context meters
- [ ] Approvals: a child's directory or worktree, and handling for payloads
      the app doesn't recognize.
- [ ] Drafts and images saved for existing sessions, not only new ones.

### 3. Build, test and release

- [x] Ignore `apple/.build/` and `apple/build/` in the root `.gitignore`,
      restored from `55659163`.
- [ ] Delete the unused `OxKit/Daemon.swift` and `LaunchError`. Simplify
      `Store`'s dial-error handling to match.
- [ ] Makefile targets for building and installing the Mac and iOS apps,
      alongside the current `oxd`, relay and launchd setup.
- [ ] Bring OxKit's unit tests back, pointed at
      `internal/server/testdata/fixtures`.
- [ ] Rebuild the UI test harness on `internal/server/scene_test.go`, not the
      removed `ur` harness. Add a TLS test endpoint only if pairing tests need
      one.
- [ ] Native CI jobs: the Swift kit and XCUITest on macOS.
- [ ] A tap and accessibility driver for the simulator, so checks on iOS can
      tap instead of using `-select`.
- [ ] Decide how the apps are signed and distributed. Today there's only
      Apple Development or ad hoc signing, and sideloading with `devicectl`.

### 4. Rules and docs

- [ ] Native policy in `AGENTS.md`: testing, screenshots, simulators, design
      tokens and SF Symbols.
- [ ] Add the apps to the source layout in `AGENTS.md`, to `README.md`, and to
      `CONTRIBUTING.md`.
- [ ] User guides: native installation and pairing in
      `docs/installation.md`, and any affected guides and screenshots.

Survey of what it would take to bring back the native macOS and iOS SwiftUI apps
on top of current Ox.

- Removal commit: `d27281b3` "Delete the SwiftUI app and its tooling, keeping
  oxd's pairing" (2026-12-08). 118 files, about 21,000 lines: all of `apple/`,
  `cmd/pairfront`, `scripts/ax.swift`, `scripts/iphone.py`,
  `scripts/screenshots.py`, and parts of `scripts/dev.py` and
  `scripts/metrics.py`.
- Last state with the apps: `55659163`, cloned to `/tmp/ox-swiftui.dmKD/ox`.
- Compared against: `2ec24f2c`, 185 commits after the removal.

Sources: a GPT-6.2 Sol agent did the survey. Items marked **(checked)** I
confirmed against both trees. Everything else is the agent's finding, and
it reported it had verified those against source unless they're marked
inferred. In paths, "old" means the clone and "current" means this tree.

## Status (2026-12-18): minimal revival running

The apps are back in this worktree (branch `ox/bZkN8NXRob9`, uncommitted)
and run against the user's live `oxd` (`~/.local/state/ox/oxd.sock`, TLS on
`remote_port` 17840). This was the bare minimum: tests, docs, agent
instructions, Makefile targets, CI, and automated screenshots aren't
restored.

### What changed

- `git checkout 55659163 -- apple` restored the whole `apple/` tree. Nothing
  outside `apple/` was restored: no `cmd/pairfront`, `scripts/*` or Makefile
  targets.
- `apple/Sources/Ox/OxApp.swift`: the Mac app no longer starts its own `oxd`.
  The `DaemonLauncher` and the `init` that spawned the bundled helper are
  gone, and the store dials the running `oxd` at the default socket, or at
  `--socket`, through a `@MainActor` function. An inline closure fails to
  compile under Swift 6.4: "default argument cannot be both main
  actor-isolated and @concurrent". `OxKit/Daemon.swift` is still in the tree,
  unused.
- Pairing rename in `OxKit/Wire.swift` and `OxKit/Pairing.swift`:
  - `iphone/pairing` and `iphone/unpair` became `remote/pairing` and
    `remote/unpair`
  - `iphone/authenticate` became `remote/authenticate`
  - `EXPERIMENTAL-ox-iphone` became `EXPERIMENTAL-ox-remote`
- `Ox/SettingsView.swift`: the "pairing is off" note names `remote_port`.
- None of the other breaks listed below is fixed. The Mac app was built
  without the helper `oxd` (`apple/build.sh` with no arguments).

### Builds

- Mac: `apple/build.sh` builds `apple/build/Ox.app` with Xcode 27.3 and Swift
  6.4.4. The only compile error was the one above.
- iOS: `xcodebuild -project apple/Ox.xcodeproj -scheme Ox -sdk iphonesimulator
  -derivedDataPath apple/build/ios CODE_SIGNING_ALLOWED=NO build` succeeded
  with no source changes beyond the pairing rename.
- `apple/.build/` and `apple/build/` are untracked and not ignored.

### Verification

Screenshots are in `.agents/scratch/swiftui-screens/`. The agent captured them
but didn't view them. It checked the app's behavior through accessibility
and the network instead.

- **Mac, session list** (`mac-sessions.png`): the app connected to the live
  `oxd`. The sidebar outline has 56 rows: workspace headings and session rows.
- **Mac, transcript** (`mac-transcript.png`): selecting sidebar row 6 through
  System Events opened "Workspace Path Question" (`fEjF3ANcs7V`). The window
  title changed to it, and the detail pane's accessibility text shows the
  session's prompt, its reply, and the usage meters.
- **iOS, session list** (`ios-sessions.png`):
  - A new simulator, "Ox Native" (iPhone 17, iOS 27.2,
    `2948A122-7B9B-454F-8F2B-95759404ADB0`), was created at the user's
    request. It's separate from the shared `Ox` simulator.
  - The app was installed and launched with `-pairing <code>`, the debug
    launch argument a simulator uses instead of scanning. The code came from
    the live `oxd`'s `remote/pairing`.
  - `lsof` shows the app holding an established TLS connection to `oxd` on
    port 17840. `oxd` closes a connection whose proof fails.
  - The screen contents aren't verified apart from the screenshot.
- **iOS, transcript** (`ios-transcript.png`): no simulator tap tool was
  available. Simulator.app isn't installed in this Xcode, and there's no
  `idb`. So the app was relaunched with its existing `-select fEjF3ANcs7V`
  launch argument, which selects that session and shows its transcript,
  rather than tapping a row. It reconnected, then the screenshot was taken.
  The screen contents aren't verified apart from the screenshot.

### Left running

- `apple/build/Ox.app` on the Mac.
- The "Ox Native" simulator, booted, with Ox running.

## Recommendation

Restore selected SwiftUI views and the OxKit direct transport. Rebuild OxKit's
protocol layer (`Wire.swift`), its state handling (`Store.swift`) and its tests
against current `oxd`. Keep the web client and the launchd services as they are.

Current `oxd` already accepts paired native clients directly over the Unix
socket and TLS, and `docs/dev/architecture.md` already allows for them. Don't
restore the app-launched daemon, and don't route native traffic through the
HTTP relay. No new daemon, relay, or compatibility layer is needed.

## Estimate (inferred, unmeasured)

- **3–7 focused days:** basic chat working on both platforms, assuming the old
  UI still compiles.
- **3–6 weeks:** maintained parity with the web client, including tests, CI,
  and release work.

## What stops the app from working

1. **Pairing methods were renamed (checked).**
   - Old: `Wire.swift:79–82` sends `iphone/pairing` and `iphone/unpair`.
     `Pairing.swift:48` sends `iphone/authenticate`, and `Pairing.swift:67`
     uses the exporter label `EXPERIMENTAL-ox-iphone`.
   - Current: `internal/server/methods.go:107–110` takes `remote/pairing` and
     `remote/unpair`. `internal/pairing/pairing.go:110,139` requires
     `remote/authenticate` and `EXPERIMENTAL-ox-remote`.
   - Unchanged: the `ox://` code, certificate pinning, the Mac label
     `EXPERIMENTAL-ox-mac`, TLS with one JSON message per line, the XDG socket
     path, and `pairing.json`.
2. **`iphone_port` was renamed `remote_port` (checked).**
   `internal/config/config.go:41`. The loader rejects unknown fields
   (`config.go:98`), so an old `iphone_port` setting stops `oxd` from starting.
   It doesn't just turn pairing off.
3. **`session/read_file` can return an image without text (checked).**
   - Old: `Wire.swift:150–153` requires `text`, so the decoder fails on
     images.
   - Current: `internal/server/files.go:78–85,148–149`.
4. **Skill completion syntax changed.**
   - Old: `SkillCompletion.swift:4–5` emits `/ox:name`.
   - Current: `internal/server/methods.go:758–786` takes a bare `/name`, and
     its catalog (`methods.go:37–52`) adds the built-in `/clear` and
     `/compact`.

## What would show up wrong or go missing

- **Ox's shell tool calls lose their command and output (checked).** Old
  `Wire.swift:1236–1240` treats a call as a shell command only when the harness
  labels it `Bash`. `mcp__ox__shell` doesn't match, so `Transcript.swift:211–225`
  shows it as an unknown tool. The web client reads the shell tool's JSON input
  and result in `toolInput.ts:81–83` and `toolView.ts:23–65`.
- **Background command completions look like user input (checked).** Old
  `Wire.swift:462–505` never decodes `shell_completion`, so
  `Transcript.swift:304–314` shows a blank or user-style message. Current
  `internal/agent/agent.go:316–341,390–427` sends it, and the web client tells
  it apart in `transcript.ts:50–66`.
- **New notifications and fields are silently ignored.** Old
  `Wire.swift:839–845,893–930,1003–1029` drops:
  - `workspace/renamed`
  - `session/paused`, `session/resumed` and `session/follow_ups`
  - `processes`
  - new list and snapshot fields

  The current senders are in `methods.go:486–525,546–596,694–707`,
  `session.go:294ff,406–471`, `followups.go:18–23` and `shell.go:146–158`.
- **Prompt-cancel errors are dropped.** Old `Wire.swift:1114–1115` discards
  them. Current `inputs.go:104–112` can send one, and the web client shows it
  (`transcript.ts:172–178`).
- **Archive warnings are dropped.** Old `Wire.swift:112–116` throws away a
  successful archive's result. Current `archive.go:13–39` reports a
  `worktree_warning` when the session is already archived but worktree cleanup
  failed.
- **Stop works differently now.** Old `Store.swift:847–860,946–948` models only
  Send and Stop. Today:
  - Stop pauses input from other sessions.
  - Resuming, or sending a message directly, unpauses it.
  - Editable follow-ups and their replacements are separate.

  See `session.go:114–126,191–237` and `inputs.go:55–87,136–141`. The app's
  state handling needs rework for this.

### Not blockers

- `session/create` now requires a model and rejects unknown, wrongly cased, or
  null settings (`methods.go:336–364,653–666`). The old app always sent valid,
  explicit settings.
- Model `efforts` is normalized to `[]` (`config.go:265–266`), so `agy` models
  with no effort levels don't break the decoder.
- Approvals keep the same envelope and `updatedInput`, and stricter
  validation and new permission modes don't change them.
- These already existed in the old app and still work: model, effort, the
  manual, auto and yolo permission modes, session states, usage and context
  reporting, and child-session nesting.
- `stopped_by` is a field in `protocol.ts:108`, but the web client doesn't
  display it, so it isn't a parity gap.

## Removed or changed infrastructure

- **Makefile targets.** Old `Makefile:38–39,65–110,125–126` had `build-mac`,
  `test-kit`, `test-mac-ui`, `test-ios-ui`, `build-ios`, `install-iphone`,
  `build-mac-release`, `install-mac` and `screenshots`. They would need to fit
  beside current `Makefile:25–58,101–124`: `oxd`, the relay and Vite, signed
  launch agents, and separate web tests and screenshot capture.
- **Daemon lifecycle.** The old `OxApp.swift:19–27` and `Daemon.swift:16–40`
  start a bundled `oxd` through a login shell. Today `scripts/install.py:23–62`
  installs launchd agents. The app should connect to that `oxd` and never start
  a second daemon.
- **Signing and distribution.**
  - Old `apple/build.sh:19–50` signed with Apple Development or ad hoc, and
    bundled the Go `oxd`, `ox-mcp` and `ur` binaries in a helper.
  - On iPhone, `apple/iOS/Ox.xcconfig:1–17` and `install.py:49–68` used
    automatic Xcode provisioning and installed with `devicectl`.
  - There's no Developer ID notarization or TestFlight tooling. Public
    distribution would be new work (inferred).
- **Toolchain.** Swift 6.2, macOS and iOS 26, and Neon and SwiftTreeSitter with
  pinned grammars (`Package.swift:1,27–54`).
- **CI.**
  - Old: the Swift kit job (`ci.yml:55–74`) and macOS and iOS XCUITest on
    Xcode 27 (`ui.yml:23–59`).
  - Current: a Linux development check, Go and web release jobs, and
    Playwright on macOS (`release.yml:31–57`).
- **Test harness.**
  - The old native UI fixtures relied on the removed `ur` harness and its
    `-ur-endpoint` flag (`apple/test_support.py:145–148`), and on `iphone_port`
    (`apple/iOS/test.py:94`).
  - `cmd/pairfront` was a test TLS endpoint for pairing.
  - Start from current `internal/server/scene_test.go`, whose fake harness stays
    out of production and listens only on a Unix socket. Add a real TLS test
    endpoint only if native pairing tests need one.
  - The Go JSONL fixtures moved to `internal/server/testdata/fixtures`, and
    `update-fixtures` still exists.
- **Dev and phone tooling.**
  - The old `scripts/dev.py` and `scripts/iphone.py` started a disposable
    simulator.
  - `scripts/ax.swift` and `scripts/screenshots.py` drove native screens for
    screenshots.
- **Docs.**
  - `docs/iphone.md` was removed.
  - The old README and `docs/{installation,interface,lifecycle,usage,storage,troubleshooting}.md`
    covered native installation, onboarding, shortcuts, notifications and the
    launch lifecycle. They were rewritten for the web client.
  - Current `docs/installation.md:131–149` documents only pairing for
    "compatible native clients".

## Parity gaps: what the web client has that the Swift apps didn't

The web paths below are under `cmd/ox/web/src`.

- **Composer flow:** steering a running turn and seeing it taken, ordered
  follow-ups you can edit and remove, stop-and-send, and pause and resume.
  `Composer.tsx`, `composer.ts`, `FollowUps.tsx`, `useFollowUps.ts`,
  `useComposerKeys.ts`, `SessionMenu.tsx`.
- **Shell processes:** a list of running processes, stopping one at a time,
  elapsed time and badges, completions of background commands, and structured
  shell output. `Processes.tsx`, `processes.ts`, `Sidebar.tsx`, `transcript.ts`,
  `toolView.ts`.
- **Transcript:** an elapsed-time row while working, who stopped a turn, sender
  and child names, and tool calls with linked, path-aware inputs.
  `Transcript.tsx`, `transcript.ts`, `toolInput.ts`, `ToolRow.tsx`.
- **Sidebar:**
  - workspace rename and server-side recent-use order
  - surfacing child sessions that need attention
  - process status and pending settings without opening a session

  `Sidebar.tsx`, `sidebar.ts`, `store.ts`, `calls.ts`.
- **File viewer and tabs:**
  - clickable paths scoped to the checkout and transcript
  - Markdown with heading anchors, a source toggle, YAML, relative images and
    `picture`
  - raster images with zoom
  - draggable tabs and splits that persist, and URLs for files and images

  `markdown.ts`, `files.ts`, `FileViewer.tsx`, `markdownFile.ts`,
  `ImageSurface.tsx`, `TabArea.tsx`, `tabs.ts`, `tabStorage.ts`, `route.ts`.
- **Commands:** built-in commands and completion for bare skill names.
  `commands.ts`, `CommandMenu.tsx`.
- **Settings and usage:** a searchable model picker, the `agy` icon with no
  effort control, and fuller quota and context display. `SettingsControl.tsx`,
  `settings.ts`, `HarnessIcon.tsx`, `Meter.tsx`, `usage.ts`.
- **Approvals:** structured approvals, including a child's directory or
  worktree, and handling for unknown payloads. `approval.ts`,
  `ApprovalCard.tsx`.
- **Drafts:** drafts and images saved for existing sessions, kept separate
  between tabs, in `promptStorage.ts`. The old `DraftFolder.swift:6–18` saved
  drafts only for new sessions.

These are the web client's own equivalents of native features, not
requirements for a native app: browser URLs, the Home Screen app, the event
stream, and in-page notices (`navigation.ts`, `connection.ts`, `notices.ts`,
`PhoneLayout.tsx`).

Already in the old app:

- basic child-session trees and messages
- file text and transcript images
- rename, pin and archive
- approval cards and questions
- Mac notifications
- usage and context
- settings
- native reconnect

## Conflicts with project rules and docs

- **The web-client rules don't apply to Swift.** `AGENTS.md` lines 67–97 (CSS
  tokens, Lucide, idiomatic React, Safari and Home Screen behavior) cover the
  web client. A native app would be added alongside it, not replace it, unless
  someone deliberately changes the product and the rules.
- **Native tests have no policy.**
  - Tests (`AGENTS.md` 99–143) require Vitest and headless Playwright against
    the real daemon.
  - Native XCUITest isn't forbidden, but a revival would need its own policy
    for Swift tests, CI and screenshots.
  - It would also need to decide whether Swift gets design tokens and SF
    Symbols. These are recommendations, not current rules.
- **Old tooling that breaks current rules.** Don't revive it as the default.
  - It created and deleted simulators. Agents may use only the existing shared
    simulator named `Ox`.
  - Its Mac UI tests took over the screen and the menu bar.
  - Agents may not look at screenshots unless the user asks (`AGENTS.md`
    25–32).
  - Agents never answer Mac prompts they didn't raise (`AGENTS.md` 63–64).
- **Architecture.** `docs/dev/architecture.md:34–50,56–75,159–175` already
  allows paired native clients, while `oxd` owns state and the relay serves
  the web client. Keep that boundary: no daemon or MCP server owned by the app,
  and no other source of state.
- **Docs to update:**
  - `README.md`
  - `CONTRIBUTING.md`
  - the source-layout and testing sections of `AGENTS.md`
  - `docs/installation.md`, covering launchd and native installation
  - any interaction, storage and troubleshooting guides and screenshots the
    app affects

  `docs/dev/web-client.md` covers only the web client.
