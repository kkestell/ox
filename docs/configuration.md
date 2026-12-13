---
covers: >-
  `config.json`: each field, its default, and the checks `oxd` and `ox` run on
  it at startup.
does_not_belong:
  - >-
    What sessions do with a setting beyond the field's meaning, which
    docs/dev/protocol.md covers.
  - >-
    Where files live, which docs/storage.md covers.
  - >-
    Installing Ox, which docs/installation.md covers, installing skills,
    which docs/teamwork.md covers, and development commands, which
    CONTRIBUTING.md covers.
  - >-
    How oxd implements a check: the functions, files, and order it runs them
    in.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Configuration

`oxd` and `ox` read the [configuration file](storage.md#ox-files), or the file
`-config PATH` names. If the file is missing, the first service to start writes
the [built-in configuration](../internal/config/default.json). An existing file
is not merged with the built-in one, so an update does not add new harnesses or
models to your choices.

After editing the file, [stop and start Ox](installation.md#stop-and-start-ox)
so both services read the changes. Check the models in a
[new session draft](usage.md#choose-a-model-and-effort). If a model is missing
or Ox fails to start, [read the logs](troubleshooting.md#read-the-logs).

## Fields

| Field               | Required | Built-in value                           | Meaning                                                                                                                                                             |
| ------------------- | -------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harnesses`         | Yes      | Claude Code, Pi, and the Antigravity CLI | The harnesses sessions can run, by name, each with its models; see [Harnesses](#harnesses).                                                                         |
| `defaults`          | Yes      | Claude Haiku 5.5, low, Manual            | The `harness`, `model`, `effort`, and `permission_mode` a new session starts with: configured choices, and `manual`, `auto`, or `yolo`.                             |
| `titling`           | Yes      | Claude Haiku 5.5, low                    | The `harness`, `model`, and `effort` that write session titles, each a configured choice.                                                                           |
| `max_child_depth`   | Yes      | 2                                        | How many levels of child sessions a top-level session can have beneath it, at least 1.                                                                              |
| `auto_park_minutes` | Yes      | 5                                        | How many minutes a session's harness stays unused before `oxd` [parks](lifecycle.md#parking) it, 0 or more; 0 turns parking off.                                    |
| `remote_port`       | No       | Unset                                    | The TCP port, 1024 through 65535, on which `oxd` serves [paired native clients](installation.md#pair-a-native-client) on other devices, on every network interface. |
| `web_address`       | No       | `localhost:7988`                         | The `host:port` on which `ox` serves the web client on this Mac: `localhost` or a loopback address, such as `127.0.0.1` or `[::1]`. `ox -web-address` overrides it. |
| `tailscale_ip`      | No       | Unset                                    | An address in Tailscale's ranges, `100.64.0.0/10` or `fd7a:115c:a1e0::/48`, on which `ox` also serves the web client. Set with `tailscale_port`.                    |
| `tailscale_port`    | No       | Unset                                    | The port for `tailscale_ip`, 1 through 65535. Set with `tailscale_ip`.                                                                                              |

In `defaults` and `titling`, set `effort` to one of the model's effort IDs. If
the model has no effort levels, omit `effort` or set it to `""`.

With `remote_port` set, the macOS firewall, when on, asks whether `oxd` may
accept incoming connections.

## Harnesses

Include only the harnesses you want under `harnesses`: `claude` for Claude Code,
`pi` for Pi, and `agy` for the Antigravity CLI. Include Claude Code or Pi for
`titling`, even if you use `agy` for sessions. Each harness lists at least one
model under `models`. A model has an `id`, passed to the harness, a `name` to
show, and `efforts`, the effort levels it takes, each with its own `id` and
`name`. Every `id` is nonempty and unique within its list, and every `name` is
nonempty. A model with no effort levels omits `efforts` or lists none.

| Harness  | Field                | Meaning                                                                                                                            |
| -------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `claude` | `command`            | Required. The executable that runs Claude Code: a name on `PATH` or an absolute path, `claude` in the built-in configuration.      |
| `claude` | `thinking_summaries` | Optional, `false` by default. Whether Claude shows a summary of its thinking in the [transcript](interface.md#transcript).         |
| `pi`     | `command`            | Required. The executable that runs Pi: a name on `PATH` or an absolute path, `pi` in the built-in configuration.                   |
| `agy`    | `command`            | Required. The executable that runs the Antigravity CLI: a name on `PATH` or an absolute path, `agy` in the built-in configuration. |

A Pi model's `id` is Pi's `provider/model`, such as
`openrouter/z-ai/glm-5.3-flash`, and its effort levels are Pi's thinking levels,
among `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`; a Pi model
with no effort levels runs at `off`. For provider logins, see
[Harness requirements](harness-support.md#requirements).

An `agy` model's `id` is the model as `agy models` lists it without the thinking
level, such as `gemini-4-hydrogen`. Its effort levels are the thinking levels
`agy models` lists for it. Ox runs `<id>-<effort>`. A model that `agy models`
lists on its own, such as `gemini-pro-orchestrator-argon`, takes no effort
levels, and Ox runs `<id>`.

## Startup checks

If `harnesses` includes `ur`, Ox ignores that entry. For any `defaults` or
`titling` selection that names `ur`, Ox uses the built-in harness, model, and
effort, keeping your permission mode. It checks those choices against your
configured models without changing the file. If you run only Pi, set both
selections to Pi models.

`oxd` refuses to start when the file:

- has an unknown field or content after the configuration;
- names a harness `oxd` does not have, or one with no models;
- names a default or titling choice that is not configured, or a permission mode
  other than `manual`, `auto`, or `yolo`;
- sets the `titling` harness to `agy`, which does not write titles;
- leaves out a required field, or sets one outside its range;
- lacks `command` for a harness or sets a relative path;
- turns `thinking_summaries` on for a harness other than Claude;
- sets `web_address` to something other than a loopback `host:port`, only one of
  `tailscale_ip` and `tailscale_port`, or a `tailscale_ip` outside Tailscale's
  ranges.

With `remote_port` set, it also refuses when the port is in use, or when it
cannot read the [pairing file](storage.md#ox-files) or make one where none
exists. `ox` also rejects invalid JSON, unknown fields, invalid model lists or
selections, and out-of-range settings. Only `oxd` checks which harnesses and
models can run.

When the configuration offers Claude, `oxd` runs Claude to read its model list,
and refuses to start when it cannot run Claude, or when a Claude model or effort
level is one Claude does not list. See
[Claude Code stops Ox from starting](troubleshooting.md#claude-code-stops-ox-from-starting).

When the configuration offers Pi, `oxd` runs Pi with the user's Pi setup to list
its models and their thinking levels. It leaves out, and logs, each Pi model Pi
does not list or that lists a thinking level Pi does not offer for it, and
leaves out Pi entirely when it cannot run Pi or no Pi model remains. It still
refuses to start when a default or titling choice names a model it left out.

When the configuration offers `agy`, `oxd` runs `agy models`. It leaves out and
logs each model the list does not show at every configured effort, or on its own
when the model has no effort levels. It leaves out `agy` entirely if it cannot
run `agy` or no model remains. It still refuses to start when a default names a
model it left out.

## Run without Claude Code

To use only Pi, save a complete file like this at the
[configuration path](storage.md#ox-files), creating the parent folder if needed.
This example assumes your Pi login offers GPT-6.2 Sol at Low and High. For a
different model, change the model ID in all three places, the display name, and
the efforts to match your account.

```json
{
  "harnesses": {
    "pi": {
      "models": [
        {
          "id": "openai/gpt-6.2-sol",
          "name": "GPT-6.2 Sol",
          "efforts": [
            { "id": "low", "name": "Low" },
            { "id": "high", "name": "High" }
          ]
        }
      ],
      "command": "pi"
    }
  },
  "defaults": {
    "harness": "pi",
    "model": "openai/gpt-6.2-sol",
    "effort": "low",
    "permission_mode": "manual"
  },
  "titling": {
    "harness": "pi",
    "model": "openai/gpt-6.2-sol",
    "effort": "low"
  },
  "max_child_depth": 2,
  "auto_park_minutes": 5
}
```
