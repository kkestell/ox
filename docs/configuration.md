# Configuration

`oxd` reads `ox/config.json` beneath `$XDG_CONFIG_HOME`, or beneath `~/.config`
when that is unset; `-config /absolute/path/to/config.json` chooses a different
file. A missing file is written with the built-in catalog of Claude Code, Ur,
and Pi, creating its directory, and then read.

The user's skills live in `ox/skills` beneath `$XDG_CONFIG_HOME`, or beneath
`~/.config` when that is unset, whatever `-config` chooses: one directory per
skill holding its `SKILL.md`. Every Claude session loads them when its Claude
process starts, named `ox:<name>`, so `/ox:echo hello` runs
`ox/skills/echo/SKILL.md` with `hello` as its arguments. `oxd` gives Claude the
skills through a plugin named `ox` that it writes at each start, in the
[plugin directory](../README.md#files). The plugin links to the skills
directory, which `oxd` neither creates nor changes; without it, sessions have no
`ox:` skills.

`harnesses` holds the harnesses by name: `claude` for Claude Code, `ur` for Ur,
and `pi` for Pi. Each lists at least one model, each with the effort levels it
takes. Every choice has a nonempty `id`, unique within its list and passed to
the harness, and a nonempty `name` to show. Ur takes the effort levels `max`,
`xhigh`, `high`, `medium`, `low`, `minimal`, and `none`, which it sends to
OpenRouter as the reasoning effort. An Ur model may list `providers`, the
OpenRouter providers that serve it, in order; its requests go to those alone.
Claude's required `command` is the executable that runs Claude Code, a name
looked up on `PATH` or an absolute path; the built-in configuration sets
`claude`. Claude's optional `thinking_summaries`, `true` or `false`, sets
whether Claude streams a summary of its thinking as
[`reasoning_delta`](protocol.md#session-updates); it defaults to `false`, which
the built-in configuration sets. A model with no effort levels omits `efforts`
or lists none, and takes an empty `effort`.

Pi's required `command` is the executable that runs Pi, a name looked up on
`PATH` or an absolute path; the built-in configuration sets `pi`. A Pi model's
`id` is Pi's `provider/model`, such as `openrouter/z-ai/glm-5.3-flash`, and its
effort levels are Pi's thinking levels `off`, `minimal`, `low`, `medium`,
`high`, `xhigh`, and `max`; a Pi model with no effort levels runs at `off`. Pi
runs each model through the user's own Pi login for its provider. The built-in
configuration offers GPT-6.2 Sol through a ChatGPT login and Ur's three models
through Pi's OpenRouter login.

The required `defaults` name the harness, model, effort, and permission mode a
new session starts with: the harness, model, and effort each one of the
configured choices, and the permission mode `manual` or `auto`. The required
`titling` names the harness, model, and effort that write session titles, each a
configured choice, on a harness that can title sessions. The required
`max_child_depth`, at least 1, is how many levels of child sessions a top-level
session can have beneath it; the built-in configuration sets 2. The required
`auto_park_minutes`, 0 or more, is how many minutes a session's harness stays
unused before `oxd` [parks](protocol.md#workspaces-and-sessions) it; 0 turns
parking off, and the built-in configuration sets 5.

The optional `iphone_port` is a TCP port from 1024 through 65535 for the iPhone
connection. `oxd` listens on it at `127.0.0.1` and at each Tailscale address the
Mac has when `oxd` starts. The built-in configuration omits it. When configured,
`oxd` refuses to start if the port is already in use. Ox.app's Settings show the
Mac's Tailscale address and this port as a QR code that Ox on iPhone scans to
connect.

`oxd` refuses to start when the file has an unknown field or content after the
configuration, when `harnesses` names a harness it does not have, when a harness
lists no models, when a default or titling choice is not configured, when Claude
or Pi lacks `command`, when Ur sets `command`, when a harness other than Claude
turns `thinking_summaries` on, or when a model lists `providers` on a harness
that takes none. When the configuration offers Claude, `oxd` runs Claude at
startup to read its model list, and refuses to start when it cannot run Claude,
when a Claude model is one Claude does not list, or when an effort level is one
Claude does not list for that model; see
[Claude's model list](harnesses/claude-code.md#initialize-first).

When the configuration offers Pi, `oxd` runs Pi at startup, with the user's Pi
setup, to list the models Pi offers and the thinking levels of each configured
one; see [Pi's startup check](harnesses/pi.md#models-and-thinking-levels). It
leaves out each Pi model Pi does not list, or that lists an effort level Pi does
not offer for it, and Pi entirely when it cannot run Pi or leaves out every Pi
model, and logs each model it leaves out with the reason. It still refuses to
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
