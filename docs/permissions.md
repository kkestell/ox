# Permissions and Auto mode

Ox enforces one consistent permission system across Claude Code, Ur, and Pi. You
can set the default mode in [`config.json`](configuration.md) and switch any
session's mode at any time from the composer's settings menu or the Mac
**Session** menu.

## Permission modes

| Mode       | Behavior                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Manual** | Safe read-only tools and Ox's child-session tools run automatically; shell commands, file edits, and `create_top_level_session` ask for your approval.                                                           |
| **Auto**   | Non-shell tools run automatically. Shell commands are parsed and checked against static rules and, when needed, a decision model before asking you. `create_top_level_session` and `AskUserQuestion` always ask. |
| **YOLO**   | Every tool call runs automatically, including shell commands and `create_top_level_session`. Only `AskUserQuestion` still asks you.                                                                              |

Changes take effect on the next tool call routed; an approval card already
waiting stays open until you answer it.

## Answer a permission card

When a tool call needs approval, the session's sidebar row displays an orange
exclamation mark and the request appears on a card inside the composer glass
box.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/approval-dark.png"
  >
  <img
    alt="An Allow Bash permission card above the composer showing the command to run against staging Redis, a reply field, and Deny and Allow buttons"
    src="images/approval-light.png"
  >
</picture>

- **Allow (**⌘↩**):** approves the tool call as requested. Pressing **Return**
  alone in the prompt editor does not approve, so an arriving card cannot steal
  a keystroke while you are typing.
- **Deny (**⌘D**):** blocks the tool call and tells the agent you denied it.
- **Tell the agent what to do instead:** type guidance in the reply field and
  press **Return** (or click **Deny** / press **⌘D**). Typing disables **Allow**
  and sends your note as the denial reason so the agent can adjust its approach
  without ending the turn.

While an approval card is waiting, the prompt box beneath it remains editable.
Sending a prompt queues it behind the approval.

## Answer an agent question

Claude Code and Pi sessions can present structured questions via
`AskUserQuestion`. Questions appear one page at a time (`1 of N`) in the same
composer card area.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/question-dark.png"
  >
  <img
    alt="An AskUserQuestion card above the composer presenting two persistence options, an Other row, page indicator 1 of 2, and Decline, Back, and Next buttons"
    src="images/question-light.png"
  >
</picture>

1. Select one option (or multiple options when multi-select is enabled), or type
   a custom answer in the **Other** row.
2. Choose **Next** to advance through multi-question forms, **Back** to revise a
   previous answer, or **Submit** on the last question.
3. Choose **Decline** (**⌘D**) to let the agent proceed without answers.

## How Auto mode checks shell commands

In **Auto**, Ox parses every shell command (`Bash` / `Monitor` in Claude Code,
`shell` in Ur, `bash` in Pi) as Bash syntax and evaluates every command in
pipelines, subshells, loops, and command substitutions. Each part receives one
of three verdicts, and the strictest verdict wins (`ask` over `judge` over
`run`):

1. **`run` (allowed immediately):** read-only commands, local formatters and
   linters, safe `git`, `gh`, `go`, `make`, `npm`/`pnpm`/`yarn`/`bun`, `cargo`,
   and `swift` subcommands whose writes stay inside the working directory or
   temp folders, touch no sensitive paths (such as `.ssh`, `.aws/`, `.env`, or
   Keychains), and set no dangerous environment variables.
2. **`ask` (always asks you):** privilege escalation (`sudo`, `doas`), piping
   `curl` or `wget` into an interpreter, or `--dangerously-skip-permissions`.
3. **`judge` (checked by the decision model):** everything else—unknown
   commands, writes outside the working directory or into `.git`, destructive
   Git commands, `rm`, or inline interpreters (`bash -c`, `python3`).

For `judge`, Ox calls OpenRouter's Decisions API (`nace-ai/drex-max`) using your
saved
[OpenRouter API key](installation.md#set-up-openrouter-for-ur-and-auto-mode).
The decision model receives your project instructions, working directory, recent
user prompts, recent mutating actions, and the command—never tool outputs, to
prevent prompt injection. It scores the command across five risk categories
(discarding work, crossing workspace boundaries, external writes, interfering
with other processes, and security).

- Low-risk commands run automatically without interrupting you.
- High-risk commands—or any call when no OpenRouter key is configured, the API
  errors, or the 10-second timeout expires—fall back safely to showing you a
  permission card.

See [Auto shell rules](dev/shell-rules.md) for the complete, code-verified rule
list.
