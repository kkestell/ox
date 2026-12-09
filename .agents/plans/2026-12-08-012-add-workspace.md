# Add Workspace at the foot of the sidebar

## Goal

Deliver task 6 of 8 of
[milestone 2](../../docs/dev/web-ui/milestones/2-sidebar.md), built on task 5's
`Prompt` (commit d4e4a4e) and task 4's shared dialog and failure alert:

- Add Workspace sits at the foot of the sidebar on the desktop and the phone. It
  opens "Add Workspace", which asks for "Absolute path on Mac" with "Enter the
  folder’s path on the Mac running Ox."
- Add is enabled only for a path starting with `/`.
- A failure shows the shared alert with OK.
- The new workspace appears in the sidebar.
- On the desktop, "Reconnecting to oxd…" also sits at the sidebar's foot; the
  two coexist.

Unread and notifications are task 7. Scenes: `iphone-sidebar`,
`parity-sidebar-marks`, `parity-sidebar-active-empty`.

## Related code

- `cmd/ox/web/src/App.tsx`: builds `sections`, `sessions`, and `notice` and
  passes them to `DesktopLayout` and `PhoneLayout`; renders the store's open
  dialog, including the `rename` `Prompt`.
- `cmd/ox/web/src/DesktopLayout.tsx`: the sidebar `<aside>` holds the header,
  the scrolling `<nav>` (`flex: 1`), then `notice`.
- `cmd/ox/web/src/PhoneLayout.tsx`: the sidebar level holds the header,
  `notice`, then `failure` or the `<nav>`. `.level` already pads the bottom
  safe-area inset.
- `cmd/ox/web/src/ConnectionNotice.tsx` and `.module.css`: the notice's
  top hairline on the desktop faces the list above it.
- `cmd/ox/web/src/Dialog.tsx`: `Prompt` takes `title`, `field` (label and
  placeholder), a required `value` and `maxLength`, `action`, `accepts`,
  `onSubmit`, `onClose`; the private `Modal` already shows an optional
  `message` and wires `aria-describedby` to it.
- `cmd/ox/web/src/store.ts`: `Dialog`, `showDialog`, `closeDialog`,
  `setSection`; `reduce` already appends a workspace on `workspace/created`.
- `cmd/ox/web/src/calls.ts`: `failed(title)` and `removeWorkspace`, the pattern
  for the new call.
- `cmd/ox/web/src/protocol.ts`: `Methods`.
- `cmd/ox/web/src/sidebar.ts`: Active drops a workspace with nothing listed,
  and Archived lists only archived families, so a new workspace shows only
  under Workspaces.
