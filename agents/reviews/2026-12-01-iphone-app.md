# Review of Ox.app on iPhone and the shared composer

## Scope and coverage

The `iphone-app` branch against base `643e133` (`main`): commit `7cd1cb8`
("Run Ox.app natively on iPhone") and the uncommitted working tree on top of
it, checked against [the native iPhone plan](../plans/2026-12-01-native-iphone.md),
its [review](2026-12-01-native-iphone.md), and the decisions the user made in
this session: macOS 26 and iOS 26, the shared glass composer and settings
menu, the draft's workspace and worktree rows, composer focus and mounting,
the workspace header's context menu, monochrome sidebar icons, the approval
card above the composer, one bubble per prompt, `DialError.notListening`, and
`oxd` listening on its Tailscale addresses.

The committed listener, connection, store, and attachment work passed its own
review and two verification rounds, so this review traced it again only where
the uncommitted changes reach it. The requirements diff matches the plan's two
approved requirements word for word. No open `bug` issue covers the findings
below.

Gaps:

- The iPhone simulator test (`apple/iOS/test.py`) and a look at the Mac app
  through `make dev` were not run, by instruction. Both observe the composer,
  draft rows, approval card, and transcript bubbles this change alters.
- No second machine was available to send a packet for the Mac's Tailscale
  address over the LAN; F5 rests on the host's IP input setting.

## Summary

| ID | Severity | Category      | Action   | Status | Title                                                       |
| -- | -------- | ------------- | -------- | ------ | ----------------------------------------------------------- |
| F1 | Medium   | Requirements  | Fix      | Resolved | The iPhone session header no longer shows the directory   |
| F2 | Low      | Correctness   | Fix      | Resolved | `newSessionBinding` reads main-actor state from a nonisolated function |
| F3 | Low      | Intent        | Rejected | —      | The sidebar's needs-action icon stays orange                |
| F4 | Low      | Documentation | Fix      | Resolved | The approval card's comments describe the old layout      |
| F5 | Low      | Security      | Rejected | —      | The Tailscale listener could take connections from the LAN  |
| F6 | Low      | Security      | Rejected | —      | A LAN address in 100.64.0.0/10 would get a listener         |
| F7 | Low      | Documentation | Fix      | Resolved | Shared view comments still promise the directory in the title |
| F8 | Low      | Documentation | Fix      | Resolved | The source map omits oxd's Dock files                       |

## F1. The iPhone session header no longer shows the directory

Medium · Requirements · Fix · `apple/Sources/Ox/TranscriptView.swift:186`

