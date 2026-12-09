# Your first session

Use an agent to explore a project, inspect its files, and continue the
conversation. This walkthrough asks the agent not to edit anything.

**Before you start:** [install Ox](installation.md) and ensure at least one
[supported harness](harness-support.md#requirements) is ready. Have a local
project folder ready; it does not need to be a Git repository.

## 1. Add a workspace

1. Open the Ox page in your browser.
2. Choose **Add Workspace** at the bottom of the sidebar.
3. Enter the absolute path of your project folder on the Mac running Ox and
   choose **Add**.

A workspace groups sessions for that project under its name in the sidebar.

## 2. Start a new session

1. Press **⌘N** or click the **New Session** button in the toolbar.
2. Confirm the workspace row above the message box shows your project.
3. If the folder is a Git repository, choose **Work Locally** for this read-only
   walkthrough so the session reads the checkout directly.
4. Click the model selector at the bottom of the message box to verify the
   model, effort level, and permission mode. **Manual** asks before running
   shell commands or editing files.

## 3. Ask about the project

Send this prompt:

> Explain what this project does. Identify its main entry point and how to run
> its tests, based on the files you find. Do not edit files, install anything,
> or run the tests.

Press **Return** to send. Ox creates the session in the sidebar and streams the
agent's tool calls and response into the transcript. If the agent asks for
permission, read the card above the message box and choose **Allow** (**⌘↩**) or
**Deny** (**⌘D**).

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/first-session-dark.png"
  >
  <img
    alt="A read-only first session explaining the harbor project, with tool rows above a formatted answer and the model selector in the composer"
    src="images/first-session-light.png"
  >
</picture>

The transcript sits in the main pane, tool calls appear inline with their icons,
and the composer beneath it shows the active model, effort, and context ring.
Your answer will reflect your project; this example uses a small static site
generator called `harbor`.

## 4. Check the answer against a file

1. Click the **Files** button in the top-right toolbar to open the Files
   inspector.
2. Expand folders in the tree to see the session's working directory. In a Git
   repository, the header shows the current branch and changed line counts.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/files-dark.png">
  <img
    alt="A session transcript beside the open Files inspector showing the branch name, added and removed line counts, and color-coded files"
    src="images/files-light.png"
  >
</picture>

3. Click a file the agent mentioned to inspect it in the read-only,
   syntax-highlighted preview. Press **⌘[** (or click the **Back** button) to
   return to the transcript.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/file-preview-dark.png"
  >
  <img
    alt="A syntax-highlighted Go source file open in place of the transcript, with the Back button in the toolbar and the Files inspector on the right"
    src="images/file-preview-light.png"
  >
</picture>

4. Ask a follow-up in the same session:

   > Explain the entry point in more detail. Keep this read-only.

   Follow-ups stay in the same conversation; you do not need a new session for
   each question.

## 5. Close Ox and return

Close the Ox browser tab, then reopen the page and select the session in the
sidebar. Its full conversation is still there, and you can keep prompting.

Closing the page does not stop `oxd` or running sessions. See
[What keeps running when you leave](lifecycle.md) for how `oxd` and auto-parking
work.

## Next steps

- [Manage sessions](usage.md) — drafts, models, images, skills, and sidebar
  organization.
- [Permissions and Auto mode](permissions.md) — let safe commands run without
  prompts.
- [Work with a team and worktrees](teamwork.md) — run child sessions and isolate
  changes on branches.
