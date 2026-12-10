---
covers: >-
  The Manual, Auto, and YOLO permission modes, how to change a session's mode,
  how Auto decides about shell commands, and how to answer permission requests
  and agent questions.
does_not_belong:
  - >-
    The complete list of Auto's shell rules, which docs/dev/shell-rules.md
    covers.
  - >-
    Which tools each harness asks about, and which harnesses ask questions,
    which docs/harness-support.md covers.
  - >-
    Setting up the OpenRouter key, which docs/installation.md covers.
  - >-
    Configuration fields, which docs/configuration.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Permissions

Ox decides which of an agent's tool calls run on their own and which wait for
you, by the session's permission mode. The modes work the same way in Claude
Code, Ur, and Pi.

## Permission modes

| Mode       | What runs without asking                                                                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Manual** | Native calls the harness allows, such as reading files, and Ox calls except creating a top-level session, launching a shell command, and stopping or writing to a process.                          |
| **Auto**   | Every call except a question for you, creating a top-level session, stopping or writing to a shell process, and a shell command that [Auto's checks](#how-auto-checks-shell-commands) do not clear. |
| **YOLO**   | Every call except a question for you.                                                                                                                                                               |

Ox tool permissions are the same in every harness. Which native calls ask in
**Manual** differs by harness;
[Harness differences](harness-support.md#in-a-session) lists them. New sessions
start in the default mode from [`config.json`](configuration.md).

All three harnesses use Ox's shell permission check. In **Manual** a shell
launch always asks. Reading output or listing processes never asks. Sending
input to a running command or stopping it asks in **Manual** and **Auto**.
Stopping a process yourself needs no further approval.

## Change a session's mode

The permission mode button sits beside the model button below the message box.
Its icon shows the mode: a hand for **Manual**, a shield with a check for
**Auto**, and a lightning bolt for **YOLO**.

1. Choose the permission mode button.
2. Choose **Manual**, **Auto**, or **YOLO**.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/permissions-mode-desktop-dark.png"
  >
  <img
    src="images/permissions-mode-desktop-light.png"
    alt="The permission mode menu open below the transcript, listing Manual, Auto with a check, and YOLO"
  >
</picture>

A change applies at once, from the agent's next tool call, even in the middle of
a turn. Changing the mode does not answer a request already waiting for you.

## Answer a permission request

When a call waits for you, the session's sidebar row shows an orange exclamation
mark and the request appears above the message box, titled with the tool, such
as **Allow Shell?**. A shell command shows the agent's description of it and the
command; other tools show their input.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/permissions-approval-desktop-dark.png"
  >
  <img
    src="images/permissions-approval-desktop-light.png"
    alt="An Allow Shell? request above the message box, describing a run of the rate limiter tests against staging Redis, with the command, a reply field, and Deny and Allow buttons"
  >
</picture>

- **Allow** runs the call as the agent asked.
- **Deny** refuses it and tells the agent you denied it.
- To redirect the agent, type in **Tell the agent what to do instead** and press
  **Return** or choose **Deny**. The call is refused and your text goes to the
  agent as the reason, so it can change course within the turn.

When several calls wait, Ox shows them one at a time. While a request waits, the
message box stays usable. To withdraw the request rather than answer it,
[stop the turn](usage.md#steer-or-stop-a-turn).

## Answer an agent's question

An agent can ask you questions with choices. Questions show above the message
box, one at a time, with **1 of 2** and so on when there are several.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/question-desktop-dark.png"
  >
  <img
    src="images/question-desktop-light.png"
    alt="A question above the message box headed Persistence, asking how SettingsModel should persist preferences, with two described options, Other, 1 of 2, and Decline, Back, and Next buttons"
  >
</picture>

1. Choose an option. For a question that takes several answers, choose each one
   that applies.
2. To answer in your own words, choose **Other** and type in **Other answer**.
3. Choose **Next** for the next question, or **Back** to change an earlier
   answer. **Return** in a field does the same as **Next**.
4. On the last question, choose **Submit**.

**Next** and **Submit** are available once the question has an answer. Choose
**Decline** to send no answers; the agent continues without them.

## How Auto checks shell commands

In **Auto**, Ox parses each shell command as bash and checks every command in
it, including those in pipelines, subshells, and command substitutions. Each
gets one of three verdicts, and the strictest one decides:

- **Run:** read-only commands and builds, tests, formatters, and Git commands
  that write only inside the working directory or a temporary folder. The
  command runs.
- **Ask:** commands that run as root, run downloaded code, or turn off an
  agent's permission checks. You answer it.
- **Judge:** everything else, such as unknown commands, deletions, and writes
  outside the working directory. The decision model judges it.

[Shell rules](dev/shell-rules.md) lists every rule.

For a judged command, Ox asks OpenRouter's decision model, using the
[OpenRouter key](installation.md#save-the-openrouter-key). The model sees the
project's instructions, the working directory, your recent messages, the agent's
recent actions, and the command, with credentials removed. It never sees tool
output, so text the agent read cannot argue for a command. It scores the chance
that the command discards work that existed before the session, goes beyond what
you asked or against a stated boundary, changes an external or shared system,
disturbs processes the agent did not start, or carries a security risk.

A command the model scores as safe runs. Ox asks you about any other, and about
every judged command when no OpenRouter key is set, the model fails, or it takes
longer than 10 seconds to answer.
