# Run native Ox on iPhone and Mac

## Goal

Run the same Ox client on iPhone and Mac. The phone reaches the Mac running
`oxd` through the user's existing Tailscale network. On either device, the user
can work with the same workspaces and sessions, send prompts with images, view
live output, change settings, and answer approvals.

## Related code

- `cmd/oxd/main.go` owns the local listener and daemon lifetime.
  `internal/server/server.go` accepts ordered JSON-RPC streams and owns their
  session access. `internal/config/config.go` validates daemon settings.
- `macos/Sources/OxKit/Connection.swift` frames and decodes replies and
  notifications. `Store.swift` requests fresh snapshots and settles pending
  requests when a connection ends.
- `macos/Sources/Ox` holds the SwiftUI views. Its app entry point, prompt editor,
  image pickers and views, commands, notifier, and snapshot contain the Mac
  integrations. `macos/Sources/OxKit/Daemon.swift` starts the daemon on Mac.
- Tailscale Serve's [TCP forwarder](https://tailscale.com/docs/reference/tailscale-cli/serve#use-a-tcp-forwarder)
  can send the ordered byte stream to a loopback port without changes to its
  contents. The existing Mac uses Tailscale's standalone GUI variant.
  [Tailscale's Unix-socket setup](https://tailscale.com/docs/reference/examples/serve#share-a-basic-file-server)
  requires root and has sandbox limits on Mac.

## Decisions

### One client

Use one `OxKit` and the existing SwiftUI session list, drafts, transcript,
approvals, and composer. An iOS Xcode app target builds the same `Sources/Ox`
and links the local Swift package's `OxKit` product. Keep the existing Mac
Swift package build and test entry points. Condition the small integrations
for scene startup, app commands and snapshots, clipboard, editor, and image
selection or display. Use a split view that collapses to list and detail on
iPhone. Selecting a row opens its transcript, Back returns to the list, and
New Session opens the shared draft even when there is no selection. The phone
supplies the absolute directory path on the Mac. The daemon still checks it.

### One protocol

Add an optional `iphone_port` to `oxd`'s configuration. When enabled, `oxd`
serves the existing protocol on `127.0.0.1` as well as its private Unix socket.
The daemon binds both before serving, reports which address failed if either
bind fails, and closes both as it stops.
The user enables Tailscale Serve TCP for that loopback port and enters the
Mac's Tailscale name or IP and port on the iPhone. The app remembers one
endpoint in local settings. Ox uses the private tailnet's existing access
rules with no Ox password, token, pairing code, or other credential. Anyone
with access to that port on the tailnet, or another account
that can connect to loopback on the host Mac, can control the Mac user's Ox
sessions. The setup is for a Mac and tailnet the user controls.

Before registering a TCP connection for replies and notifications, require a
JSON object as the first request, with a read deadline for that first line.
Close on an invalid first request so HTTP traffic cannot reach the JSON-RPC
loop by placing a request after its headers. Reserve `mcp/attach` for the Unix
socket. Once accepted, the existing request handler and connection queue own
the remote stream, so notification ordering, request IDs, images, and session
actions work as they do locally. The daemon still owns all agent state and
runs all agent processes on the Mac.

### Connection lifecycle

`Connection` continues to own request IDs, reply kinds and line decoding. Add
an asynchronous TCP stream using `NWConnection` on one serial queue, preserving
byte and message order and feeding the same line decoding as the existing Unix
stream. Use TCP keepalives to detect a connection that disappears silently
while the app is active. Socket errors, EOF, and a bounded connection attempt
end through the same close event. `Store` starts its listing and transcript
requests after the live connection is ready and rejects callbacks from a
connection that has been replaced. Keep connection lifecycle code together
outside the action and transcript logic in `Store.swift`.

The iOS app's scene starts or resumes the stored endpoint on entering the
foreground and cancels the connection and retry when it goes into the
background. A network failure while active uses the store's reconnect path.
Suspending or resuming a connection uses the same request settlement as a lost
connection. The same store and its drafts survive a background/foreground
cycle. Replace the store only when the selected Mac endpoint changes, so a
draft and selection for one Mac cannot be sent to another. The shared store
resnapshots the listing, selected transcript, and catalog after connecting.

This preserves **Live updates**, **Actions show at once**, **Every request
settles**, **Lost connection**, **Work outlives the app**, **Only the user
sends**, **Send cut off**, **Unsent text**, **Attached images in the composer**,
**Permission requests**, and **One answer per approval**. A disconnect fails
in-flight actions as it does today. A reconnect sends only state reads, including
reads for pending images, and keeps drafts on the device. The phone shows
approvals in the app. Mac notifications and daemon launch continue through the
existing Mac entry point.

## Check your assumptions

1. **One Mac on your Tailscale network.** Approved. Set up your Mac's private Tailscale
   endpoint once and enter it in Ox on iPhone. The phone opens and controls the
   sessions already on your Mac. Access follows your Tailscale rules and Ox has
   no separate login. Approved requirement:

   > **Ox on iPhone.** On iPhone, Ox connects to the Mac over the user's private
   > Tailscale network, where the user can open and control the same workspaces
   > and sessions without an Ox login or credential. A workspace added on
   > iPhone uses a directory path on the Mac.

2. **Sending from the iPhone keyboard.** Approved. On iPhone, Return inserts a line break
   and tapping Send submits the prompt. The Mac keeps its current behavior.
   Approved replacement for **Enter to send**:

   > **Enter to send.** On Mac, Return sends and Shift+Return starts a new line.
   > Return while composing with an input method does not send. On iPhone,
   > Return starts a new line and the Send button sends.

## Test plan

- Extend the server's protocol tests with a remote listener. A real TCP peer
  can list sessions and receive the same live update as the Unix peer. An
  HTTP-shaped stream with a JSON body is disconnected, and the remote stream
  cannot attach as a harness. Check the remote binding and default-disabled
  case through daemon startup tests. Add `iphone_port` validation cases to the
  existing config tests.
- Extend `ConnectionTests` and `StoreTests` with a local TCP peer and observable
  app state. Verify fragmented and coalesced lines preserve reply/update order,
  loss fails a pending send without resending, draft text survives, and
  reconnect reloads a changed transcript and pending approval. Verify a
  cancelled dial or old stream cannot change the replacement connection.
- In the iPhone simulator, connect to a disposable `oxd` with the development
  stack. Open a workspace and session, create and send a prompt, exercise an
  attachment and an approval, navigate back, and background/foreground the app
  while output arrives. See both clients reflect changes. Repeat the Mac views
  through `make dev`. Check a real iPhone route over Tailscale when a device is
  available, since a simulator using loopback doesn't prove that route.

## Implementation plan

1. Add `iphone_port` to `internal/config/config.go`. In `cmd/oxd/main.go` and
   `internal/server/server.go`, add the optional loopback listener and admit
   remote connections through the first-request gate. Use the local socket for
   `ox-mcp`. Add the Go tests alongside the existing suites.
2. Extend `macos/Sources/OxKit/Connection.swift` and add `TCPConnection.swift`
   for the serial Network framework stream. Keep one framing and request
   bookkeeping path. Adapt the store's connection lifecycle and its existing
   tests. Put daemon launch and Unix socket selection behind the Mac build.
3. Add `macos/Ox.xcodeproj` and a shared iOS build scheme, with iOS 18 as the
   deployment target to match the shared Swift APIs. Export the existing
   `OxKit` library in `macos/Package.swift` and build the shared application
   sources with the new app target. Use an app asset catalog for an iOS icon
   built from `macos/icon.svg`.
4. Move `ContentView` from `OxApp.swift` into a shared view. Add the iOS scene
   and endpoint editor in `iOSApp.swift`. Adapt `SidebarView.swift` and
   `TranscriptView.swift` for compact navigation, `ComposerView.swift` and
   `PromptEditor.swift` for the multiline iOS keyboard and Send control, and
   `ImageViews.swift` for iOS file/image picking, paste/drop, and display.
   Keep image validation in `OxKit` and reuse the same attachment and approval
   operations. Read the iOS scene's phase only to drive the connection lifecycle.
5. Update the owning documentation and run the two platform builds, protocol
   tests, and the checks above.

## Requirement changes

- **Added:** **Ox on iPhone.** On iPhone, Ox connects to the Mac over the user's
  private Tailscale network, where the user can open and control the same
  workspaces and sessions without an Ox login or credential. A workspace added
  on iPhone uses a directory path on the Mac.
- **Changed:** **Enter to send.** On Mac, Return sends and Shift+Return starts
  a new line. Return while composing with an input method does not send. On
  iPhone, Return starts a new line and the Send button sends.

## Documentation updates

- `README.md`: supported platforms, Xcode build and device install, and the
  `tailscale serve --bg --tcp=<port> tcp://127.0.0.1:<port>` setup, including
  selecting a port above 1024 and using a private tailnet and single-user Mac.
- `docs/configuration.md`: `iphone_port` validation and opt-in.
- `docs/architecture.md`: shared client sources and the listener and connection
  lifecycle on each platform.
- `docs/protocol.md`: the optional remote byte stream and which listener accepts
  `mcp/attach`.
