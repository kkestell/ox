# Copy paths from menus, and a file tree menu

## Goal

The user cannot copy a workspace's or session's path or a session's ID, and the
file tree has no menu. When done, a workspace's menu has Copy path, a session's
menu has Copy path and Copy session ID, and right-clicking a file or folder in
the file tree opens a menu with Copy path, Copy relative path, and Reveal in
Finder, which shows the item in Finder on the Mac running `oxd`; when `oxd`
runs on Linux the item is Open containing folder, which opens the item's folder
in the desktop's file manager. Copying works
whether the page is served from localhost or over plain HTTP on the tailnet
address.

## Related code

- `cmd/ox/web/src/Sidebar.tsx` — `Menu`, `MenuItemButton`, `MenuButton`,
  `MenuItem`, `MenuAt`, and the session and workspace items (`sessionItems`,
  `workspaceItems`). The menu component moves out so the file tree shares it.
- `cmd/ox/web/src/FileTree.tsx` — `FolderRow`, `FileRow`, `DeletedRow`; no menu
  yet. `Tree.root` is a `FileRoot`.
- `cmd/ox/web/src/ox.tsx` — `Session.directory` (absolute, where the harness
  runs), `Workspace.path`, `session()`, `workspaces()`, and the file methods
  (`listFolder`, `readFile`).
- `cmd/ox/web/src/protocol.ts` — `FileRoot`, `Methods`.
- `internal/server/methods.go` — `handle`, `fileParams`, `fileRoot`,
  `fileToRead`: the checks every file method makes.
- `internal/server/files.go` — `os.OpenRoot` confinement for file methods.
- `internal/server/changes.go` — runs `git` with `exec.Command` outside `s.mu`,
  the pattern the reveal follows.
- `cmd/ox/web/src/style.css` — `.menu` rules sit in the `Sidebar.tsx` section.

## Decisions

- **Shared menu.** `Menu`, `MenuItemButton`, `MenuButton`, and the `MenuItem`
  and `MenuAt` types move unchanged to a new `src/Menu.tsx`. Sidebar and
  FileTree import them. The `.menu` CSS moves to a `/* Menu.tsx */` section
  placed before `/* Sidebar.tsx */`.
- **Copying.** A new `src/clipboard.ts` exports `copyText(text): Promise<void>`.
  In a secure context (`window.isSecureContext`, true on localhost and
  127.0.0.1) it calls `navigator.clipboard.writeText`. Otherwise (the tailnet's
  plain-HTTP address, where `navigator.clipboard` is undefined) it appends a
  `readonly` `<textarea>` holding the text to `document.body`, selects it with
  `select()` and `setSelectionRange(0, text.length)` (iOS Safari needs the
  range), runs `document.execCommand("copy")`, removes the textarea, and rejects
  with `could not copy` when `execCommand` returns false. Both run inside the
  menu item's click, which `Menu` calls synchronously after `hidePopover`, so
  the browser sees a user gesture. A copy shows no confirmation, as in VS Code;
  a failure shows through the view's `createAttempt`.
