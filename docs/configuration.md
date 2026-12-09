---
owns: >-
  `config.json`: each field, its default, and the checks `oxd` and `ox` run on
  it at startup.
leaves:
  storage.md: Where the configuration file, the skills directory, and Ox's
    other files live.
  dev/protocol.md: How sessions use the configured choices and run skills.
  ../README.md: Installing the checkout's skills, and the other development
    commands.
---

# Configuration

`oxd` reads the [configuration file](storage.md#ox-files), or the file `-config
PATH` names. A missing file is written with the built-in catalog of Claude Code,
Ur, and Pi, creating its directory, and then read.

The user's skills live in the [skills directory](storage.md#ox-files), whatever
`-config` chooses: one directory per skill holding its `SKILL.md`. `oxd` leaves
the skills directory to the user. Claude and Pi sessions run installed skills as
`/name [arguments]`, using the skill's actual name and the installed copy.
[`skill/list`](dev/protocol.md#skilllist) lists the user-invocable skills. Ur
does not run installed skills.

The checkout's `skills/` holds Ox's orchestration skills, `/ox-task`,
`/ox-plan`, `/ox-work`, and `/ox-review`, and its audits, `/ox-audit-defects`
and `/ox-audit-docs`. `make install-skills` copies each into the skills
directory, replacing the installed copy of that skill.

`harnesses` holds the harnesses by name: `claude` for Claude Code, `ur` for Ur,
and `pi` for Pi, and, when `oxd` starts with `-fake`, `fake` for the in-process
[fake harness](dev/architecture.md#the-fake-agent). Each lists at least one
model, each with the effort levels it takes. Every choice has a nonempty `id`,
unique within its list and passed to the harness, and a nonempty `name` to show.
Ur takes the effort levels `max`, `xhigh`, `high`, `medium`, `low`, `minimal`,
and `none`, which it sends to OpenRouter as the reasoning effort. An Ur model
may list `providers`, the OpenRouter providers that serve it, in order; its
requests go to those alone. Claude's required `command` is the executable that
runs Claude Code, a name looked up on `PATH` or an absolute path; the built-in
configuration sets `claude`. Claude's optional `thinking_summaries`, `true` or
`false`, sets whether Claude streams a summary of its thinking as
[`reasoning_delta`](dev/protocol.md#session-updates); it defaults to `false`,
which the built-in configuration sets. A model with no effort levels omits
`efforts` or lists none, and takes an empty `effort`.

Pi's required `command` is the executable that runs Pi, a name looked up on
`PATH` or an absolute path; the built-in configuration sets `pi`. A Pi model's
`id` is Pi's `provider/model`, such as `openrouter/z-ai/glm-5.3-flash`, and its
effort levels are Pi's thinking levels `off`, `minimal`, `low`, `medium`,
`high`, `xhigh`, and `max`; a Pi model with no effort levels runs at `off`. Pi
runs each model through the user's Pi login for its provider. The built-in
catalog lives in
[`internal/config/default.json`](../internal/config/default.json).

The required `defaults` name the harness, model, effort, and permission mode a
new session starts with: the harness, model, and effort each one of the
configured choices, and the permission mode `manual`, `auto`, or `yolo`. The
required `titling` names the harness, model, and effort that write session
titles, each a configured choice, on a harness that can title sessions. The
required `max_child_depth`, at least 1, is how many levels of child sessions a
top-level session can have beneath it; the built-in configuration sets 2. The
required `auto_park_minutes`, 0 or more, is how many minutes a session's harness
stays unused before `oxd` [parks](dev/protocol.md#workspaces-and-sessions) it; 0
turns parking off, and the built-in configuration sets 5.

The optional `remote_port` is the remote port, a TCP port from 1024 through
65535 for clients on other devices. `oxd` listens on it on every network
interface, so a client reaches it over the local network or a VPN such as
Tailscale, and serves it only to [paired](dev/protocol.md#pairing) clients. The
built-in configuration omits it. When configured, `oxd` refuses to start if the
port is already in use, or if it cannot read the
[pairing file](storage.md#ox-files) or make one where none exists. The macOS
firewall, when on, asks whether `oxd` may accept incoming connections.

`ox`, the [relay](dev/architecture.md#web-relay) that serves the web client,
reads the same file. `ox` has no sign-in, so it serves only this Mac and your
tailnet. The optional `web_address` is the `host:port` it serves on this Mac:
`localhost` or a loopback address such as `127.0.0.1` or `[::1]`, and a port. It
defaults to `localhost:7988`; `ox -web-address` overrides it, under the same
rule. The optional `tailscale_ip`, an address in Tailscale's ranges
`100.64.0.0/10` and `fd7a:115c:a1e0::/48`, and `tailscale_port` add a listener
on that address and port; they are set together or not at all. `oxd` and `ox`
refuse to start when `web_address` is not a loopback `host:port`, when only one
of `tailscale_ip` and `tailscale_port` is set, or when `tailscale_ip` is outside
Tailscale's ranges.

`oxd` refuses to start when the file has an unknown field or content after the
configuration, when `harnesses` names a harness it does not have, when a harness
lists no models, when a default or titling choice is not configured, when Claude
or Pi lacks `command`, when Ur sets `command`, when a `command` is a relative
path, when a harness other than Claude turns `thinking_summaries` on, when an Ur
model lists an effort level Ur does not take, or when a model lists `providers`
on a harness that takes none. When the configuration offers Claude, `oxd` runs
Claude at startup to read its model list, and refuses to start when it cannot
run Claude, when a Claude model is one Claude does not list, or when an effort
level is one Claude does not list for that model; see
[Claude's model list](dev/harnesses/claude-code.md#initialize-first).

When the configuration offers Pi, `oxd` runs Pi at startup, with the user's Pi
setup, to list the models Pi offers and the thinking levels of each configured
one; see [Pi's startup check](dev/harnesses/pi.md#models-and-thinking-levels).
It leaves out each Pi model Pi does not list, or that lists an effort level Pi
does not offer for it, and Pi entirely when it cannot run Pi or leaves out every
Pi model, and logs each model it leaves out with the reason. It still refuses to
start when a default or titling choice names a model it left out.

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
  "auto_park_minutes": 5
}
```