- [protocol](../../docs/dev/protocol.md#workspacecreate): `workspace/create`
  takes `path`, returns `workspace_id`, and broadcasts `workspace/created`
  before replying (`internal/server/methods.go` `createWorkspace`), so the
  reply's callbacks see the new workspace in the listing. A relative path
  returns `-32602` `path must be an absolute directory path`.
- `scripts/screenshots.py`: `Fixture` answers no `workspace/create`;
  `self.workspaces` is built once in `__init__`, and `reset()` must undo every
  change a capture made.
- `cmd/ox/web/tests/sidebar.spec.ts`: "with no workspaces" serves an empty
  scene; `recorded`, `section`, `button`, `nav`; the rename test's
  `oxd.stop()` failure pattern.
- `cmd/ox/web/tests/connection.spec.ts`: the reconnecting notice is the
  `status` reading "Reconnecting to oxd…" after `oxd.stop()`.

## Decisions

**The sidebar's foot.** Both layouts take a `footer` slot, rendered after
everything else in the sidebar: on the desktop after `notice`, on the phone
after `failure` or the `<nav>`. While reconnecting, the notice takes its row
above the footer and the list gives up the height, so Add Workspace never
moves. The footer shows in every section and link state. `App` fills it:

```tsx
const footer = (
  <IconButton icon={FolderPlus} label="Add Workspace" onClick={() => store.showDialog({ kind: "add" })} />
);
```

Settings (milestone 6) later joins the desktop footer.

**One icon.** Lucide's `FolderPlus` in both layouts, as in the phone
references. The desktop references draw a bare plus; a separate icon per layout
would be a special case for a reference, and the folder says what the button
adds.

**The dialog.** `Dialog` gains `{ readonly kind: "add" }`, rendered by `App`:

```tsx
<Prompt
  title="Add Workspace"
  message="Enter the folder’s path on the Mac running Ox."
  field="Absolute path on Mac"
  verbatim
  action="Add"
  accepts={(path) => path.startsWith("/")}
  onSubmit={addWorkspace}
  onClose={store.closeDialog}
/>
```

`Prompt` changes:

- `message?: string`, passed to `Modal`.
- `value` optional, defaulting to `""`; `maxLength` optional.
- `verbatim?: boolean`: the field takes text exactly as typed, with
  `autoCapitalize="none"`, `autoCorrect="off"`, and `spellCheck={false}`. A path
  is case-sensitive and its segments are not words. Rename's Title keeps the
  defaults.

**The call.** `calls.ts`:

```ts
// addWorkspace sends the path as typed. The workspace reaches the listing
// through workspace/created, and the sidebar turns to Workspaces, the one
// section that lists a workspace with no sessions.
export function addWorkspace(path: string) {
  call("workspace/create", { path }).then(() => store.setSection("workspaces"), failed("Can’t Add Workspace"));
}
```

`Methods` gains `"workspace/create": [{ path: string }, { workspace_id: string }]`.
An already registered path gets its existing ID and no notification; the
workspace is already listed.

**The stand-in.** `Fixture.__init__` collects the scene's workspaces into
`self.declared`, and `reset()` sets `self.workspaces = list(self.declared)`, so
a capture's added workspaces are undone. `answer` adds:

```python
case "workspace/create":
    path = params.get("path", "")
    if not path.startswith("/"):
        raise StandInError(-32602, "path must be an absolute directory path")
    name = os.path.basename(path.rstrip("/"))
    self.workspaces.append(dict(name=name, path=path, ago=0, sessions=[]))
    self.notify("workspace/created", dict(workspace_id=f"ws-{name}", path=path, created_at=stamp(self.now, 0)))
    return dict(workspace_id=f"ws-{name}")
```

The stand-in's paths are synthetic, so it does not check the disk.

## Check your assumptions

1. **Adding a workspace turns the sidebar to Workspaces.**
   - **Plan:** Adding a workspace from Active or Archived switches the sidebar
     to Workspaces once Ox accepts the folder, so the user sees the new
     workspace at once.
   - **Alternative:** The sidebar stays where it was. From Active or Archived
     nothing visibly changes, since neither lists a workspace with no sessions,
     and the user must switch to Workspaces to see that it worked.
   - **Answered:** as planned. Once Ox accepts the folder, the sidebar switches
     to Workspaces.

## Test plan

- `cmd/ox/web/tests/sidebar.spec.ts`, "with no workspaces", new test "Add
  Workspace adds the folder at an absolute path". No existing test opens Add
  Workspace or calls `workspace/create`; this describe's empty scene shows the
  new workspace as the only group. It runs in both projects:
  - From Active, `button(page, "Add Workspace")` opens the `dialog` named "Add
    Workspace", described "Enter the folder’s path on the Mac running Ox.", with
    the empty textbox "Absolute path on Mac" focused and Add (exact) disabled.
  - For `~/Developer/harbor` and `Developer/harbor`, Add stays disabled and
    Enter leaves the dialog open.
  - `/Users/sam/Developer/harbor` then Enter closes the dialog; Workspaces is
    checked; `nav(page).getByRole("heading")` reads `["harbor"]`; `recorded`
    `workspace/create` params equal `[{ path: "/Users/sam/Developer/harbor" }]`.
  - After `oxd.stop()`, the `status` reads "Reconnecting to oxd…", and on the
    desktop both it and the Add Workspace button are inside the `complementary`
    landmark "Sidebar". Clicking Add Workspace, whose actionability check fails
    if the notice covers it, filling `/Users/sam/Developer/cove`, and clicking
    Add shows the `alertdialog` "Can’t Add Workspace" with OK focused; OK
    closes it.
- The rename test keeps passing on the changed `Prompt`.
- `verbatim` is checked by typing a path into the field in Safari in the iOS
  Simulator during the visual check.

## Implementation plan

1. `scripts/screenshots.py`: `self.declared` and `reset()`, and the
   `workspace/create` case.
2. `cmd/ox/web/src/protocol.ts`: `workspace/create` in `Methods`.
3. `cmd/ox/web/src/store.ts`: the `add` kind in `Dialog`.
4. `cmd/ox/web/src/calls.ts`: `addWorkspace`.
5. `cmd/ox/web/src/Dialog.tsx`: `Prompt`'s `message`, optional `value` and
   `maxLength`, and `verbatim`; update its comment.
6. `cmd/ox/web/src/DesktopLayout.tsx` and `.module.css`: the `footer` prop,
   rendered after `notice` in a `sidebarFooter` row (`flex: none`, items
   centered, spacing from the tokens); update the component comment.
7. `cmd/ox/web/src/PhoneLayout.tsx` and `.module.css`: the `footer` prop,
   rendered last in the sidebar level in a `footer` row padded inline like
   `.header`; update the component comment.
8. `cmd/ox/web/src/App.tsx`: the footer and the `add` dialog.
9. `cmd/ox/web/tests/sidebar.spec.ts`: the new test.

## Documentation updates

- `docs/dev/documentation.md`: add `workspace/create` to the stand-in's
  methods.
- `docs/dev/architecture.md`: the `calls.ts` row reads "adding and removing
  workspaces" in place of "removing workspaces".
