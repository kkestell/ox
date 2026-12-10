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

1. Open Ox: choose the Ox ring in the menu bar, then **Show Ox**.
2. Choose **Add Workspace** (**+** at the bottom of the sidebar).
3. Enter the folder's absolute path, such as `/Users/sam/Developer/harbor`, and
   choose **Add**.

The sidebar switches to **Workspaces** and lists the folder by name. A workspace
groups the sessions for one project.

## 2. Start a session

1. Choose **New Session** (the pencil at the top of the sidebar). A new session
   opens with an empty message box.
2. Check that the **Workspace** button above the message box names your project.
3. If the folder is a Git repository with at least one commit, a second button
   reads **New Worktree**. Choose it, then **Work Locally**, so the session
   reads the folder itself.
4. Below the message box, the model button shows the model and effort, and the
   hand beside it shows the permission mode, **Manual**. In Manual, the agent
   asks before it runs a command or edits a file.

## 3. Ask about the project

Type this prompt and choose **Send**:

> Explain what this project does. Identify its main entry point and how to run
> its tests, based on the files you find. Do not edit files, install anything,
> or run the tests.

The session appears in the sidebar, named for your prompt, and the agent's tool
calls stream into the transcript, followed by its answer. When the agent asks
permission, a card above the message box reads **Allow …?** with the command or
file. Read it, then choose **Allow** or **Deny**.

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

The prompt and the agent's answer fill the middle. Each tool call is a row above
the answer: here, three **Read** calls. Your answer depends on your project;
this example is a small static site generator called `harbor`.

## 4. Check the answer against a file

1. Choose **Files** (the folder at the top right). The file tree opens beside
   the transcript on the desktop, or on its own screen on a phone. In a Git
   repository, its first line shows the branch and the lines added and removed.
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
   header). On a phone, choose **Back** (the chevron before the file's name) to
   return to the tree, and **Back** again to reach the transcript.
4. Ask a follow-up in the same session:

   > Explain the entry point in more detail. Keep this read-only.

   The follow-up continues the same conversation.

## 5. Leave and return

Close the browser tab. Later, choose **Show Ox** again and select the session in
the sidebar. Its conversation is still there, and you can keep prompting.

Closing the tab stops nothing: sessions run in `oxd` on your Mac. See
[What keeps running when you leave](lifecycle.md).

## Next steps

- [Use Ox](usage.md) — models and effort, attachments, skills, and organizing
  the sidebar.
- [Permissions](permissions.md) — let safe commands run without asking.
- [Work with a team](teamwork.md) — child sessions and worktrees.
