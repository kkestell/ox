---
covers: >-
  What Claude Code, Pi, and the Antigravity CLI need before Ox can run them, how
  `oxd` checks it at startup, and how the harnesses differ in a session.
does_not_belong:
  - >-
    The fields that configure harnesses and models, which
    docs/configuration.md covers.
  - >-
    What each permission mode does, which docs/permissions.md covers.
  - >-
    Fixing a harness that fails, which docs/troubleshooting.md covers.
  - >-
    Observed harness protocol behavior, which docs/dev/harnesses/ covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Harness differences

A harness is the coding agent that runs a session's turns. Ox runs Claude Code,
Pi, and the Antigravity CLI side by side, with the same transcript, model
picker, and permission modes.

## Requirements

| Harness         | Executable                             | Account                                       | Startup check                                                                                                        |
| --------------- | -------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Claude Code     | `claude`, on your login shell's `PATH` | Your Claude subscription login                | When configured, Claude must run and offer the configured models and efforts                                         |
| Pi              | `pi`, on your login shell's `PATH`     | Your providers' logins and keys, set up in Pi | Unavailable models and unsupported effort choices exclude the model; startup fails if defaults or titling require it |
| Antigravity CLI | `agy`, on your login shell's `PATH`    | Your Google account, signed in to `agy`       | Unlisted models or efforts exclude the model; startup fails if defaults require it                                   |

`oxd` runs through your login shell, so it finds `claude`, `pi`, and `agy` where
your terminal does. `command` in the [configuration](configuration.md#harnesses)
can name another executable or an absolute path.

Ox runs Claude with your subscription login. It removes every `ANTHROPIC_`
variable from Claude's environment and overrides any settings that would choose
another model, provider, or API key.

[Startup checks](configuration.md#startup-checks) lists every check `oxd` runs
on the harnesses at startup.

## Models and effort

Each harness interprets the selected model and effort differently:

| Harness         | Model ID                                         | Effort                                                                                              |
| --------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Claude Code     | A model Claude lists, such as `claude-haiku-5-5` | The effort levels Claude lists for that model                                                       |
| Pi              | Pi's `provider/model`                            | Pi's thinking level: `off` through `max`; a model with none runs at `off`                           |
| Antigravity CLI | `agy`'s model without the thinking level         | A thinking level `agy models` lists for that model; none for a model `agy models` lists without one |

## In a session

Every harness supports `/clear`, questions, image attachments, Ox skills, and
the context-window meter. Claude Code and Pi also support `/compact`. Every
harness uses [Ox tools](tools.md) to run commands and work with other sessions.

| Capability                                      | Claude Code                                                                                   | Pi                                                     | Antigravity CLI                                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Other tools                                     | Claude Code's tools                                                                           | Pi's tools and your Pi extensions                      | `read_file`, `write_file`, `edit_file`, `search_web`                                                         |
| Native tools that run without asking in Manual  | Claude's read-only tools                                                                      | `read`, `grep`, `find`, and `ls`                       | Reading files in the workspace and Ox's skills folder, `search_web`, and writing in its own temporary folder |
| Native file calls Auto checks                   | `Write`, `Edit`, and `NotebookEdit`; `Read`, `Glob`, and `Grep` outside the working directory | `read`, `grep`, `find`, `ls`, `write`, and `edit`      | `write_file` and `edit_file` outside its temporary folder; `read_file` outside its workspace roots           |
| Reasoning in the transcript                     | When `thinking_summaries` is on                                                               | When the thinking level is not `off`                   | When `agy` sends it, which is rare                                                                           |
| Subscription usage                              | Five-hour and seven-day windows                                                               | With [`pi-subscription-usage`](#pi-subscription-usage) | Five-hour and weekly windows of the model's quota group                                                      |
| Harness-native background tasks keep it working | Yes                                                                                           | No                                                     | No                                                                                                           |

Claude Code's and the Antigravity CLI's own permission rules can allow or deny
calls before they reach Ox.

Ox turns off Claude Code's own subagent, worktree, and plan-mode tools and the
Antigravity CLI's subagent, workflow, schedule, browser, and command tools.
Delegation goes through [Ox's child sessions](teamwork.md).

### Pi subscription usage

A Pi session shows its provider's subscription usage in the
[meter](interface.md#context-and-usage-meter) when Pi has the
[`pi-subscription-usage`](https://www.npmjs.com/package/@specode/pi-subscription-usage)
package:

```sh
pi install npm:@specode/pi-subscription-usage
```

The package reads usage for the providers its README lists, such as OpenAI Codex
and OpenCode Go, at the session's start, after each turn, and every five
minutes. The meter keeps the last reading when you switch to a model whose
provider reports none.

## Instructions

Each harness reads its own instruction files.

- **Claude Code** reads `CLAUDE.md`, `.claude/CLAUDE.md`, and `CLAUDE.local.md`.
  Without project instructions it reads `AGENTS.md` instead.
- **Pi** reads the first of `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md`
  in each directory.
- **Antigravity CLI** reads `AGENTS.md`, `GEMINI.md`, and always-on rules from
  the repository root down to the workspace and in `~/.gemini`.

## Parking and resuming

[Parking](lifecycle.md#parking) stops an unused session's harness; the next
prompt resumes the harness's own conversation:

- **Claude Code** parks only with no approval waiting, no background task
  running, and no scheduled task pending, and resumes from Claude's stored
  transcript.
- **Pi** resumes from its session file.
- **Antigravity CLI** resumes its conversation by ID.

[Files and storage](storage.md#native-conversations) lists where each harness
keeps its conversation.
