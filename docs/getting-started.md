---
covers: >-
  A short, read-only first session: adding a workspace, starting a session,
  reading the answer, checking it against a file, and returning to the
  conversation.
does_not_belong:
  - >-
    Every option for starting and managing sessions, which docs/usage.md
    covers.
  - >-
    Permission modes and answering approvals in depth, which
    docs/permissions.md covers.
  - >-
    The file pane in depth, which docs/files.md covers.
  - >-
    Installing Ox and saving the OpenRouter key, which docs/installation.md
    covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Your first session

Ask an agent to explain a project, check its answer against the code, and come
back to the conversation later. This walkthrough asks the agent not to edit
anything.

**Before you start:** [install Ox](installation.md), set up at least one
[harness](harness-support.md#requirements), and have a project folder on your
Mac. It does not need to be a Git repository.

## 1. Add a workspace

1. On the Mac, choose the Ox ring in the menu bar, then **Show Ox**. On a phone,
   [open Ox over Tailscale](installation.md#reach-ox-from-another-device).
2. Choose **Add Workspace**, the folder with a plus at the top of the sidebar or
   the phone's session list.
3. Enter the folder's absolute path, such as `/Users/sam/Developer/harbor`, and
   choose **Add**.

The sidebar lists the folder by name. A workspace groups the sessions for one
project.

## 2. Start a session

1. Choose **New Session** (the pencil at the end of the workspace's name). A new
   session opens with an empty message box.
2. Check that the **Workspace** button above the message box names your project.
3. If the folder is a Git repository with at least one commit, a second button
   reads **New Worktree**. Choose it, then **Work Locally**, so the session
   reads the folder itself.
4. Below the message box, choose a model you have set up. Choose the icon beside
   the model and select **Manual**. The hand means Ox will ask before the agent
   runs a shell command.

## 3. Ask about the project

Type this prompt and choose **Send**:

> Explain what this project does. Identify its main entry point and how to run
> its tests, based on the files you find. Do not edit files, install anything,
> or run the tests.

Ox names the session for your prompt. The agent's tool calls stream into the
transcript, followed by its answer. If the agent asks permission, a card takes
the message box's place and shows the command or tool input. Read it, then
choose **Allow** or **Deny**.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/first-session-desktop-dark.png"
  >
  <img
    alt="A read-only first session in the harbor workspace: three Read tool rows above a formatted answer, the model and permission mode below the message box, and the Files pane listing the project on the right"
    src="images/first-session-desktop-light.png"
  >
</picture>

Find the entry point named in the answer. In the example, the agent read three
files in `harbor`; your project will give you a different file to check.

## 4. Check the answer against a file

1. On the desktop, the file tree is already open beside the transcript. On a
   phone, tap the **Files** folder button in the header to open it on its own
   screen. In a Git repository, changed files are colored.
2. Open folders in the tree, then choose a file the agent mentioned. Ox shows it
   in a read-only, syntax-highlighted view, beside the transcript on the
   desktop.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/getting-started-file-desktop-dark.png"
  >
  <img
    alt="src/main.ts open in a pane between the transcript and the Files pane, with the Close File button in its header"
    src="images/getting-started-file-desktop-light.png"
  >
</picture>

3. Close the file. On the desktop, choose **Close File** (the X in the file's
   header). On a phone, choose **Back** (the arrow before the file's name) to
   return to the tree, and **Back** again to reach the transcript.
4. Ask a follow-up in the same session:

   > Explain the entry point in more detail. Keep this read-only.

   The follow-up continues the same conversation.

## 5. Leave and return

Close the browser tab. Later, reopen Ox and select the session in the sidebar or
the phone's session list. Its conversation is still there, and you can keep
prompting.

See [What keeps running when you leave](lifecycle.md) for what happens while the
tab is closed.

## Next steps

- [Use Ox](usage.md) — models and effort, attachments, skills, and organizing
  the sidebar.
- [Permissions](permissions.md) — let safe commands run without asking.
- [Work with a team](teamwork.md) — child sessions and worktrees.
