# Park time, web address, Tailscale port, and Claude's path in config.json

## Goal

Four values Ox uses are set only by flags or constants: the idle time before a
session's harness process parks (`oxd -park-after`), the address `ox` serves the
web UI on (`ox -addr`), the port of the Tailscale listener (`tailnetPort`), and
the `claude` executable (found on `PATH`). Each becomes a setting in
`config.json`. Every setting is stated in the file: the new ones and
`thinking_summaries` are required, and Ox has no fallback values in code. Only
`tailscale_ip` and `tailscale_port` are optional, and they are set together.

## Related code

- `internal/config/config.go` — `Config`, `Load`'s checks, `ArchiveAfter()`.
  `auto_archive_minutes` is the pattern for a required minutes field. A missing
  file is still written from `default.json`.
- `internal/config/default.json` — the configuration written when none exists.
- `cmd/oxd/main.go:35,72` — `-park-after` flag, passed to `server.New`.
  `newHarnesses` builds `claude.Harness`; `checkConfig` refuses
  `thinking_summaries` on a harness without `TakesThinkingSummaries`.
- `internal/server/session.go:287` — `armPark` parks only when `parkAfter > 0`.
  Tests pass `parkAfter` to `server.New` directly and are unaffected.
- `cmd/ox/main.go:30-100` — `-addr`, `tailnetPort`, `webAddrs`, `serveHost`
  (refuses an address naming every interface), and the startup that prints only
  the tailnet URL.
- `internal/claude/claude.go:83,134`, `internal/claude/ask.go:28` — the three
  places that run `claude`; `internal/claude/prompt.go:17` `Harness`;
  `internal/claude/agent.go:109` `Start`.
- `cmd/ox/web/dev.mjs` — passes `-addr` in both checkouts and prints
  `Ox is at …` itself.
- `cmd/ox/web/e2e/services.ts` — writes each test's config and passes `-addr`;
  `fakeConfig`, `haikuConfig`, and the config in `session.spec.ts:1580`.

## Decisions

- **Names and rules.**
  - `auto_park_minutes`: top level beside `auto_archive_minutes`. Required, 0
    or more; 0 turns parking off, as `parkAfter` 0 does today. `default.json`
    sets 5. `Config.ParkAfter() time.Duration` converts it, as
    `ArchiveAfter()` does. A pointer, like `AutoArchiveMinutes`, so a missing
    field is told from 0.
  - `web_address`: top level, the `host:port` `ox` serves the web UI on.
    Required. `default.json` sets `localhost:8080`.
  - `harnesses.claude.command`: required for Claude; a name looked up on
    `PATH` or an absolute path. `default.json` sets `claude`.
  - `harnesses.claude.thinking_summaries`: now required for Claude.
    `default.json` already sets `false`.
  - `tailscale_ip` and `tailscale_port` (1–65535): optional, and each is
    refused without the other. Neither is in `default.json`.
  - A model's `efforts` and an Ur model's `providers` keep their current shape.
- **Flags.** `-park-after` is removed: nothing passes it, and tests set the
  period through `server.New`. `ox -addr` is renamed `-web-address` and kept as
  an override, because a linked worktree's `make dev` picks a free port each run
  against a config file that persists in `.state`. `make dev` in the main
  checkout passes no address, so it serves on the user's `web_address`.
- **Printing the URL.** `ox` prints `http://<address>` for every listener once
  all bind, the local one first, instead of only the tailnet one. `dev.mjs`
  drops its own `Ox is at …` line, so the printed URL and the listener read one
  value in both checkouts.
