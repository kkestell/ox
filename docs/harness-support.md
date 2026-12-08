# Harness differences

A harness is the coding engine that runs a session's turns. Ox supports **Claude
Code**, **Ur**, and **Pi** side by side with one interface, one permission
system, and shared inter-session MCP tools.

## Requirements

| Harness                    | Executable                                             | Authentication                                                                                     | Startup check                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Claude Code** (`claude`) | `claude` on `PATH` (or absolute path in `config.json`) | Claude subscription login (`ANTHROPIC_*` env vars are stripped so Claude does not bill an API key) | Strict: `oxd` queries Claude's model list at startup and refuses to start if `claude` or any configured model/effort is unavailable.                                     |
| **Ur** (`ur`)              | Bundled beside `oxd` inside `Ox.app`                   | OpenRouter API key saved in **Ox → Settings → OpenRouter**                                         | Validates configured OpenRouter effort levels.                                                                                                                           |
| **Pi** (`pi`)              | `pi` on `PATH` (or absolute path in `config.json`)     | Your provider logins/keys configured in Pi                                                         | Optional: `oxd` queries Pi's available models and thinking levels, logging and omitting unavailable models (or Pi entirely) unless `defaults` or `titling` requires one. |

See [Configuration](configuration.md) for the built-in catalog
(`internal/config/default.json`) and how to customize models, effort levels, and
OpenRouter `providers`.

## Capabilities by harness

| Capability                                      | Claude Code (`claude`)                                                                                                                                   | Ur (`ur`)                                                                                 | Pi (`pi`)                                                                                                        |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Built-in tools**                              | Claude Code's tools (with native `Agent`, `SendMessage`, `ListAgents`, worktree, and plan-mode tools disabled so delegation and worktrees go through Ox) | `shell` (bash) and `view_image`                                                           | Pi's tools (`read`, `grep`, `find`, `ls`, `edit`, `write`, `bash`, etc.) plus your Pi extensions and MCP servers |
| **Ox MCP teamwork tools**                       | Yes (all 8 tools)                                                                                                                                        | Yes (all 8 tools)                                                                         | Yes (all 8 tools via Ox's Pi extension)                                                                          |
| **Ox skills (`~/.config/ox/skills/`)**          | Yes (`/ox:<name>` with composer slash-menu completion)                                                                                                   | No                                                                                        | No (Pi still loads its own Pi skills and extensions)                                                             |
| **Thinking / reasoning summaries**              | Off by default (`thinking_summaries: false` in `config.json`); set `true` to stream summaries                                                            | Always streams when the OpenRouter model emits reasoning                                  | Always streams when thinking level is not `off`                                                                  |
| **Effort levels**                               | Discovered from Claude (`low`, `medium`, `high`, `xhigh`, `max`)                                                                                         | OpenRouter reasoning efforts (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) | Pi thinking levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; omitted = `off`)                  |
| **Permission modes (`manual`, `auto`, `yolo`)** | Yes (`Bash` and `Monitor` checked as shell; Claude's own pre-approved read-only calls run automatically)                                                 | Yes (`view_image` runs automatically; `shell` and Ox tools routed by Ox)                  | Yes (`read`, `grep`, `find`, `ls` run automatically; `bash`, edits, and Ox tools routed by Ox)                   |
| **`AskUserQuestion` forms**                     | Yes                                                                                                                                                      | No                                                                                        | Yes (provided by Ox's Pi extension)                                                                              |
| **Image inputs**                                | Yes (PNG, JPEG, GIF, WebP up to 10 MiB)                                                                                                                  | Yes (including `view_image` tool results)                                                 | Yes (prompts and tool results)                                                                                   |
| **Git worktrees**                               | Yes                                                                                                                                                      | Yes                                                                                       | Yes                                                                                                              |
| **Session titling (`titling`)**                 | Yes                                                                                                                                                      | Yes (built-in default)                                                                    | Yes                                                                                                              |
| **Context window ring**                         | Yes                                                                                                                                                      | No                                                                                        | Yes                                                                                                              |
| **Subscription usage line**                     | Yes (5-hour and 7-day windows)                                                                                                                           | No                                                                                        | No                                                                                                               |
| **Background work indicator**                   | Yes (tracks Claude background tasks and schedules)                                                                                                       | No                                                                                        | No                                                                                                               |

## Instruction files

Each harness reads its own project instruction files (which Ox also passes to
Auto mode's shell decision model):

- **Claude Code:** `~/.claude/CLAUDE.md` plus `CLAUDE.md`, `.claude/CLAUDE.md`,
  and `CLAUDE.local.md` along the path to the workspace (falling back to
  `AGENTS.md` when none exist).
- **Ur:** `AGENTS.md` in the session's workspace, read on each request.
- **Pi:** `$PI_CODING_AGENT_DIR` (`~/.pi/agent`) plus each directory from `/` to
  the workspace (`AGENTS.override.md`, else `AGENTS.md`, else `CLAUDE.md`).

## Parking and resuming

All three harnesses park automatically after `auto_park_minutes` idle (default
`5`) and resume their native conversation on the next prompt or child message:

- **Claude Code** parks only when idle with no approvals, no background tasks,
  and no pending schedules, resuming from Claude's stored transcript.
- **Ur** stores its conversation as JSONL under `~/.local/state/ox/ur/` and
  resumes from that file.
- **Pi** stores its session file and resumes via `--session` (or forks if its
  directory moved).

If a harness's underlying conversation file is deleted externally, the next
prompt is dropped with a notice explaining the conversation was lost, and the
following prompt starts a fresh native conversation while keeping earlier
history visible in Ox.

## Blocked prompt commands

In Claude Code sessions, Ox rejects prompts starting with `/model` or `/effort`
(`change the model and effort in the session's settings`). Change model and
effort through the composer's settings menu or the Mac **Session** menu instead.
