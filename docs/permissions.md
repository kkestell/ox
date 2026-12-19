---
covers: >-
  The Manual, Auto, and YOLO permission modes, how to change a session's mode,
  how Auto decides about shell commands and native file tools, and how to
  answer permission requests and agent questions.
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
you, by the session's permission mode. The modes work the same way in every
harness.

## Permission modes

| Mode       | What runs without asking                                                                                                                                                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Manual** | Native calls the harness allows, such as reading files, and Ox calls except a question for you, creating a top-level session, creating a child session or moving outside the agent's directory, launching a shell command, and stopping or writing to a process.                                                                                                  |
| **Auto**   | Every call except a question for you, creating a top-level session, creating a child session or moving outside the agent's directory, stopping or writing to a shell process, a shell command that [Auto's shell checks](#how-auto-checks-shell-commands) do not clear, and a file tool call that [Auto's file checks](#how-auto-checks-file-tools) do not clear. |
| **YOLO**   | Every call except a question for you.                                                                                                                                                                                                                                                                                                                             |

Moving a session with `set_directory` outside its directory asks as a child
start outside it does. In Manual and Auto, the approval shows the destination
directory.

Ox tool permissions are the same in every harness. Which native calls ask in
**Manual** differs by harness;
[Harness differences](harness-support.md#in-a-session) lists them. A new draft
starts in the default mode from [`config.json`](configuration.md). A session
started by an agent takes that agent's current mode. Changing one session's mode
does not change its existing children.

You can [stop a process yourself](interface.md#processes) without approving an
agent call.

## Change a session's mode

1. Choose the icon beside the model below the message box. The hand means
   **Manual**, the shield with a check means **Auto**, and the lightning bolt
   means **YOLO**.
2. Choose **Manual**, **Auto**, or **YOLO**. A check marks the current mode.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/permissions-mode-phone-dark.png"
  >
  <source
    media="(max-width: 700px)"
    srcset="images/permissions-mode-phone-light.png"
  >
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

When a call waits for you, the session's sidebar row shows an orange dot and the
request card takes the message box's place. **Run a command?** shows the
description and shell command, with any additional options as labeled values.
For other tools, **Allow _tool name_?** shows the inputs as labeled values.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/permissions-approval-phone-dark.png"
  >
  <source
    media="(max-width: 700px)"
    srcset="images/permissions-approval-phone-light.png"
  >
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/permissions-approval-desktop-dark.png"
  >
  <img
    src="images/permissions-approval-desktop-light.png"
    alt="Run a command? shows a staging Redis test command with Background set to Yes, a reply field, and Deny and Allow buttons in place of the draft"
  >
</picture>

- **Allow** runs the call as the agent asked.
- **Deny** refuses it and tells the agent you denied it.
- To redirect the agent, type in **Reply** and press **Return** or choose
  **Deny**. The call is refused and your text goes to the agent as the reason.
  **Allow** is unavailable while the reply holds text. For the Antigravity CLI's
  own tools, such as `write_file`, only the denial reaches the agent. Send any
  instructions separately once the message box returns.

An **Unsupported approval request** can only be denied. For shortcuts, see
[Keys](interface.md#keys). When several calls wait, Ox shows one at a time and
gives the count. The box returns after the last request, with your unsent text
and images intact. While the card hides the **Stop** button, you can press
**Escape** on a keyboard to [stop the turn](usage.md#steer-or-stop-a-turn)
rather than answer.

## Answer an agent's question

A question also takes the box's place. For several questions, the heading shows
the current step, its count, and which other steps have answers.

<picture>
  <source
    media="(max-width: 700px) and (prefers-color-scheme: dark)"
    srcset="images/question-phone-dark.png"
  >
  <source media="(max-width: 700px)" srcset="images/question-phone-light.png">
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/question-desktop-dark.png"
  >
  <img
    src="images/question-desktop-light.png"
    alt="Persistence, question 1 of 2, asks how to store preferences; two radio choices and Other appear above Decline, Back, and Next"
  >
</picture>

1. Choose one radio option, or check any that apply when the options have
   checkboxes. A digit picks the corresponding option, counting from one. For a
   single choice this also advances, except on the last question.
2. To answer in your own words, type in **Other…**. Typing selects it; digits
   entered here are part of the answer.
3. Choose **Next** for the next question, or **Back** to change an earlier
   answer. **Return** in a field does the same as **Next**.
4. On the last question, choose **Submit**.

**Next** needs an answer to this question. **Submit** needs an answer to every
question. Choose **Decline** to send no answers; the agent continues without
them.

## How Auto checks shell commands

In **Auto**, Ox parses each shell command as bash and checks every command in
it, including those in pipelines, subshells, and command substitutions. Each
gets one of three verdicts, and the strictest one decides:

- **Run:** a local rule allows the command, for example `git status` or `go test
  ./...`. The command runs without asking.
- **Ask:** commands that run as root, run downloaded code, or turn off an
  agent's permission checks. You answer it.
- **Judge:** everything else, such as unknown commands, deletions, and writes
  outside the working directory. The decision model judges it.

Auto checks what the command does, not just the tool's name. A search can run
without asking; using the same search tool to launch another program goes to the
decision model. So does a download tool used to send data, or a write whose
destination Auto cannot identify. Judgment is not approval.
[Shell rules](dev/shell-rules.md) describes the local checks.

With an [OpenRouter key](installation.md#save-the-openrouter-key), Ox sends
judged commands and their descriptions to OpenRouter along with the working
directory, recent messages from you and other sessions, and recent tool inputs
except native file tools. It leaves out tool results, shell completions, and
child reports. Ox masks recognized credential patterns, **not every secret**. If
this context must stay out of OpenRouter, use **Manual** or remove the key in
Settings.

The model scores the chance that the command discards work that existed before
the session, goes beyond what you asked or against a stated boundary, changes an
external or shared system, disturbs processes the agent did not start, or
carries a security risk. Only your own messages can ask for a step or set a
boundary. A message from another session cannot give your approval.

A command the model scores as safe runs. Ox asks you about any other, and about
every judged command when no OpenRouter key is set, the model fails, or it takes
longer than 10 seconds to answer.

## How Auto checks file tools

Native reads, searches, and listings can run anywhere. Ox asks you if the path
or filename pattern matches a [sensitive path](dev/shell-rules.md#arguments). It
checks a pattern both on its own and relative to the search directory.

Creating, editing, or overwriting a file runs in the working directory or a
temporary directory and asks elsewhere, with the same
[device exceptions as shell writes](dev/shell-rules.md#writes). Ox asks even
inside those directories for writes to sensitive paths, `.git`, or Claude's
permission settings. Project instructions such as `AGENTS.md` are ordinary
files.

These checks run locally and never go to the decision model. Ox checks only
[the calls the harness hands it](harness-support.md#in-a-session), and compares
paths, not file contents or symbolic link targets.