- **e2e.** `services.ts` writes `web_address: 127.0.0.1:<port>` into every
  config file it writes (`startServices` and `restartDaemon`, through one
  helper that spreads the test's config) and starts `ox` without the flag, so
  every spec exercises `ox` reading `web_address`. The three config objects add
  `auto_park_minutes: 5`; `haikuConfig`'s Claude adds `command: "claude"` and
  `thinking_summaries: false`.
- **Construction.**
  - One rule for a servable address: `serveHost` moves to `internal/config` as
    `WebHost(addr string) (string, error)`, which returns the host and refuses
    a missing or unspecified host (`web address %q must name a host, not every
    interface`). `Load` calls it on `web_address`, and `ox`'s `newRelay` calls
    it on each address it serves, which covers `-web-address`.
  - `tailscale_ip` and `tailscale_port` are valid only together. `Load` refuses
    one without the other (`tailscale_ip and tailscale_port are set together`),
    and readers take `Config.Tailnet() netip.AddrPort`, the zero value when
    Tailscale is off. `webAddrs(addr string, tailnet netip.AddrPort)` adds the
    tailnet address when it is valid. `tailnetPort` goes. The field is `uint16`
    with `omitzero`, so JSON over 65535 fails to decode and 0 reads as absent.
  - `command`'s form is checked in `Harness.check` (`command must be a name on
    PATH or an absolute path`): a relative path would resolve against the
    workspace for sessions and the temp directory for model discovery.
  - Which harness takes `command` and `thinking_summaries` is the harness's
    fact, so `oxd`'s `checkConfig` enforces both, from
    `agent.Harness.TakesThinkingSummaries` and a new `TakesCommand`, set by
    Claude only. For each offered harness: one that takes the setting and lacks
    it is refused (`harness %q needs command`, `harness %q needs
    thinking_summaries`); one that does not take it and has it is refused
    (`harness %q takes no command`, and the existing `takes no
    thinking_summaries`). These run before `CheckEfforts`, so model discovery
    never runs an empty command.
  - `Harness.ThinkingSummaries` becomes `*bool` (`thinking_summaries,omitempty`),
    so a missing field is told from `false`. `newHarnesses` passes Claude's
    `Command` and `ThinkingSummaries != nil && *ThinkingSummaries`: an offered
    Claude has both, by `checkConfig`, and a Claude the configuration does not
    offer is never started.
  - `claude.Harness(command string, thinkingSummaries bool)` passes the command
    to `Start`, `startProcess`, `discoverModels`, and `ask`. The Claude package
    has no default command. The exported `Ask` becomes an unexported
    `ask(ctx, command, …)` reached through the harness's `Ask`, as Ur's is.
- **Existing configuration files.** A file written before this change lacks
  `auto_park_minutes`, `web_address`, and Claude's `command`, and may lack
  `thinking_summaries`; `oxd` and `ox` refuse to start and name the missing
  setting. A file with `tailscale_ip` needs `"tailscale_port": 17840` to keep
  the tailnet URL, and the Home Screen app, at the same address. This is the
  user's rule, settled.
- **Requirements.** **Parking** ("the period is configurable, and parking can
  be turned off") now holds through the configuration. **Web access** holds:
  the tailnet port stays the same across restarts and local port changes, at
  the configured value. **Configuration checks** covers each new refusal.
  **Built-in catalog** holds: the written file includes the new settings.
- **Claude Code.** No new assumption. A `command` that cannot run fails model
  discovery at startup, which already refuses to start with the reason
  ([Claude's model list](../../docs/harnesses/claude-code.md#initialize-first)).
- **Trust boundaries.** `web_address` keeps today's rule that `ox` never binds
  every interface; `checkHost` accepts the same hosts as before, since it
  compares hosts and not ports. `command` is run as the user from the user's own
  configuration, with `launchEnv` as now. `harness/list` serves the configured
  harnesses as the file lists them, so it now includes Claude's `command`, to
  the user's own pages.

## Check your assumptions

None.

## Test plan

- `internal/config/config_test.go`:
  - `TestDefaultsMustBeConfiguredChoices`: the built-in configuration's
    `ParkAfter()` is 5 minutes; an `auto_park_minutes` table like
    `auto_archive_minutes`'s (missing refused with `auto_park_minutes is
    required`, -1 refused with `auto_park_minutes must be 0 or more`, 0 loads
    with `ParkAfter()` 0); `web_address` missing refused with `web_address is
    required`.
  - `TestTailscaleIP` becomes `TestTailnet`: with both fields, `Tailnet()` is
    the address and port; with neither, the zero value; a port without an IP
    and an IP without a port are refused; the existing bad IPs are refused.
  - New `TestWebAddress`, taking the cases of `cmd/ox`'s
    `TestRelayRefusesEveryInterface`: `:8080`, `0.0.0.0:8080`, `[::]:8080` are
    refused through `Load`; `localhost:8080`, `127.0.0.1:8080`,
    `100.64.1.2:8080` load.
  - New `TestHarnessCommand`, a small table: `claude` and `/opt/claude` load;
    `bin/claude` is refused.
  - Every hand-written config string in the file gains `auto_park_minutes`
    and `web_address`.
- `cmd/ox/main_test.go`: `TestWebAddrs` takes a `netip.AddrPort` and checks
  the configured port is used whatever the local port;
  `TestRelayRefusesEveryInterface` keeps one case showing `newRelay` refuses
  `:8080` (the flag path).
- `cmd/oxd/main_test.go` `TestConfigOffersOnlyWhatHarnessesTake`: the built-in
  configuration is accepted; Claude without `command`, and without
  `thinking_summaries`, is refused with its message; `command` and
  `thinking_summaries: false` on `ur` are each refused. The configurations it
  builds that offer Claude gain both fields.
- `internal/claude/claude_test.go`, new `TestHarnessRunsCommand`: a stand-in
  at an absolute path in a directory not on `PATH`, with `PATH` set to an empty
  directory. `Harness(path, false).CheckEfforts` succeeds through model
  discovery, its `Ask` returns the stand-in's result, and `startProcess(path,
  …)` runs it (the stand-in writes a marker file). No existing test passes a
  command.
- e2e: no new spec. Every spec starts `ox` from `web_address` alone, so broken
  wiring fails `waitFor(url)` in `startServices`.
- `make dev` in this worktree, in headless Chrome: `ox` prints the free-port
  URL and the page loads there.

## Implementation plan

1. `internal/config/config.go`: add `AutoParkMinutes *int`
   (`auto_park_minutes`), `WebAddress string` (`web_address`), `TailscalePort
   uint16` (`tailscale_port,omitzero`), and `Harness.Command string`
   (`command,omitempty`); make `Harness.ThinkingSummaries` a `*bool`; update
   comments. Add the checks above to `Load` after `auto_archive_minutes`'s and
   to `Harness.check`. Add `ParkAfter()`, `Tailnet()`, and `WebHost` (moved
   from `cmd/ox`'s `serveHost`, with its comment).
2. `internal/config/default.json`: add `"command": "claude"` to `claude`, and
   `"auto_park_minutes": 5` and `"web_address": "localhost:8080"` after
   `auto_archive_minutes`.
3. `internal/agent/agent.go`: add `TakesCommand bool` beside
   `TakesThinkingSummaries`, with a comment.
4. `internal/claude`: `Harness(command string, thinkingSummaries bool)` sets
   `TakesCommand: true` and threads the command into `Start(options, command,
   thinkingSummaries)`, `startProcess(command, …)`, `discoverModels(command)`,
   and `ask(ctx, command, …)` (rename `Ask`). `process.Start`'s `"claude"`
   label stays. Update callers in `claude_test.go`, `ask_test.go`,
   `internal/server/methods_test.go`, `internal/server/live_test.go`, and
   `cmd/oxd/main_test.go` to pass `"claude"`.
5. `cmd/oxd/main.go`: remove `-park-after`; pass `cfg.ParkAfter()` to `run`.
   `newHarnesses` passes Claude's `Command` and `ThinkingSummaries`.
   `checkConfig` checks `command` and `thinking_summaries` both ways, before
   `CheckEfforts`.
6. `cmd/ox/main.go`: rename the flag to `-web-address`, default empty, and use
   `cfg.WebAddress` when it is empty. Remove `tailnetPort`; `webAddrs` takes
   `cfg.Tailnet()`. `newRelay` calls `config.WebHost`; delete `serveHost`.
   Print every listener's URL.
7. `cmd/ox/web/dev.mjs`: pass `-web-address localhost:<free port>` only in a
   linked worktree; drop `port`'s default and the `Ox is at …` line, and update
   the comment.
8. `cmd/ox/web/e2e/services.ts` and `session.spec.ts`: the config additions
   above; write `web_address` into each config file through one helper; start
   `ox` without the flag.
9. Tests as in the test plan.
10. Docs as below; `make docs`.

## Requirement changes

None.

## Documentation updates

- `docs/configuration.md`: `ox` reads `web_address`, `tailscale_ip`, and
  `tailscale_port`. The required `auto_park_minutes` (0 or more, 0 turns
  parking off, built-in 5) and `web_address` (a `host:port` naming a host, not
  every interface; built-in `localhost:8080`; `ox -web-address` overrides it).
  Claude's required `command` (a name on `PATH` or an absolute path, built-in
  `claude`) and `thinking_summaries`, which is no longer optional, and refused
  on a harness that does not take it, as `command` is. `tailscale_ip` and
  `tailscale_port` are optional and set together. Add the new fields to the
  example.
- `docs/protocol.md:76`: the period is the configuration's
  [`auto_park_minutes`](configuration.md), not `-park-after`.
- `docs/architecture.md:509-529`: `make dev` serves at the configured
  `web_address` in the main checkout; the host check names `web_address` (or
  `-web-address`); the Tailscale listener binds `tailscale_port`.
- `README.md:70-85`: `make dev` serves at the configured `web_address`,
  `http://localhost:8080` in the built-in configuration; drop "parking-timeout"
  from the flags sentence.
