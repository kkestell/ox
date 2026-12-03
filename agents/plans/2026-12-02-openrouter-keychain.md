# Keep the OpenRouter API key in the Keychain

## Goal

Ur needs an OpenRouter API key. Today `oxd` reads it from `OPENROUTER_API_KEY`
in its environment, which Ox.app's `oxd` does not have unless the user arranged
it, and which every process `oxd` starts can read. After this change `oxd` keeps
the key in one macOS Keychain item it owns, Ox.app's Settings gain an OpenRouter
tab to save or remove it, and the key reaches each `ur` process through a pipe
no other process can read. `make dev`, `make live`, and the tests keep taking
the key from `.env`.

## Related code

- `internal/ur/agent.go:49` — `startAgent` checks `OPENROUTER_API_KEY` and
  starts `ur`, which inherits it.
- `internal/ur/ask.go:17` — `ask` runs `ur -ask`, which inherits the key.
- `internal/ur/harness.go:34` — `Harness` builds the Ur harness; the key source
  joins its parameters.
- `internal/ur/engine/main.go:78` — `ur` reads `OPENROUTER_API_KEY`.
- `internal/ur/engine/shell.go:129`, `internal/ur/engine/mcp.go:57` —
  `environment()` strips the key from commands' and the forwarder's
  environment.
- `cmd/oxd/main.go` — flags, `newHarnesses`, `server.New`; the one place the
  key source is chosen.
- `cmd/oxd/dock_darwin.go` — existing cgo against an Apple framework.
- `internal/server/methods.go:46` — `handle`'s method switch;
  `iphoneAddresses` is the pattern for a server-wide read.
- `internal/server/server.go:70` — `New`/`open` and the `Server` fields.
- `internal/server/client_test.go:22` — `newServer`, the test constructor.
- `apple/Sources/Ox/SettingsView.swift` — the Settings window, one iPhone
  section today.
- `apple/Sources/OxKit/Wire.swift`, `apple/Sources/OxKit/Store.swift:136,384,1027,1074`
  — `Request`, `ReplyKind`, `Reply`, and the `iphone` load/reply/fail path to
  copy.
- `scripts/dev.mjs:15` — `make dev`'s `oxd` flags.
- `apple/iOS/test.py:68` — starts `bin/oxd` with the key removed from its
  environment.
- Tests that set `OPENROUTER_API_KEY`: `internal/ur/ur_test.go` (166, 681,
  737–746, 1805, 1856, 1878), `internal/ur/engine/engine_test.go` (40, 84),
  `internal/ur/engine/shell_test.go:74`, `cmd/ox-mcp/main_test.go:583`,
  `internal/server/live_test.go:1352`.

## Decisions

- **Key source, one accessor.** A new package `internal/openrouter` declares
  `type Key interface { Get() (string, error); Set(key string) error; Clear() error }`
  and `var ErrNoKey = errors.New("no OpenRouter API key: set one in Ox's Settings")`.
  `Get` is the one accessor every consumer calls: it returns the stored key, or
  `ErrNoKey` when none is stored (a missing item or an empty value), or the
  source's own error. No consumer checks for an empty key. `cmd/oxd` builds
  one `Key` and hands `Get`, as a `func() (string, error)`, to each consumer
  that reads the key: the Ur harness here, and the Auto approval model PR #313
  adds. The server takes the whole `Key` for the `openrouter/*` methods. Two
  implementations:
  - `openrouter.Keychain{Service, Account, Label string}`: a generic-password
    item in the user's login keychain through the Security framework (cgo,
    darwin only). `oxd` uses service `ox`, account `openrouter`, label
    `Ox OpenRouter API key`. `Set` updates the item, or adds it when absent;
    `Clear` deletes it, and a missing item is success. Errors carry
    `SecCopyErrorMessageString`'s text. On other systems every method returns
    `the Keychain needs macOS`.
  - `openrouter.Memory`: a key behind a mutex, made with
    `openrouter.NewMemory(key)`. `make dev`, the iPhone UI tests, and Go tests
    use it.
- **Where the source is chosen.** `cmd/oxd` alone picks it, from a flag
  `-openrouter-key-env`: with it, `oxd` builds `openrouter.NewMemory` from
  `OPENROUTER_API_KEY` and unsets the variable, so no child inherits it;
  without it, `oxd` uses the Keychain item and ignores the variable.
  `scripts/dev.mjs` passes the flag. The cost: under `make dev`, Settings
  changes the in-memory key, which goes back to `.env`'s value when `oxd`
  restarts, and the Keychain code runs only in the installed app, so it is
  checked by hand. A plain "environment wins" rule would let a stale variable
  in the environment Ox.app's `oxd` inherits silently override the key the
  user saved in Settings.
