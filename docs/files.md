---
covers: >-
  How to open a session's file pane, read its Git branch, line counts, and
  file colors, and preview files from the tree or a link in the transcript.
does_not_belong:
  - >-
    How a session's working directory is chosen, worktrees included, which
    docs/teamwork.md covers.
  - >-
    Reading the transcript's tool calls and images, which docs/interface.md
    covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Inspect files and changes

Browse a session's working directory, see what changed in Git, and read files
without leaving Ox.

## Open the file pane

1. Select a session.
2. Choose **Files**, the folder button at the top right.
   - On the desktop, the file tree opens in a pane beside the transcript. Drag
     its edge to resize it, and choose **Files** again to close it. The pane
     stays open as you switch sessions.
   - On a phone, the file tree opens as its own screen; **Back** returns to the
     session.
3. Choose a folder to expand or collapse it.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/files-tree-desktop-dark.png"
  >
  <img
    src="images/files-tree-desktop-light.png"
    alt="The file pane beside a transcript, showing the ox/rate-limit branch, +160 and −5 line counts, and changed files and folders in green and orange"
  >
</picture>

**Files** is unavailable for an archived session. The tree leaves out `.git`,
`.svn`, `.hg`, `.DS_Store`, and `Thumbs.db`, and lists folders before files.

## Read Git status

In a Git repository, the top of the tree shows the working directory's branch
and the lines added and removed, counted against its `HEAD` commit: uncommitted
edits, and untracked files that Git does not ignore. The branch is left out when
`HEAD` is detached.

Changed files take a color by status:

| Color  | Status   |
| ------ | -------- |
| Green  | Added    |
| Orange | Modified |
| Red    | Deleted  |

A folder takes its changed files' color when they share one status, and orange
when they differ. A deleted file is gone from the tree, so its change shows in
its folder's color and the counts.

The tree, counts, and colors refresh as the agent's tool calls finish.

## Preview a file

1. Choose a file in the tree.
   - On the desktop, the file replaces the transcript, and the file pane stays
     open so you can choose another.
   - On a phone, the file opens as its own screen.
2. Choose **Back**, the chevron before the file's name. On the desktop this
   returns to the transcript; on a phone it returns to the tree.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/files-preview-desktop-dark.png"
  >
  <img
    src="images/files-preview-desktop-light.png"
    alt="bucket.ts open in the preview with syntax highlighting, its folder path under the name and a Back button, beside the file pane with bucket.ts selected"
  >
</picture>

The heading shows the file's name and its folder's full path. The preview is
read-only and highlights Bash, C, C++, CSS, Go, HTML and XML, INI and TOML,
Java, JavaScript, JSON, Python, Ruby, Rust, Swift, TypeScript, and YAML by file
extension. A PNG, JPEG, GIF, or WebP file shows as an image.

Ox shows **Can’t Open File**, with the reason, for a file larger than 1 MiB, a
binary file, a file that is not UTF-8 text, anything that is not a regular file,
and a link that leads outside the working directory.

## Open a file from the transcript

Choose a Markdown link to a local file to open its preview directly. **Back**
returns to the transcript. A link such as `src/main.ts:42` opens the file, not
the numbered line.

Relative paths start in the working directory of the session that wrote the
link. The file must be inside the working directory of the session you are
viewing: a child's link to a file in a separate worktree appears as plain text.
Local file links also appear as plain text in archived transcripts.
