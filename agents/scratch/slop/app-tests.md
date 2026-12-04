# Slop hunt: app tests and scripts

Area: `apple/Tests/OxKitTests`, `apple/macOS/Tests`, `apple/iOS/Tests`,
`apple/iOS/test.py`, `apple/iOS/install.py`, `apple/build.sh`,
`apple/bundle_test.py`, `scripts/`. Every file read in full. `apple/Sources`
read only where a test needed it to judge a finding.

## Findings

### SLOP-AT-1

- **Kind:** dead code + hollow test
- **Where:** `apple/macOS/Tests/ApprovalTests.swift:13-33`
- **Claim:** `testAllowRunsTheCall` skips itself on its first statement, so its
  whole body — the card checks, the Allow click, the tool row — never runs and
  cannot catch a regression.
- **Proof:**

  ```swift
  func testAllowRunsTheCall() throws {
      throw XCTSkip("the opened call's output text starts with its exit code, which the output query misses")
      try launchWaiting()
      let card = app.element("permission-request")
      expectExists(card, "the approval shows in the composer")
      ...
      expectExists(output, "the opened call shows its output")
  }
  ```

  The only assertion that runs is the throw. Swift marks everything after it
  "will never be executed". `testDenyStopsTheCall` and
  `testCommandReturnAllows` cover the same allow/deny path, so nothing is lost
  when the body goes. `grep -rn XCTSkip apple/macOS/Tests` is this line only.
- **Removable:** 19 lines

### SLOP-AT-2

- **Kind:** dead code
- **Where:** `apple/macOS/Tests/OxUITestCase.swift:219`
- **Claim:** `OxUITestCase.settingsMenu` has no caller; every test goes through
  `menuButton("composer-settings", …)` instead.
- **Proof:** `grep -rn settingsMenu apple/macOS apple/Tests apple/iOS` returns
  the declaration alone:

  ```
  apple/macOS/Tests/OxUITestCase.swift:219:    var settingsMenu: XCUIElement { element("composer-settings") }
  ```

  (`settingsMenu` in `apple/Sources` is an unrelated view modifier.)
- **Removable:** 1 line

### SLOP-AT-3

- **Kind:** dead code
- **Where:** `apple/macOS/Tests/Fixture.swift:101`
- **Claim:** `Fixture.session(_ label:)` has no caller; tests find sessions by
  `fixture.sessions[i]` or by `app.session(labeled:)`.
- **Proof:** `grep -rn '\.session("' apple/macOS/Tests` returns nothing; the
  only mentions of `Fixture.session` are the declaration:

  ```swift
  func session(_ label: String) -> Session? { sessions.first { $0.label == label } }
  ```

- **Removable:** 1 line

### SLOP-AT-4

- **Kind:** dead code (field)
- **Where:** `apple/macOS/Tests/Fixture.swift:46-50`
- **Claim:** `Fixture.Session.workspace` is decoded and never read, so it is a
  field every reader must carry for nothing.
- **Proof:** `grep -rn '\.workspace\b' apple/macOS/Tests apple/iOS` matches only
  `app.workspace(…)` UI queries and `WorkspaceSpec`; no `fixture.sessions[…].workspace`
  or `session.workspace`. The JSON key is simply absent from the struct if the
  field goes, since `Decodable` ignores unknown keys.
- **Removable:** 1 line

### SLOP-AT-5

- **Kind:** dead code (parameter)
- **Where:** `apple/Tests/OxKitTests/StoreTests.swift:150-153`
- **Claim:** `snapshot`'s `model:` parameter is never passed, so its default is
  the only value any test sees.
- **Proof:** every call is `snapshot()`, `snapshot(history)`,
  `snapshot(queued:)` or `snapshot(approvals:…)`
  (`grep -n "snapshot(" apple/Tests/OxKitTests/StoreTests.swift`); no call site
  mentions `model:`. The declaration:

  ```swift
  private func snapshot(
      _ history: [[String: Any]] = [], queued: [[String: Any]] = [], model: String = "claude-haiku-5-5",
      approvals: [[String: Any]] = []
  ) -> [String: Any]
  ```

- **Removable:** 1 line

### SLOP-AT-6

- **Kind:** duplication
- **Where:** `apple/Tests/OxKitTests/WireTests.swift:179-182` and `:200-203`
  (plus a third variant at `:256-260`)
- **Claim:** the same request-encoding helper is written three times, byte for
  byte in two of them.
