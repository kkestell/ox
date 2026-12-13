---
covers: >-
  What Claude Code and Pi need before Ox can run them, how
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

A harness is the coding agent that runs a session's turns. Ox runs Claude Code
and Pi side by side, with the same transcript, model picker, and permission
modes for both.

## Requirements

| Harness     | Executable                             | Account                                       | Startup check                                                                                                        |
| ----------- | -------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `claude`, on your login shell's `PATH` | Your Claude subscription login                | When configured, Claude must run and offer the configured models and efforts                                         |
| Pi          | `pi`, on your login shell's `PATH`     | Your providers' logins and keys, set up in Pi | Unavailable models and unsupported effort choices exclude the model; startup fails if defaults or titling require it |

`oxd` runs through your login shell, so it finds `claude` and `pi` where your
terminal does. `command` in the [configuration](configuration.md#harnesses) can
name another executable or an absolute path.

Ox runs Claude with your subscription login. It removes every `ANTHROPIC_`
variable from Claude's environment and overrides any settings that would choose
another model, provider, or API key.

[Startup checks](configuration.md#startup-checks) lists every check `oxd` runs
on the harnesses at startup.

## Models and effort

Each harness interprets the selected model and effort differently:

| Harness     | Model ID                                         | Effort                                                                    |
| ----------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| Claude Code | A model Claude lists, such as `claude-haiku-5-5` | The effort levels Claude lists for that model                             |
| Pi          | Pi's `provider/model`                            | Pi's thinking level: `off` through `max`; a model with none runs at `off` |

## In a session

Both harnesses support `/compact`, questions, image attachments, Ox skills, and
the context-window meter. Both use Ox's `shell`, `shell_process`, and tools for
working with other sessions.

| Capability                                      | Claude Code                     | Pi                                                     |
| ----------------------------------------------- | ------------------------------- | ------------------------------------------------------ |
| Other tools                                     | Claude Code's tools             | Pi's tools and your Pi extensions                      |
| Native tools that run without asking in Manual  | Claude's read-only tools        | `read`, `grep`, `find`, and `ls`                       |
| Reasoning in the transcript                     | When `thinking_summaries` is on | When the thinking level is not `off`                   |
| Subscription usage                              | Five-hour and seven-day windows | With [`pi-subscription-usage`](#pi-subscription-usage) |
| Harness-native background tasks keep it working | Yes                             | No                                                     |

Claude Code's own subagent, worktree, and plan-mode tools are turned off in Ox,
so delegation goes through [Ox's child sessions](teamwork.md).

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

Claude Code and Pi read their own instruction files, such as `CLAUDE.md` and
`AGENTS.md`, as they do outside Ox.

## Parking and resuming

[Parking](lifecycle.md#parking) stops an unused session's harness; the next
prompt resumes the harness's own conversation:

- **Claude Code** parks only with no approval waiting, no background task
  running, and no scheduled task pending, and resumes from Claude's stored
  transcript.
- **Pi** resumes from its session file.

[Files and storage](storage.md#native-conversations) lists where each harness
keeps its conversation.
