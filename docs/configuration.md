# Configuration

`oxd` reads `ox/config.json` beneath `$XDG_CONFIG_HOME`, or beneath `~/.config`
when that is unset; `-config /absolute/path/to/config.json` chooses a different
file. A missing file is written with the built-in catalog of Claude Code and Ur,
creating its directory, and then read. `ox` reads the same file, for
`web_address`, `tailscale_ip`, and `tailscale_port`.

`harnesses` holds the harnesses by name: `claude` for Claude Code and `ur` for
Ur. Each lists at least one model, each with the effort levels it takes. Every
choice has a nonempty `id`, unique within its list and passed to the harness,
and a nonempty `name` to show. Ur takes the effort levels `max`, `xhigh`,
`high`, `medium`, `low`, `minimal`, and `none`, which it sends to OpenRouter as
the reasoning effort. An Ur model may list `providers`, the OpenRouter providers
that serve it, in order; its requests go to those alone. Claude's required
`command` is the executable that runs Claude Code, a name looked up on `PATH` or
an absolute path; the built-in configuration sets `claude`. Claude's required
`thinking_summaries`, `true` or `false`, sets whether Claude streams a summary
of its thinking as [`reasoning_delta`](protocol.md#session-updates); the
built-in configuration sets `false`. A model with no effort levels omits
`efforts` or lists none, and takes an empty `effort`.

The required `defaults` name the harness, model, effort, and permission mode a
new session starts with: the harness, model, and effort each one of the
configured choices, and the permission mode `manual` or `auto`. The required
`titling` names the harness, model, and effort that write session titles, each a
configured choice, on a harness that can title sessions. The required
`max_child_depth`, at least 1, is how many levels of child sessions a top-level
session can have beneath it; the built-in configuration sets 2. The required
`auto_archive_minutes`, 0 or more, is how many minutes a session family stays
parked and unused before `oxd` archives it, for every workspace; 0 turns
auto-archive off, and the built-in configuration sets 60. The required
`auto_park_minutes`, 0 or more, is how many minutes a session's harness stays
unused before `oxd` [parks](protocol.md#workspaces-and-sessions) it; 0 turns
parking off, and the built-in configuration sets 5. The required `web_address`
is the `host:port` `ox` serves the web UI on, naming a host rather than every
interface; the built-in configuration sets `localhost:8080`, and `ox
-web-address` overrides it. The optional `tailscale_ip`, this machine's
Tailscale IPv4 address within `100.64.0.0/10`, and `tailscale_port`, from 1 to
65535, are set together; see [Web UI](architecture.md#web-ui) for what setting
them does.

`oxd` refuses to start when `harnesses` names a harness it does not have, when a
default or titling choice is not configured, when Claude lacks `command` or
`thinking_summaries`, or when Ur sets either. When the configuration offers
Claude, `oxd` runs Claude at startup to read its model list, and refuses to
start when it cannot run Claude, when a Claude model is one Claude does not
list, or when an effort level is one Claude does not list for that model; see
[Claude's model list](harnesses/claude-code.md#initialize-first).

```json
{
  "harnesses": {
    "claude": {
      "models": [
        {
          "id": "claude-haiku-5-5",
          "name": "Haiku 5.5",
          "efforts": [
            { "id": "low", "name": "Low" },
            { "id": "high", "name": "High" }
          ]
        }
      ],
      "command": "claude",
      "thinking_summaries": false
    }
  },
  "defaults": {
    "harness": "claude",
    "model": "claude-haiku-5-5",
    "effort": "low",
    "permission_mode": "manual"
  },
  "titling": {
    "harness": "claude",
    "model": "claude-haiku-5-5",
    "effort": "low"
  },
  "max_child_depth": 2,
  "auto_archive_minutes": 60,
  "auto_park_minutes": 5,
  "web_address": "localhost:8080",
  "tailscale_ip": "100.101.102.103",
  "tailscale_port": 17840
}
```