- **Proof:**

  ```swift
  // 179-182 (encodesOpenRouterRequestsAndDecodesKeySet)
  func encoded(_ request: Request) throws -> (method: String, params: [String: AnyHashable]) {
      let object = try json(String(decoding: request.line(id: RequestID(value: 7)), as: UTF8.self))
      return (object["method"] as! String, object["params"] as! [String: AnyHashable])
  }

  // 200-203 (listRequestsEncodeToTheirProtocolLines)
  func encoded(_ request: Request) throws -> (method: String, params: [String: AnyHashable]) {
      let object = try json(String(decoding: request.line(id: RequestID(value: 7)), as: UTF8.self))
      return (object["method"] as! String, object["params"] as! [String: AnyHashable])
  }

  // 256-260 (requestsEncodeToTheirProtocolLines), same body, [String: String] params
  ```

- **Removable:** 8 lines

### SLOP-AT-7

- **Kind:** hollow test (duplicate)
- **Where:** `apple/Tests/OxKitTests/WireTests.swift:193-197` vs `:361-366`
- **Claim:** the assertion inside `encodesOpenRouterRequestsAndDecodesKeySet`
  is the whole of `emptyResultDecodesAsDone`, so one of the two can go without
  losing a behavior.
- **Proof:**

  ```swift
  // 193-197
  guard case .reply(_, .done)? = try decode(reply(1, [String: Any]()), kind: .done) else {
      Issue.record("openrouter/set's reply is not done")
      return
  }
  // 361-366
  guard case .reply(_, .done)? = try decode(reply(3, [String: Any]()), kind: .done) else {
      Issue.record("not done")
      return
  }
  ```

  Only the request id `1` vs `3` differs, and neither reads it.
- **Removable:** 5 lines

### SLOP-AT-8

- **Kind:** duplication (and inconsistent names)
- **Where:** `apple/Tests/OxKitTests/StoreTests.swift:1433-1435` and `:1530-1532`
- **Claim:** two helpers named `refuse` build the same JSON-RPC error line in
  two shapes, and ten call sites bypass both and paste the literal.
- **Proof:**

  ```swift
  // 1433
  private func refuse(_ h: Harness, _ id: Int, _ message: String) throws {
      try h.peer.write(line(["jsonrpc": "2.0", "id": id, "error": ["code": -32000, "message": message]]))
  }
  // 1530
  private func refuse(_ id: Int, _ message: String) -> String {
      line(["jsonrpc": "2.0", "id": id, "error": ["code": -32000, "message": message]])
  }
  ```

  Inline copies: 309, 488, 561, 695, 746, 940, 1061, 1400, 2093, 2120 — e.g.
  `try h.peer.write(line(["jsonrpc": "2.0", "id": request.id, "error": ["code": -32602, "message": "use configure"]]))`.
- **Removable:** 8-20 lines

### SLOP-AT-9

- **Kind:** duplication
- **Where:** `apple/macOS/Tests/DaemonLauncherTests.swift:29-40` vs
  `apple/Tests/OxKitTests/Support.swift:158-191`
- **Claim:** `serve(_:)` is a second hand-rolled "listening Unix socket that
  stands in for oxd", written after `UnixPeerListener` already does it.
