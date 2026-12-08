# Inspect files and changes

Browse a session's working directory, see which files changed in Git, and read
syntax-highlighted source files without leaving Ox.

## Open the Files inspector

1. Select a session in the sidebar.
2. Click the **Files** button (folder icon) in the top-right toolbar.
   - On Mac, the file tree opens in a resizable right-hand inspector beside the
     transcript.
   - On iPhone, the file tree pushes over the session view.
3. Click any folder to expand or collapse it in place.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/files-dark.png">
  <img
    alt="The Files inspector open beside a session transcript, showing the ox/rate-limit branch, +160 -5 counts, and green and orange Git status colors"
    src="images/files-light.png"
  >
</picture>

## Read Git status and line counts

When the session's working directory is inside a Git repository, the top of the
Files tree summarizes the session's changes:

- **Branch name:** shown beside a branch icon (omitted if `HEAD` is detached).
- **Line counts:** total lines **+added** (green) and **−removed** (red).
  - For a worktree session, changes are measured against the merge base of the
    worktree's `HEAD` and the workspace's `HEAD`, covering committed branch
    work, uncommitted edits, and untracked files.
  - For a local session, changes cover uncommitted edits and untracked files.
- **File and folder colors:**
  - **Green** — added (or a folder whose changed descendants are all added).
  - **Orange** — modified (or a folder containing mixed change types).
  - **Red** — deleted.
  - **Default text color** — unchanged.

Version-control metadata and OS clutter (`.git`, `.svn`, `.hg`, `.DS_Store`,
`Thumbs.db`) are omitted from folder listings.

## Preview a source file

1. Click (or tap on iPhone) any file in the Files tree.
   - On Mac, the read-only source view replaces the transcript while the Files
     inspector stays open so you can step through other files.
   - On iPhone, the source view pushes onto the navigation stack.
2. Press **⌘[** or click the **Back** button in the toolbar to return to the
   transcript.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="images/file-preview-dark.png"
  >
  <img
    alt="A syntax-highlighted Go file open in Ox's read-only preview with the Back button and file path subheader, beside the open Files inspector"
    src="images/file-preview-light.png"
  >
</picture>

Source previews are read-only, selectable, and syntax-highlighted for 17
languages (Bash, C, C++, CSS, Go, HTML, Java, JavaScript/JSX, JSON, Python,
Ruby, Rust, Swift, TOML, TSX, TypeScript, and YAML). On Mac, lines stay
unwrapped with horizontal scrolling.

Files larger than **1 MiB**, binary files, non-UTF-8 files, non-regular files,
and symlinks pointing outside the session's working directory cannot be opened
in the preview.

## Inspect agent activity in the transcript

Inside the transcript itself:

- Click a **Reasoning** row (brain icon) to expand or collapse the model's
  thinking summary.
- Click a shell tool row (`Bash` / `shell`) to expand the full command and
  output.
- Click an incoming session message row (envelope icon) to read a child
  session's report.
- When you scroll up or expand a row, auto-follow pauses and a floating
  down-arrow button appears to jump back to the bottom.