- **Key to `ur` through fd 3, not the environment.** Any process of the same
  user reads another's environment with `ps -E` (checked on this Mac with a
  Node process), so a key in `ur`'s environment is readable by every agent
  shell. `startAgent` and `ask` call the accessor, return `ErrNoKey` as it
  is, wrap any other error as `read the OpenRouter API key: <err>`, write the
  key into an `os.Pipe`, close
  the write end, pass the read end as `cmd.ExtraFiles[0]`, and close it after
  start, on success or failure. The key is far below the pipe buffer, so the
  write does not block. `engine.Main` reads fd 3 to EOF and closes it before
  anything else; `run` takes the key as a parameter, so in-process engine tests
  pass it directly. `ur` refuses an empty key with
  `no OpenRouter API key on fd 3`. This replaces the brief's `cmd.Env`
  delivery; see Check your assumptions 1.
- **No stripping in `ur`.** With the key off every environment Ox sets,
  `environment()` in `internal/ur/engine/shell.go` goes, and the shell and the
  forwarder inherit `ur`'s environment unchanged. Its test case in
  `shell_test.go` goes with it.
- **No validation on save.** `openrouter/set` stores the key without calling
  OpenRouter. A wrong key shows as OpenRouter's `401 Unauthorized` on the first
  Ur prompt, which Ur already reports. See Check your assumptions 2.
- **Protocol.** `openrouter/get` returns `{"key_set": bool}`: true when `Get`
  returns a key, false on `ErrNoKey`, and any other error as the reply's.
  `openrouter/set {"key": string}` trims surrounding whitespace, refuses an
  empty key with invalid params `key is empty`, stores it, and replies `{}`.
  `openrouter/clear` deletes it and replies `{}`. A source error is an
  operation failure with its text. No method returns the key, and no log line
  contains it. No broadcast: the key changes only through these methods, and
  both writes are idempotent, so a client with a stale `key_set` never sends a
  request that fails because of it.
- **Requirements.**
  - *Ur sessions:* a send that starts an Ur session with no key is refused with
    the error above, shown on the send as any start failure is. Ur titling, when
    configured, logs the same error and keeps the first-line label.
  - *Actions show at once:* Save shows the stored state at once with a spinner
    in place of Remove; Remove shows the empty field at once with a spinner in
    place of Save. A refusal returns the tab to the state before the action,
    with oxd's message under it. The typed key lives in the tab's `@State`, so
    it is still in the field after a refused Save, and is cleared when the
    state becomes stored.
  - *Lost connection:* a save or removal in flight returns to the previous
    state with `lost connection to oxd`; the tab reloads `openrouter/get` when
    the link comes back up, which shows whether oxd stored it.
  - *Running sessions:* a running `ur` keeps the key it started with; a new key
    reaches an Ur session the next time it starts, after parking or a stop.
- **Construction.** Ox.app's tab state is one enum,
  `OpenRouterKey { absent, present, saving, removing }`, inside
  `Loaded<OpenRouterKey>?`, so a pending change and the stored fact cannot
  disagree: `saving` is reachable only from `absent` and `removing` only from
  `present`, so a refusal's previous state is the enum case's own. One
  `openRouterRequest: RequestID?` covers a load, save, or removal; Save and
  Remove are offered only while it is `nil`.
- **Ownership.** The key's one source is the Keychain item (or the dev
  `Memory`); `oxd` keeps no copy. The `Memory` mutex serializes session
  goroutines' `Get` with request goroutines' `Set` and `Clear`. Concurrent
  `openrouter/set` and `openrouter/clear` are independent requests; whichever
  the Keychain applies last wins, and every outcome is valid.
- **Settling.** A Keychain call can wait on macOS's access prompt when `oxd`'s
  signature no longer matches the item's access list, as after an ad-hoc
  signed `make install`. The wait ends when the user answers; a denial returns
  an error to the send or the Settings action. With an Apple Development
  identity, which `apple/build.sh` uses, rebuilt `oxd` keeps its designated
  requirement and no prompt appears.