- **Proof:**

  ```swift
  // DaemonLauncherTests.swift:29-40
  private func serve(_ path: String) -> Int32 {
      var address = sockaddr_un()
      address.sun_family = sa_family_t(AF_UNIX)
      withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
      let fd = socket(AF_UNIX, SOCK_STREAM, 0)
      let bound = withUnsafePointer(to: &address) {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
      }
      precondition(fd >= 0 && bound == 0 && listen(fd, 1) == 0)
      return fd
  }
  // Support.swift:170-182 — the same sockaddr_un, bind and listen, by path
  ```

  The tests share one target (`swift test` builds both `OxKitTests` and the
  Mac UI tests' helpers), so one listener would do. `UnixPeerListener` also
  cleans up its temporary directory; `serve` leaves the socket for the test to
  `unlink` by hand (line 147).
- **Removable:** 12 lines

### SLOP-AT-10

- **Kind:** duplication + hollow assertion
- **Where:** `apple/Tests/OxKitTests/DaemonLauncherTests.swift:141-153`
- **Claim:** the same expectation — dial throws `DialError.notListening` — is
  asserted twice for two different preconditions (socket file present, socket
  file unlinked), so the pair cannot tell the two apart.
- **Proof:**

  ```swift
  close(server)
  // A socket file left behind refuses the connection.
  await #expect {
      _ = try await launcher.dial(path: socket)
  } throws: { error in
      if case .notListening(socket)? = error as? DialError { true } else { false }
  }
  unlink(socket)

  await #expect {
      _ = try await launcher.dial(path: socket)
  } throws: { error in
      if case .notListening(socket)? = error as? DialError { true } else { false }
  }
  ```

  If `unlink` were removed, both blocks would still pass.
- **Removable:** 7 lines

### SLOP-AT-11

- **Kind:** duplication
- **Where:** `apple/Tests/OxKitTests/StoreTests.swift:520-531` vs the
  `Harness.open` helper at `:107-115`
- **Claim:** `draftSurvivesSwitchingAndReconnecting` re-implements
  `Harness.open` twice inline: select, read the `session/get`, answer it with a
  snapshot, wait for `.live`.
- **Proof:**

  ```swift
  // 520-523
  h.store.select(top)
  let get = try h.peer.request()
  try h.peer.write(reply(get.id, snapshot()))
  try await waitUntil { if case .live(top, _) = h.store.transcript { true } else { false } }
  // 526-531 — the same four steps again for pinned
  // helper 107-115
  func open(_ session: String, history: [[String: Any]], approvals: [[String: Any]] = []) async throws {
      store.select(session)
      let request = try peer.request()
      ...
      try await waitUntil { self.live != nil }
  }
  ```

  Other tests already call `try await h.open(top, history: [])` (954, 981, 1692).
- **Removable:** 8 lines

### SLOP-AT-12

- **Kind:** duplication
- **Where:** `apple/Tests/OxKitTests/StoreTests.swift:1091-1097`,
  `:1114-1125`, and the `listing(adding:workspaces:)` helper at `:1553-1564`
- **Claim:** three places decode the fixture listing, dig
  `listing["workspaces"][0]["sessions"]`, edit it and put it back.
- **Proof:**

  ```swift
  // 1091-1097 (eventsChangeTheListing)
  var listing = try listingFixture
  var workspaces = listing["workspaces"] as! [[String: Any]]
  workspaces[0]["sessions"] = (workspaces[0]["sessions"] as! [[String: Any]]).filter {
      ![pinned, "Tg1qhqfJq47"].contains($0["session_id"] as! String)
  }
  listing["workspaces"] = workspaces

  // 1114-1125 (notificationsWithdrawWhenTheApprovalEnds)
  var listing = try listingFixture
  var workspaces = listing["workspaces"] as! [[String: Any]]
  workspaces[0]["sessions"] = (workspaces[0]["sessions"] as! [[String: Any]]).compactMap { … }
  listing["workspaces"] = workspaces

  // 1553-1564 — the same open, mutate, close, behind a named helper
  ```

- **Removable:** ~15 lines

### SLOP-AT-13

- **Kind:** defensive code for impossible states
- **Where:** `apple/Tests/OxKitTests/StoreTests.swift:119, 191, 311, 347`
- **Claim:** four `guard … else { return }` silently pass the test where the
  preceding `waitUntil` already guarantees the state, so a broken store makes
  the test end green instead of failing.
- **Proof:**

  ```swift
  // 190-191
  try await waitUntil { if case .up = store.link { true } else { false } }
  guard case .up(let original) = store.link else { return }
  // 309-311
  try await waitUntil { if case .failed = h.store.transcript { true } else { false } }
  guard case .failed(let id, let message) = h.store.transcript else { return }
  ```

  The rest of the file records a failure (`Issue.record("transcript is \(…)")`,
  lines 294, 330, 337) — same situation, opposite outcome.
- **Removable:** 0 lines (2-line edits)

### SLOP-AT-14

- **Kind:** over-engineering / dead branch
- **Where:** `apple/macOS/test.py:94-95`, reached from `SkillSpec` at
  `apple/macOS/Tests/Fixture.swift:34-37`
- **Claim:** the stand-in oxd writes an `argument-hint` front-matter field from
  a key its only client, `SkillSpec`, has no field for, so the branch cannot
  run.
- **Proof:**

  ```swift
  // Fixture.swift:34-37
  struct SkillSpec: Encodable {
      var name: String
      var description: String
  }
  ```

  ```python
  # test.py:94-95
  if "argument_hint" in skill:
      front.append(f"argument-hint: {skill['argument_hint']}")
  ```

  `grep -rn argument_hint apple/macOS` finds only these two lines; every UI
  test builds `SkillSpec(name:description:)`.
- **Removable:** 2 lines

### SLOP-AT-15

- **Kind:** hollow assertion
- **Where:** `scripts/stack.test.mjs:110`
- **Claim:** `assert.equal(process.kill(id, 0), true)` cannot fail: `kill` either
  throws or returns `true`, so the assertion only restates that the line before
  it did not throw.
- **Proof:**

  ```js
  const after = snapshot(paths);
  assert.notEqual(after.ox, before.ox);
  assert.equal(after.oxd, before.oxd);
  assert.equal(process.kill(Number(after.oxd), 0), true);
  ```

  The file's own `alive()` (line 349) is the form that can fail:

  ```js
  function alive(id) {
    try {
      process.kill(id, 0);
      return true;
    } catch {
      return false;
    }
  }
  ```

- **Removable:** 1 line

### SLOP-AT-16

- **Kind:** duplication
- **Where:** `scripts/stack.test.mjs:211-225` (`signalStack`) vs `:257-268`
  ("a second Ctrl-C forwards SIGINT")
- **Claim:** the second test copies `signalStack`'s opening — start with the
  `record` handlers, collect pids, emit SIGINT, wait for every `.int` mark —
  adding one extra emit.
- **Proof:**

  ```js
  // signalStack, 212-219
  const names = ["oxd", "ox"];
  const signals = new EventEmitter();
  const paths = await start({ handlers: Object.fromEntries(names.map((name) => [name, record])), signals });
  const pids = names.map((name) => Number(pid(paths[name])));
  signals.emit(signal);
  if (signal === "SIGINT") {
    await until(() => names.every((name) => existsSync(`${paths[name]}.int`)));

  // "a second Ctrl-C forwards SIGINT", 258-264
  const names = ["oxd", "ox"];
  const signals = new EventEmitter();
  const paths = await start({ handlers: Object.fromEntries(names.map((name) => [name, record])), signals });
  const pids = names.map((name) => Number(pid(paths[name])));
  signals.emit("SIGINT");
  await until(() => names.every((name) => existsSync(`${paths[name]}.int`)));
  ```

- **Removable:** ~8 lines

### SLOP-AT-17

- **Kind:** hollow assertion (restates the wait)
- **Where:** `scripts/stack.test.mjs:102-111`, `:113-122`, `:176-183`
- **Claim:** each test asserts process identities the `until` immediately above
  already required, so the assertion cannot fail on its own.
- **Proof:**

  ```js
  // 106-108
  await until(() => lines.includes("restarted ox") && pid(paths.ox) !== before.ox);
  const after = snapshot(paths);
  assert.notEqual(after.ox, before.ox);
  // 117-119
  await until(() => lines.includes("restarted oxd") && pid(paths.oxd) !== before.oxd);
  const after = snapshot(paths);
  assert.notEqual(after.oxd, before.oxd);
  ```

  `until` fails the test itself after 5 s (`assert.fail("timed out")`, line 68),
  so the repeat adds no coverage.
- **Removable:** 3 lines

### SLOP-AT-18

- **Kind:** inconsistent names
- **Where:** `apple/Tests/OxKitTests/Support.swift:16` and
  `apple/Tests/OxKitTests/DaemonLauncherTests.swift:45`
- **Claim:** two functions called `waitUntil` with opposite contracts: one
  fails the test on timeout and observes state changes, the other polls and
  returns quietly after a minute.
- **Proof:**

  ```swift
  // Support.swift:16-23
  func waitUntil(timeout: Duration = .seconds(10), …) async throws {
      while !condition() {
          try #require(ContinuousClock.now < deadline, "the condition did not hold within \(timeout)", …)
  // DaemonLauncherTests.swift:44-49
  private func waitUntil(_ condition: () -> Bool) async {
      let deadline = ContinuousClock.now + .seconds(60)
      while !condition(), ContinuousClock.now < deadline {
          try? await Task.sleep(for: .milliseconds(10))
      }
  }
  ```

  The private one is justified (a `DaemonLauncher` is not `@Observable`, so the
  observation-driven wait cannot see it), but the name says nothing about not
  failing, and a timeout leaves the caller asserting against a log that is
  still empty.
- **Removable:** 0 lines (rename, e.g. `waitUntil` → `pollUntil`)

## Checked and clean

- Fixtures: `get.jsonl`, `harness.jsonl`, `list.jsonl`, `configured.jsonl`,
  `approvals.jsonl`, `stream.jsonl` are each loaded by a test.
- Every helper in `Support.swift` (`event`, `update`, `reply`, `line`, `json`,
  `png`, `gif`, `image`, `Peer`, `UnixPeerListener`, `TCPPeerListener`) has
  callers; every `Spec` field is read by `apple/macOS/test.py`.
- `scripts/dev.mjs`, `apple/build.sh`, `apple/bundle_test.py`,
  `apple/iOS/install.py` (whose `IPHONE=<udid>` message matches the Makefile's
  `make iphone`), and `scripts/metrics.py` have no dead functions or branches.
- The `XCTSkip` in `OxUITestCase.requireClaude` skips on a condition
  (`OX_CLAUDE` unset), which is the intended use.
