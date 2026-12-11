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
| **Manual** | The calls the harness itself runs without asking, such as reading files. You answer every call the harness asks about.                                                                              |
| **Auto**   | Every call except a question for you, creating a top-level session, stopping or writing to a shell process, and a shell command that [Auto's checks](#how-auto-checks-shell-commands) do not clear. |
| **YOLO**   | Every call except a question for you.                                                                                                                                                               |

Which calls a harness asks about in **Manual** differs by harness;
[Harness differences](harness-support.md#in-a-session) lists them. New sessions
start in the default mode from [`config.json`](configuration.md).

All three harnesses use Ox's shell permission check. In **Manual** a shell
launch always asks. Reading output or listing processes never asks. Sending
input to a running command or stopping it asks in **Manual** and **Auto**.
Stopping a process yourself needs no further approval.

## Change a session's mode

1. Choose the named mode at the left of the session strip below the message box,
   for example **Auto**.
2. Under **When does the agent ask first?**, choose **Manual**, **Auto**, or
   **YOLO**. A check marks the current mode.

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

When a call waits for you, the session's sidebar row shows an orange exclamation
mark and the request card takes the message box's place. **Run a command?**
shows the description and shell command; other tools show their input.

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
    alt="Run a command? shows a staging Redis test command, a reply field, and Deny and Allow buttons in place of the draft"
  >
</picture>

- **Allow** runs the call as the agent asked.
- **Deny** refuses it and tells the agent you denied it.
- To redirect the agent, type in **Tell the agent what to do instead** and press
  **Return** or choose **Deny**. The call is refused and your text goes to the
  agent as the reason. **Allow** is unavailable while the reply holds text.

If the reply is empty and focus is elsewhere on the card, **1** allows and **2**
denies. Digits typed in the reply are text. When several calls wait, Ox shows
one at a time and gives the count. The box returns after the last request, with
your unsent text and images intact. To withdraw the request rather than answer
it, [stop the turn](usage.md#steer-or-stop-a-turn).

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

1. Choose one radio option, or check any that apply when the prompt says
   **choose any**. On the card, a digit picks the numbered option. For a single
   choice this also advances, except on the last question.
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