- **Trust boundaries.** The item's access list trusts the `oxd` that created
  it, so another program, including `security find-generic-password -w` in an
  agent's shell, gets the macOS prompt instead of the key. The key travels
  from `oxd` to `ur` on an unnamed pipe only `ur` inherits. `openrouter/*`
  reach every client `oxd` serves, the Unix socket and the iPhone port, which
  can already run commands through sessions; none can read the key back.

## Check your assumptions

1. **Agents cannot read the key from a running Ur process.**
   - **Plan:** Ox hands the key to each Ur process through a private pipe, so
     no agent's shell command can read it.
   - **Alternative:** the environment variable the brief named. Any agent shell
     on the Mac, in a Claude or Ur session, could print the key with
     `ps -E` while an Ur session runs, which defeats keeping it in the
     Keychain.
2. **A mistyped key is accepted on Save.**
   - **Plan:** Save stores whatever was pasted; a wrong key shows up as
     OpenRouter's "401 Unauthorized" on the next Ur prompt.
   - **Alternative:** Save checks the key with OpenRouter first and refuses a
     bad one on the spot, at the cost of Save failing while offline and a
     network wait on every Save.
3. **New requirement text and the changed Ur requirement** (see Requirement
   changes).

## Test plan

- Ur harness, `internal/ur/ur_test.go`: `urHarness` takes the key source and
  passes a fixed `test-key`; the existing Authorization-header assertions show
  the key reached `ur` over fd 3. The two `OPENROUTER_API_KEY` refusal cases
  (737–746) become an accessor returning `openrouter.ErrNoKey`, which `Start`
  and `Ask` return unchanged, and another error, which reaches the caller
  wrapped. `Memory` itself gets a small `internal/openrouter` test: `Get` on an
  empty key returns `ErrNoKey`, and `Set`/`Clear` round-trip. Remove every
  `t.Setenv("OPENROUTER_API_KEY", …)`.
- `ur` engine, `internal/ur/engine/engine_test.go`: `run` takes the key; drop
  the `Setenv` lines. Add an empty-key case to `TestBadCommand`'s table or
  beside it: exit 1 with `no OpenRouter API key on fd 3`.
- Shell environment, `internal/ur/engine/shell_test.go:74`: remove the
  stripping case.
- Server, `internal/server/methods_test.go`: one new test drives
  `openrouter/get` (false), `openrouter/set` with `"  k \n"` then `get` (true),
  `set` with `"  "` refused as invalid params, `openrouter/clear` then `get`
  (false), and `clear` again succeeds. `newServer` passes `openrouter.NewMemory("")`.
  A second case gives the server a source whose methods fail and checks
  `get` and `set` reply with the error.
- `cmd/ox-mcp/main_test.go:583` and `internal/server/live_test.go:1352`: pass a
  fixed source (`test-key`; the live test reads `OPENROUTER_API_KEY`, which
  `make live` loads from `.env`, and fails as now when it is empty).
- `cmd/oxd/main_test.go`: `ur.Harness` call sites gain the source argument.
- Ox.app, `apple/Tests/OxKitTests/StoreTests.swift` beside the iPhone listener
  tests: load replies to `.present`/`.absent`; save goes `absent → saving →
  present` on success and back to `absent` with the message on refusal; remove
  mirrors it; a lost connection mid-save returns to `absent` with
  `lost connection to oxd`. `WireTests.swift`: the three requests' lines and
  `key_set` decoding.
- By hand, with `make install` signed by an Apple Development identity: save a
  key in Settings; Keychain Access shows `Ox OpenRouter API key`; an Ur session
  chats; `security find-generic-password -s ox -a openrouter -w` in a shell
  shows the macOS prompt rather than printing; `ps -E -p <ur pid>` shows no
  key; `make install` again and an Ur session starts with no prompt; Remove,
  then a send to a new Ur session shows the Settings message. Under `make dev`,
  the OpenRouter tab shows `.env`'s key as stored and Save/Remove work.

## Implementation plan

1. `internal/openrouter`: `key.go` (`Key`, `ErrNoKey`, `Memory`,
   `NewMemory`), `key_test.go`, `keychain_darwin.go` (cgo `Keychain` against
   Security and CoreFoundation), `keychain_other.go` (`Keychain` returning
   `the Keychain needs macOS`).
2. `internal/ur/engine/main.go`: `Main` reads fd 3 to EOF, closes it, and
   passes the key to `run(args, key, stdin, stdout, stderr)`; empty key exits 1.
   Update the usage comment. Delete `environment()` in `shell.go` and its uses
   there and in `mcp.go`; update `startForwarder`'s comment.