On iPhone, an open session shows only its label in the navigation bar. The
directory it works in appears nowhere, so **Session header** ("A session shows
its label and the directory it works in") no longer holds on iPhone. The
new-session draft also loses its workspace path, which `DraftView`'s comment
still promises.

### Evidence

The uncommitted change removed the iOS branch's principal toolbar item, which
showed the title over the directory. The iOS branch of `sessionTitle` is now
`navigationTitle(title).navigationBarTitleDisplayMode(.inline)`, and
`directory` is unused there. No other view on iOS reads `Session.directory`
(`grep -rn '\.directory' apple/Sources/Ox` finds only the `sessionTitle`
call).

### Action

Show the directory as the navigation subtitle on both platforms. With iOS 26
as the deployment target, `navigationSubtitle` is available on iOS (the iOS
26 SDK's SwiftUI interface marks it `@available(iOS 26.0, …)`), so
`sessionTitle` can be one body: `navigationTitle(title).navigationSubtitle(directory ?? "")`,
plus the inline display mode on iOS. Check the session view and the draft in
the simulator; this is a view modifier with no layer cheaper than that look.

## F2. `newSessionBinding` reads main-actor state from a nonisolated function

Low · Correctness · Fix · `apple/Sources/Ox/ComposerView.swift:247`

The new free function `newSessionBinding` builds a `Binding` whose closures
read `store.newSession` and call `store.editNewSession`, both main-actor
isolated, from a function that is not `@MainActor`. Its callers run on the main
actor, so nothing misbehaves today, but the build now carries these warnings,
and they become errors in the Swift 6 language mode.

### Evidence

`make mac` prints four warnings, all from this function, and none elsewhere:
`main actor-isolated property 'newSession' can not be referenced from a
Sendable closure` (lines 251 and 253), `capture of 'field' with non-Sendable
type 'WritableKeyPath<NewSessionForm, Value>'` (251, 254), and `call to main
actor-isolated instance method 'editNewSession' in a synchronous nonisolated
context` (255). The `workspace` binding it replaced was a property of a view,
which is main-actor isolated.

### Action

Mark `newSessionBinding` `@MainActor`, and check that `make mac` builds without
warnings. No test: the compiler is the check.

## F3. The sidebar's needs-action icon stays orange

Low · Intent · Rejected · `apple/Sources/Ox/SidebarView.swift:213`

The decision was monochrome sidebar status icons. The change sets
`.foregroundStyle(.secondary)` on the icon group, but the needs-action case
keeps its own `.foregroundStyle(.orange)`, which, being inner, wins. A session
waiting on an approval still shows an orange icon while every other state is
secondary.

### Evidence

Traced from source: the `requiresAction` branch's modifier is applied to the
`Image` inside the `Group` that carries `.secondary`, and SwiftUI uses the
innermost foreground style.

### Action

Rejected after the review: it misreads the intended behavior. The user's
objection was to the accent-blue tint on every icon. Orange is a status color
that marks a session needing the user, and the top-level agent kept it on
purpose. Nothing the user said contradicts that.

## F4. The approval card's comments describe the old layout

Low · Documentation · Fix · `apple/Sources/Ox/ApprovalsView.swift:4`

`PendingView`'s comment says the approval sits "on a card tucked beneath the
composer's box", but the composer now stacks the card above the box
(`ComposerView.swift`, `VStack { PendingView; box }`). The `.id(approval.id)`
comment at line 21 says the next approval starts "with its own expansion and
scroll offset", but the raw-input expander was removed and only the scroll
offset remains.

### Evidence

Read from source against the decided layout.

### Action

Say the card sits above the composer's box, and drop "expansion" from the
`.id` comment.

## F5. The Tailscale listener could take connections from the LAN

Low · Security · Rejected · `cmd/oxd/main.go:99`

`oxd` now binds the Mac's Tailscale addresses directly. On a host that uses
the weak host model, a machine on the same Wi-Fi could send packets for the
Mac's 100.x address to its LAN interface and reach `oxd` without going through
Tailscale.

### Evidence

macOS here runs with `net.inet.ip.check_interface: 1` and
`net.inet6.ip6.check_interface: 1`, the strong host model: a packet for the
utun interface's address that arrives on another interface is dropped. The
Mac's Tailscale addresses (`100.110.111.81`, `fd7a:115c:a1e0::a501:6f95`)
live on the utun interface only.

### Action

Rejected: a typical macOS setup drops such packets, so the trigger needs an
unusual network configuration.

## F6. A LAN address in 100.64.0.0/10 would get a listener

Low · Security · Rejected · `cmd/oxd/main.go:143`

`isTailscale` picks addresses by range alone. A Mac whose own LAN or VPN
interface had an address in 100.64.0.0/10 would get an `oxd` listener on that
network.

### Evidence

Traced from source: `tailscaleAddresses` checks each interface address
against the ranges, not the interface.

### Action

Rejected: a Mac's own interface holding a carrier-grade NAT address is an
unusual environment, and Tailscale itself conflicts with such a network.

## F7. Shared view comments still promise the directory in the title

Low · Documentation · Fix · `apple/Sources/Ox/TranscriptView.swift:4`

`DetailView`'s comment says the transcript is "titled with its label and
directory", and `DraftView`'s (line 108) says the draft is "titled New Session
with its workspace's path". Both views build for iPhone too, where, under the
new **Session header** requirement, the title shows the label alone.

### Evidence

Read from source: `sessionTitle` (line 186) shows the directory only in its
macOS branch.

### Action

Say the directory or path shows on the Mac in both comments.

## F8. The source map omits oxd's Dock files

Low · Documentation · Fix · `AGENTS.md:40`

The source map in `AGENTS.md` lists every file under `cmd/oxd`, but not the
new `dock_darwin.go` and `dock_other.go`.

### Evidence

Read from `AGENTS.md`: the `cmd/oxd` entry lists `main_test.go`, `main.go`,
`menubar.go`, and `menubar.png`.

### Action

Add both files to the `cmd/oxd` entry: `dock_darwin.go` keeps the menu bar
`oxd` out of the Dock, and `dock_other.go` is its no-op elsewhere.

## Checks run

- `make test` (lint, Go race suite, dev runner tests): passed.
- `make mac-test`: 177 tests in 13 suites passed.
- `make mac`: built `apple/build/Ox.app` with the four warnings in F2.
- `make ios`: build succeeded.
- `dprint check`: passed.
- `apple/iOS/test.py` and a look at Ox.app through `make dev`: not run, by the
  caller's instruction not to drive the simulator or start Ox processes.
- `make live`: not needed; nothing changes how Ox drives Claude Code.

## Verification 1

The uncommitted working tree on `7cd1cb8`, after the fixes for this review
and the new Dock change (`cmd/oxd/dock_darwin.go`, `cmd/oxd/dock_other.go`,
and the `hideFromDock` call in `cmd/oxd/menubar.go`).

| ID | Status   | Evidence |
| -- | -------- | -------- |
| F1 | Resolved | The user approved new text for **Session header**, "A session shows its label, and on the Mac the directory it works in.", now in `docs/functional-requirements.md`. `sessionTitle` shows the directory as the navigation subtitle on the Mac and the label alone on iPhone, which matches it. |
| F2 | Resolved | `newSessionBinding` is `@MainActor`. `make mac` and `make ios` build with no warnings. |
| F3 | Rejected | Kept on purpose; see F3. |
| F4 | Resolved | `PendingView`'s comment places the card above the composer's box, and the `.id(approval.id)` comment mentions only scroll offsets. |

The Dock change has no defect. `dock_darwin.go` is selected by its file name
suffix and `dock_other.go` by `//go:build !darwin`, so exactly one
`hideFromDock` builds on each platform. `systray` locks the main goroutine to
the main thread in its `init`, so `runInMenuBar` calls
`setActivationPolicy:` on the main thread, before `systray.Run` starts the run
loop. `systray` itself never sets an activation policy (it only sets the app's
delegate in `systray_darwin.m`), so nothing overrides it. The top-level agent
confirmed it live: `lsappinfo` reported a menu bar `oxd` started from a copied
bundle as a UIElement. There is no automated test; observing a Dock icon needs
a running AppKit app, and that live check is the cheapest one.

New findings: F7 and F8.

Checks run on this tree:

- `make test`: passed, including `cmd/oxd` with the cgo file.
- `GOOS=linux CGO_ENABLED=0 go vet ./cmd/oxd`: passed, as CI's ubuntu build
  needs.
- `go build ./cmd/oxd` without the race detector, as `make install` builds it:
  passed.
- `make mac-test`: 177 tests passed. `make mac` and `make ios`: built with no
  warnings.
- `apple/iOS/test.py` and a look at Ox.app through `make dev`: not run, by the
  caller's instruction.

## Verdict

Ready to commit. F1, F2, F4, F7, and F8 are resolved; F3, F5, and F6 are
rejected.