- **Paths the page copies.** All data is already on the page; copying sends no
  request and needs no connection, so copy items are never disabled.
  - Workspace Copy path: `workspace.path`.
  - Session Copy path: `session.directory` (its worktree's copy of the
    workspace directory, the workspace directory, or a child's directory).
  - Session Copy session ID: `session.id`.
  - File tree Copy relative path: the row's `path` (slash-separated, relative to
    the tree's directory). Copy path: the root's directory joined with it by
    `/`. The root's directory comes from a new `ox.directoryOf(root: FileRoot)`
    in `ox.tsx`: `session(root.session_id)?.directory` or the workspace's
    `path`. The tree's root exists while the tree shows, so an undefined result
    disables nothing; the item builds its text when chosen and skips the copy
    if the directory is gone.
- **Menu order.** Session: Copy path, Copy session ID, then Pin/Unpin, Archive
  or Unarchive, Delete. Workspace: Copy path, Show/Hide archived, Remove
  workspace. File tree: Reveal in Finder (Open containing folder on Linux),
  Copy path, Copy relative path (VS Code's explorer order). Drafts are
  unchanged.
- **The system `oxd` runs on.** `harness/list`, which the page already fetches
  on every reload before the session list, gains `os`: Go's `runtime.GOOS`
  (`darwin`, `linux`). `catalog` in `methods.go` gains the field; `ox.tsx`
  stores it with the rest of the catalog and exposes it on `catalog`. It is the
  one source; nothing else on the page or in `oxd` decides the platform. The
  file tree's item reads `ox.state.os === "darwin" ? "Reveal in Finder" :
  "Open containing folder"` (VS Code's labels, in Ox's sentence case). The tree
  has no rows before `harness/list` answers, so the menu never opens without
  it.
- **File tree menu.** `FileTree` holds one signal, the open menu's request
  `{ path, onDisk, at }`, rendered with `Menu` keyed by request, as the sidebar
  does, labeled "File actions" or "Folder actions". `FileRow`, `FolderRow`, and
  `DeletedRow` call `onContextMenu` with `preventDefault` and the pointer's
  coordinates. A row not on disk (a deleted file, or a deleted folder,
  `FolderRow` with `onDisk` false) shows Reveal in Finder (or Open containing
  folder) disabled with `Deleted`. Errors from copying or revealing show in a `<p role="alert">` at
  the top of the tree from one `createAttempt` in `FileTree`.
- **`workspace/reveal`.** A new `oxd` method, params `fileParams`. It checks
  params as `fileToRead` does (exactly one selector; `path` must satisfy
  `filepath.IsLocal`, so empty, absolute, and `..` paths are refused with
  `path must be relative to the directory`), resolves the directory with
  `fileRoot`, then, outside `s.mu`, opens the directory with `os.OpenRoot` and
  calls `root.Lstat(path)`, which refuses a path that leaves the directory
  through a symlinked parent and confirms the item exists without following a
  final symlink. It then runs, by `runtime.GOOS`, the same fact `harness/list`
  reports:
  - `darwin`: `open -R <dir>/<path>`, which selects the item in its enclosing
    Finder window, for files and folders alike.
  - any other system: `xdg-open <the item's parent folder>`, for files and
    folders alike. This is what VS Code's Open Containing Folder does, and what
    its name says; it never hands a file to `xdg-open`, which would open the
    file in its application rather than show it. For an item at the top of the
    tree, the parent is the tree's directory.

  The argument is absolute and passed as an argument, never through a shell.
  The command runs with `exec.CommandContext` bounded at 10 seconds and
  `CombinedOutput`. Success returns `{}`. A failure, including a missing
  `xdg-open`, returns `-32000` with the command's trimmed output, or its error
  when it printed nothing. `handle` dispatches it as `s.reveal`; the page calls
  it as `ox.reveal(root, path)`.
- **Requirements:** Menus, File tree, Web access. Copying is local to the page
  and settles synchronously or with the clipboard promise; it has no request
  lifecycle. Reveal is a request with no page state: a lost reply or a
  disconnect fails it through the connection's normal rejection, shown in the
  tree's alert; reconnecting or navigating away loses nothing. A second page
  revealing the same file runs `open -R` twice, which is harmless.
- **Settling.** The one new wait is the exit of `open -R` or `xdg-open`,
  bounded at 10 seconds by the context. The request always replies: success,
  the command's failure, or the timeout's error.
- **Trust boundaries.** `workspace/reveal` is reachable by whoever reaches
  `oxd`: the local socket and the relay, which serves only Ox's local and
  configured hosts (Web access). It touches only a path inside a session's or
  workspace's directory, confirmed by `os.Root`. `open -R` reveals without
  opening or running the item, and `xdg-open` receives only a folder, which it
  shows in the file manager. The argument is absolute, so it cannot be read as
  a flag.

## Check your assumptions

1. **Item names and what the Finder item does.** Kept: Copy path, Copy
   relative path, and Reveal in Finder, which selects the item in Finder for
   files and folders alike.
2. **Reveal in Finder when Ox runs on Linux.** Changed: on Linux the item is
   Open containing folder and opens the item's folder in the desktop's file
   manager, without selecting it; `oxd` reports its system in `harness/list`.
3. **The file tree's menu on a phone.** Kept: right-click only, no menu button.
4. **Requirement text.** Kept, with File actions rewritten for the Linux
   behavior.

## Test plan

- `workspace/reveal` (server, `TestWorkspaceFiles` in
  `internal/server/methods_test.go`, whose fixtures already hold the escaping
  symlinks): add the method to the selector-error loop; refuse `../x`, an
  absolute path, and the empty path with `-32602`; refuse `missing` (no such
  file) and `outside/secret` (through the `outside` symlink) with `-32000`. Put
  stand-in `open` and `xdg-open` scripts on `PATH` with `t.Setenv`, as other
  tests stand in for `claude`, each writing its name and arguments to a file.
  Reveal `src/main.go` through the workspace and `src` through the session, and
  check the recorded call for the system the test runs on: on macOS, `open -R
  <dir>/src/main.go` and `open -R <dir>/src`; elsewhere, `xdg-open <dir>/src`
  and `xdg-open <dir>`. CI runs on Linux and covers the `xdg-open` path; a
  local run on macOS covers `open -R`. A stand-in that exits non-zero after
  printing a message checks that the message comes back as `-32000`. The
  test's `t.Setenv` requires it not to run in parallel; it does not today.
- `harness/list` reports `os` (server, `TestHarnessListServesCatalog`): the
  expected keys gain `os`, and its value is `runtime.GOOS`.
- Session Copy path and Copy session ID (e2e, `session.spec.ts`): grant
  `clipboard-read` and `clipboard-write` on the context, choose each item from
  a session's menu, and check `navigator.clipboard.readText()` with
  `expect.poll` against the session's directory and ID. One test per item.
- Workspace Copy path (e2e, `workspace.spec.ts`): the same, from the workspace's
  menu, against the workspace's directory.
- File tree Copy path and Copy relative path (e2e, `workspace.spec.ts`):
  right-click a nested file in the tree and check the clipboard holds the
  absolute and the relative path. One test each.
- The item's name follows `oxd`'s system (e2e, `workspace.spec.ts`): one test
  per system intercepts the page's `/rpc` reply to `harness/list`, sets `os` to
  `darwin` or `linux`, right-clicks a file, and finds Reveal in Finder or Open
  containing folder by role and name.
- The item is unavailable on a deleted file (e2e, `workspace.spec.ts`, beside
  "a deleted file is a row in its folder…"): its menu shows the item, named for
  `process.platform` (the spec's `oxd` runs on the same machine), disabled with
  `Deleted`.
- A refused reveal shows its error in the file tree (e2e, `workspace.spec.ts`):
  intercept the page's `/rpc` post for `workspace/reveal` with an error reply,
  choose the item, and check the alert. Intercepting keeps the spec from
  opening Finder or a file manager on the developer's machine.
- The plain-HTTP copy path is checked by hand: through `make dev`, open the page
  at its tailnet URL in headless Chrome (not a secure context), copy a
  session's path, and read the clipboard with `pbpaste`; then copy one on the
  user's phone. No spec reaches a non-secure origin, since the e2e relay serves
  on 127.0.0.1.

## Implementation plan

1. Create `cmd/ox/web/src/Menu.tsx` with `Menu`, `MenuItemButton`,
   `MenuButton`, `MenuItem`, and `MenuAt` moved from `Sidebar.tsx`, exported.
   Move the `.menu` rules in `style.css` to a `/* Menu.tsx */` section before
   `/* Sidebar.tsx */`.
2. Create `cmd/ox/web/src/clipboard.ts` with `copyText`.
3. In `protocol.ts`, add `"workspace/reveal": [FileRoot & { path: string }, Empty]`
   and `os: string` to the `harness/list` result. In `ox.tsx`, store `os` in
   `reload` with the catalog and expose it on `catalog`; add
   `reveal(root, path)` beside `readFile`, and `directoryOf(root)`.
4. In `Sidebar.tsx`, import from `Menu.tsx`; add Copy path and Copy session ID
   to `sessionItems`, and Copy path to `workspaceItems`, each
   `onChoose: () => attempt(copyText(...))`.
5. In `FileTree.tsx`, add the menu signal, the `createAttempt` alert, and
   `onContextMenu` on `FileRow`, `FolderRow`, and `DeletedRow` (passed through
   `Tree` as `onMenu(path, onDisk, at)`), and render `Menu` with the three
   items.
6. In `internal/server/methods.go`, add `OS string \`json:"os"\`` to `catalog`,
   set from `runtime.GOOS` in `catalog()`; add `case "workspace/reveal"` and
   `s.reveal`; put the `os.OpenRoot`/`Lstat` check and the `open -R` or
   `xdg-open` command in `files.go` as `reveal(dir, path string) error`.
7. Add the tests above.
8. Update the docs below and the requirements once approved.

## Requirement changes

- **Changed:** **Menus.**
  - Old: A session's, a draft's, and a workspace's actions open from its menu
    button or by right-clicking it, and an unavailable action shows why.
  - New: A session's, a draft's, and a workspace's actions open from its menu
    button or by right-clicking it, and a file's or folder's in the file tree by
    right-clicking it; an unavailable action shows why.
- **Added** (Session list, after Menus): **Copying paths and IDs.** A
  workspace's menu copies its directory's path, and a session's menu copies the
  path of the directory it works in and its session ID, whether the page is
  open on this computer or over the Tailscale address.
- **Added** (Files, after File viewer): **File actions.** A file's or folder's
  menu in the file tree copies its absolute path or its path within the tree's
  directory. When Ox runs on a Mac, Reveal in Finder shows it selected in
  Finder there; when Ox runs on Linux, Open containing folder opens the folder
  that holds it in the desktop's file manager. A deleted file or folder shows
  that action unavailable.

## Documentation updates

- `docs/protocol.md`: a `### workspace/reveal` section after
  `workspace/read_image`, with its params, what it runs on macOS and elsewhere,
  its errors, and an example; and `os` in `harness/list`'s description and
  example.
- `docs/architecture.md`: add `Menu.tsx` to the UI components row, and under
  "Tab area and right panel", the file tree's menu and its call to
  `workspace/reveal`.