3. `internal/ur`: `Harness(command, endpoint, dir string, providers map[string][]string, key func() (string, error))`;
   a helper `keyPipe(key func() (string, error)) (*os.File, error)` that calls
   the accessor and returns the pipe's read end with the key written. `startAgent` and `ask` use it, set `cmd.ExtraFiles`, and close the
   read end after start.
4. `internal/server`: `Server.openrouter openrouter.Key` field; `New` and
   `open` take it; `openrouter/get`, `openrouter/set`,
   `openrouter/clear` in `handle`, implemented beside `iphoneAddresses`.
5. `cmd/oxd/main.go`: `-openrouter-key-env` flag; choose the source; pass
   `source.Get` to `ur.Harness` via `newHarnesses` and the source to
   `server.New`.
6. Update every test call site listed in the Test plan, and add the new cases.
7. `scripts/dev.mjs`: add `-openrouter-key-env` to `oxdArgs`, with a comment
   that `make dev` takes the key from `.env`. `apple/iOS/test.py`: pass the
   flag so its `oxd` runs with no key and never reads the Keychain.
   `Makefile`: the `.env` comment says the key serves `make dev`, `make live`,
   and tests.
8. OxKit: `Request.openRouterGet`, `.openRouterSet(String)`,
   `.openRouterClear`; `ReplyKind.openRouter` decoding `key_set` into
   `Reply.openRouter(Bool)`; set and clear reply `.done`. `Store`:
   `OpenRouterKey`, `openRouterKey: Loaded<OpenRouterKey>?`,
   `openRouterError: String?`, `openRouterRequest`, and `loadOpenRouterKey()`,
   `saveOpenRouterKey(_:)`, `removeOpenRouterKey()`; reply handling in
   `applyReply`; `failRequests` reverts a pending change as Decisions say.
9. `apple/Sources/Ox/SettingsView.swift`: a `TabView` with
   `Tab("iPhone", systemImage: "iphone")` holding the current form and
   `Tab("OpenRouter", systemImage: "key")` holding a grouped `Form`: when
   absent or removing, a `SecureField("API Key", …)` and Save (disabled while
   the trimmed text is empty or a request is pending); when present or saving,
   `LabeledContent("API Key")` showing a fixed row of bullets and Remove;
   a spinner replaces the button while a change is pending; the error as
   secondary text under the row; "Not connected to oxd." when the link is
   down. The tab loads on `.task(id: isUp)`, as the iPhone tab does. Each tab
   keeps the window's fixed width and fitted height.
10. Docs, below, then `make docs`.

## Requirement changes

- **Changed:** **Ur sessions.**
  - Old: "Ur chats through OpenRouter with the user's `OPENROUTER_API_KEY`,
    streaming its replies; a send to an Ur session without the key is refused
    with an error. An Ur session parks and resumes its conversation like a
    Claude session, including a reply cut off partway."
  - New: "Ur chats through OpenRouter with the user's OpenRouter API key,
    streaming its replies; a send to an Ur session without a key is refused
    with an error that says to set one in Settings. An Ur session parks and
    resumes its conversation like a Claude session, including a reply cut off
    partway."
- **Added**, under Ur after Ur sessions: "**OpenRouter API key.** The user
  saves or removes the OpenRouter API key in Ox.app's Settings, which never
  show it again once saved. Ox keeps it in the macOS Keychain, and no agent's
  command can read it without the user's approval. A new key reaches an Ur
  session the next time it starts; one already running keeps its old key until
  it parks or stops."

## Documentation updates

- `docs/protocol.md`: an "OpenRouter methods" section after "iPhone methods"
  with `openrouter/get`, `openrouter/set`, `openrouter/clear`, their params,
  replies, and errors.
- `docs/architecture.md`: "The Ur agent" says `oxd` reads the key from its key
  source at each `ur` start and hands it over on fd 3, and that `oxd` owns the
  key in the Keychain item; the Packages table gains `openrouter`.
- `README.md`: Requirements replace the `OPENROUTER_API_KEY` line with an
  OpenRouter API key saved in Ox.app's Settings, for Ur sessions; the
  development section says `make dev` and `make live` take the key from
  `OPENROUTER_API_KEY` in the main checkout's `.env`.
- `AGENTS.md` source map: add `internal/openrouter` and its files.
