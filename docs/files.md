---
covers: >-
  How to open a session's file pane, read its Git file colors, preview files
  from the tree or a link in the transcript, and read Markdown files rendered
  or as source.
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
   - On the desktop, the file tree is open in a pane beside the transcript. Drag
     its edge to resize it. **Files**, the folder button at the top right,
     closes and reopens it. Choosing [Processes](interface.md#processes)
     replaces the file tree in the same pane. Each session keeps its own
     inspector choice and width.
   - On a phone, tap the **Files** folder button in the header. The file tree
     opens as its own screen; **Back** returns to the session.
2. Choose a folder to expand or collapse it.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/files-tree-desktop-dark.png"
  >
  <img
    src="images/files-tree-desktop-light.png"
    alt="The file pane beside a transcript, showing changed files and folders in green and orange"
  >
</picture>

**Files** is unavailable for an archived session. The tree leaves out `.git`,
`.svn`, `.hg`, `.DS_Store`, and `Thumbs.db`, and lists folders before files.

## Read Git status

In a Git repository, files changed since the working directory's `HEAD` commit
take a color by status: uncommitted edits, and untracked files that Git does not
ignore.

| Color  | Status   |
| ------ | -------- |
| Green  | Added    |
| Orange | Modified |
| Red    | Deleted  |

A folder takes its changed files' color when they share one status, and orange
when they differ. A deleted file is gone from the tree, so its change shows in
its folder's color.

The tree and colors refresh as the agent's tool calls finish.

## Preview a file

Choose a file in the tree. On the desktop, the first file opens beside **Chat**
in a preview tab. Its name is in italics. Choosing another file replaces the
preview unless that file is already open, in which case Ox selects its tab.
Double-click a preview tab, or the file in the tree, to keep it open. Hover over
a tab to see its path.

On a phone, the file opens on its own screen with its name and folder at the
top. Choose **Back** to return to the tree.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/files-preview-desktop-dark.png"
  >
  <img
    src="images/files-preview-desktop-light.png"
    alt="The bucket.ts preview tab open beside Chat, with syntax-highlighted code and the file tree on the right"
  >
</picture>

The preview is read-only and highlights Bash, C, C++, CSS, Go, HTML and XML, INI
and TOML, Java, JavaScript, JSON, Markdown, Python, Ruby, Rust, Swift,
TypeScript, and YAML by file extension. A PNG, JPEG, GIF, or WebP file shows as
an image. On the desktop, scroll the mouse wheel over the image to zoom in or
out around the pointer. Drag the zoomed image to see parts outside the pane.

## Arrange tabs

On the desktop, drag a tab to keep it open and move it:

- Drop it in the middle of a pane to stack the tabs. Drop it on another tab to
  put it before that tab.
- Drop it near a pane's left, right, top, or bottom edge to split the pane. The
  highlight shows where the tab will go. Drag the divider to resize the panes.
- Choose the X on a tab to close it. You can move **Chat** but not close it.

Each session keeps its tabs, splits, and selected tabs in this browser across
session changes and reloads. Click inside a pane to focus it. The address bar
then links to that pane's selected tab.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/files-tabs-desktop-dark.png"
  >
  <img
    src="images/files-tabs-desktop-light.png"
    alt="Chat on the left, with README.md above bucket.ts in two panes on the right"
  >
</picture>

## Read a Markdown file

A Markdown file, ending in `.md` or `.markdown`, opens rendered. If it starts
with YAML frontmatter between two `---` lines, the preview shows that block as
highlighted YAML above the document. Choose **Show Source**, the code button at
the end of the tab strip or in the phone header, to read its text. Choose **Show
Preview**, the eye button, to render it again. Each file keeps its choice until
you reload the page.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/files-markdown-desktop-dark.png"
  >
  <img
    src="images/files-markdown-desktop-light.png"
    alt="README.md rendered with headings, a table, a numbered list, and a link, with Show Source at the end of the tab strip"
  >
</picture>

A local link in a rendered file starts in the file's folder and opens the linked
file as if you chose it in the tree. A link to a heading in the same file, such
as `[Install](#install)`, scrolls to that heading. Headings have the IDs GitHub
gives them: `## Getting Started` is `#getting-started`.

The preview renders HTML formatting and links, but removes scripts, event
handlers, and other active content. A Markdown image or HTML `<img>` uses a
relative path. When you read a file in another checkout, its relative links and
images start in that checkout's file folder, not your session's. A `<picture>`
can supply different images for light and dark mode. Remote images, missing
files, and files that cannot be displayed show their alt text.

Ox shows **Can’t Open File**, with the reason, for a file larger than 1 MiB, a
binary file, a file that is not UTF-8 text, anything that is not a regular file,
and a file reached through a symlink that leads outside its checkout.

## Open a file from the transcript

Choose a Markdown link, a local `file://` link, or a bare absolute path without
spaces. On the desktop, the link selects the file's tab or opens it in the same
preview tab the tree uses. On a phone, the file opens on its own screen;
**Back** returns to the transcript. A link such as `src/main.ts:42` opens the
file, not the numbered line.

Relative links start in the directory of the session that wrote them. A file can
open from the viewing session's directory, the workspace's original folder, or
one of that workspace's unarchived worktree checkouts. Other paths, paths in
code, and local file links in archived transcripts stay as text.
