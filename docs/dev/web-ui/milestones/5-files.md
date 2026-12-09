# 5. Files

The file tree and the file viewer.

**Scenes:** `files`, `file-preview`, `parity-files`, `parity-file-preview`,
`parity-file-error`, `parity-image-view`.

## Rules

- Files show one at a time: beside the chat on the desktop, replacing the
  transcript, and on a screen of their own with Back on the phone.
- The tree is rooted at the session's directory, which can differ from the
  workspace's. It is laid out like the sessions list.
- Names fade when cut short and are colored by Git status: added green, modified
  orange, deleted red.
- The header shows the branch, then lines added and removed.
- A file view's title is the file name and its subtitle the containing folder.
  Lines don't wrap, and the view scrolls both ways. An image shows as an image.
  A file that can't be shown reads "Can't Open File".
- An image in the transcript, from a prompt or a tool, opens in the file viewer.
  Back returns to the chat.

## Decisions made during the build

- The tree colors uncommitted changes in the session’s directory, not commits on
  its branch since it diverged from the workspace. The added and removed line
  totals describe the same changes.
- The closing visual check also judges, in `files`, `parity-files`,
  `file-preview`, `parity-file-preview`, and `parity-file-error`, the inspector
  column and the phone's Files and file levels that
  [Foundation](1-foundation.md) built. Those scenes reach that state through
  file-tree rows, so no earlier check captures them.
- Git status names and change totals use their own text colors, darker in light
  mode and softer in dark mode. The branch keeps its readable secondary text
  color. A long branch name truncates in the middle so both ends remain visible
  beside the totals.
- On the phone, the Files and selected-file headers have no separator. A file
  error uses an outline warning triangle, a primary-text heading, and a
  secondary explanation, sized for the layout.
