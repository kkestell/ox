# Session menus, with the shared menu and dialog

## Goal

Deliver task 4 of 8 of
[milestone 2](../../docs/dev/web-ui/milestones/2-sidebar.md), built on tasks 1–3
(commits b54bc37, e74b49f, 5fb970d): the shared menu and dialog components, and
the session menus of its "Menus and dialogs" section. Right-click and long press
on a session row open the same menu. A top-level session's menu offers Pin or
Unpin, Rename…, Archive or Unarchive, and Delete…; a child's offers Archive or
Unarchive and Delete…, with Unarchive disabled while the parent is archived.
Delete… is disabled for a session with children, and Archive while the session
or any session beneath it is working or waiting. Pin, Unpin, Archive, and
Unarchive act at once; Delete… confirms, and deleting the session open on the
desktop clears the selection. A failed action shows an alert with OK. Dialogs
are centered on the desktop; on the phone, confirmations rise from the bottom.
The milestone's "Decisions made during the build" settles the last three rules.

Rename…'s dialog, the archive-anyway confirmation, and Remove Workspace… are
task 5; Add Workspace is task 6; unread and notifications are task 7.

Scenes: `parity-menu-session`, `parity-menu-child`.

## Related code

- `cmd/ox/web/src/Row.tsx`, `Row.module.css`: the shared row. Its outer `div`
  holds the select button, whose `::after` covers the row, the optional family
  chevron, and the mark. The row's existing hover rule is left as it is.
- `cmd/ox/web/src/Sidebar.tsx`: memoized `SessionRow` renders `Row` with stable
  callbacks from `App`; `Sidebar` derives its groups with `useMemo`.
- `cmd/ox/web/src/sidebar.ts`: the sidebar's rules; `sidebar.test.ts` builds
  listings with `workspace`, `session`, and `child`.
- `cmd/ox/web/src/main.tsx`: holds the latest connection's `rpc` and makes every
  call to `oxd` today (`workspace/list`, `harness/list`, `session/get`). The
  architecture doc names it "the one caller of `oxd`".
- `cmd/ox/web/src/connection.ts`: `Rpc`, `RpcError` (oxd's refusal, with its
  message), and `Disconnected`.
- `cmd/ox/web/src/protocol.ts`: `Methods` lists the methods the client calls.
- `cmd/ox/web/src/store.ts`: `State` and its setters; `App` reads it through
  `useOx`.
- `cmd/ox/web/src/App.tsx`: the one component that reads the store, route, and
  layout; renders `Sidebar` and the layouts.
- `cmd/ox/web/src/navigation.ts`: `select(id)` replaces the history entry with
  the session's route; `route.ts` has `none` and `selectedSession`.
- `cmd/ox/web/src/Button.tsx`: the shared `Button`, one style.
- `cmd/ox/web/src/tokens.css`: `--color-popover`, `--color-destructive`,
  `--color-accent`, `--color-on-accent`, `--shadow-md`, `--shadow-lg`, radii,
  `--duration-medium`, `--easing`, and the phone overrides under
  `:root[data-layout="phone"]`.
- [protocol](../../docs/dev/protocol.md): `session/pin` and `session/unpin`
  (a child returns `-32000`), `session/archive` (a family member not `idle`,
  `background`, or `parked` returns `-32002` `session is busy`),
  `session/unarchive` (a child whose parent is archived returns `-32000`
  `parent session is archived`), `session/destroy` (a session with children
  returns `-32000` `session has child sessions`). Each announces its change
  before its response.
- `scripts/screenshots.py`: the stand-in `oxd`. `Fixture.answer` answers none
  of those methods; `reset()` rebuilds `self.live`, and `listing()` reads
  `pinned` and `archived` from the scene's specs.
- `scripts/webshot.mjs`: the `context-menu` step dispatches `contextmenu` on the
  named element, at client point (0, 0); `wait` waits for a named element.
- `docs/screenshots/parity-menu-session.json`: opens the menu of "Split the
  monorepo build", which is running and has children, and waits for menuitem
  "Delete…", which shows disabled.
- `cmd/ox/web/tests/sidebar.spec.ts`: the "families" scene holds every case the
  menus need: Root (running, with children), Port services (a child with a
  running child), Cache builds (an archived child of an unarchived parent),
  Shelved (an archived family) with Shelved kid, Resolvers (idle, no children),
  and Solo (idle, no children).
- `git show 0aadca7:cmd/ox/web/src/Sidebar.tsx` and `Dialogs.tsx`: the earlier
  client's long-press opener, session items, and `<dialog>` alerts, adapted
  below.

## Decisions

**Calls to `oxd` move to `calls.ts`.** The menus are the first calls a user's
action makes, from components `main.tsx` renders, so `main.tsx` can no longer be
the place calls live without a circular import. `calls.ts` takes over `rpc`,
`quiet`, `loadSelected`, and `onConnect`'s loads unchanged, and becomes the one
caller of `oxd`. `main.tsx` keeps only wiring:

```ts
connect({ onConnect: connected, onNotifications: store.apply, onLink: store.setLink });
subscribeRoute(routeChanged);
```

`calls.ts` exports `connected(rpc)`, `routeChanged()`, `sessionAction`, and
`deleteSession`. Its private `call` sends on the latest connection and rejects
with `Disconnected` before the first, which `quiet` drops for loads as the
current `rpc?.(…)` skips them.

**The rules.** `sidebar.ts` adds the session menu, which finds the session in
the listing so a menu follows changes while open and closes when its session
goes:

```ts
export type SessionAction = "pin" | "unpin" | "rename" | "archive" | "unarchive" | "delete";
export type SessionMenuItem = { action: SessionAction; disabled?: boolean };

// sessionMenu is id's session and its menu: a top-level session's Pin or
// Unpin and Rename…, then Archive or Unarchive, then Delete…. Archive is
// disabled while the session or any session beneath it is working or waiting,
// a child's Unarchive while its parent is archived, and Delete… while the
// session has children. It is absent while the listing does not hold id.
export function sessionMenu(
  listing: readonly Workspace[],
  id: string,
): { session: ListedSession; items: SessionMenuItem[] } | undefined;
```

Working or waiting is `running` or `requires_action`: the states `oxd`'s
`session/archive` refuses that the listing shows. Archived sessions count among
those beneath a session and among its children, as `session/archive` and
`session/destroy` count them.

**Rename… until task 5.** Rename… shows in its place in a top-level session's
menu, disabled, since nothing it would open exists yet. `sessionMenu` keeps the
milestone's rule (Rename… is a plain item); `Sidebar` gives the `rename` item no
action, which `Menu` shows disabled, and `onAction` takes
`Exclude<SessionAction, "rename">`. Task 5 removes that one exclusion and wires
the dialog. The task's visual check accepts Rename… dimmed where the reference
shows it enabled.

**The trigger.** `menu.ts` exports `useMenuTrigger(onMenu?: (at: Point) =>
void)`, returning handlers for the element that owns a menu:

- `onContextMenu`: prevents the browser's menu and opens at the event's client
  point. Right-click, Control-click, the keyboard's menu key, and Android's long
  press all arrive here.
- `onPointerDown` with `pointerType === "touch"` starts a 500 ms timer that
  opens at the touch point; `onPointerMove` beyond 10 px, `onPointerUp`, and
  `onPointerCancel` (a scroll taking the touch) cancel it. iOS Safari fires no
  `contextmenu` on a long press, so this path serves it.
- `onClickCapture` swallows the click that ends a long press that opened the
  menu, so the row is neither selected nor toggled.

`Row` takes `onMenu?: (at: Point) => void` and spreads the handlers on its
outer `div`, so the whole row, chevron included, opens the menu. `Row.module.css`
sets `-webkit-touch-callout: none` and `user-select: none` on the row, so a
held touch neither selects the title nor raises iOS's callout.

**The menu.** `Menu.tsx` is the shared menu:

```ts
// MenuItem is a menu's item; one without onSelect is disabled.
export type MenuItem = { label: string; onSelect?: () => void };
export function Menu(props: { label: string; at: Point; items: readonly MenuItem[]; onClose: () => void });
```

It renders `<div popover="manual" role="menu" aria-label={label}>` with a
`<button role="menuitem">` per item, `disabled` when it has no `onSelect`. In a
layout effect it calls `showPopover()`, measures itself, places itself at
`menuPosition(at, size, viewport)`, focuses the first enabled item, and
listens on `document` for a `pointerdown` outside it and for Escape, either of
which calls `onClose`. Choosing an item calls `onClose`, then `onSelect`. Its
cleanup returns focus to the element focused before it opened. ArrowDown and
ArrowUp move focus through the enabled items, wrapping; Home and End go to the
first and last.

A manual popover rather than `popover="auto"`: auto's light dismiss runs on the
`pointerup` that ends the long press that opened it, and would close the menu
as the finger lifts. The top layer frees it from the sidebar's scrolling and
from any ancestor's containing block.

`menu.ts`'s `menuPosition(at, size, viewport)` is pure: the menu opens below
and after the point, flips above or before it on an axis where it would leave
the viewport, and stays at least at 0 on each axis.

**The session menu's state.** `Sidebar` holds the open menu as React state,
`{ id: string; at: Point } | undefined`, set by a stable `openMenu(id, at)`
passed to each `SessionRow`, so opening a menu re-renders no row. It renders
`<Menu key={…each opening…} label={session.label} at={menu.at} items={…} />`
while `sessionMenu(listing, menu.id)` finds the session, labeling each action
from one map: Pin, Unpin, Rename…, Archive, Unarchive, Delete…. `Sidebar` takes
`onAction: (action: Exclude<SessionAction, "rename">, session: ListedSession)
=> void` from `App`, which passes `sessionAction`.

**Dialogs live in the store.** A failure can arrive after the component that
started the action has unmounted (the desktop sidebar hides, the layout
switches), so the open dialog is app state:

```ts
// Dialog is the modal dialog showing: the confirmation before deleting a
// session, or the alert for an action that failed.
export type Dialog =
  | { readonly kind: "delete"; readonly session_id: string; readonly label: string }
  | { readonly kind: "failed"; readonly title: string; readonly message: string };
```

`State` gains `dialog?: Dialog`; the store gains `showDialog(dialog)`, which
replaces any open dialog, and `closeDialog()`. `App` reads it and renders, after
its layout:

- `delete`: `<Confirmation title={`Delete “${label}”?`} message="You can’t undo
  this action." action="Delete" onConfirm={() => deleteSession(session_id)}
  onClose={store.closeDialog} />`
- `failed`: `<Alert title={title} message={message} onClose={store.closeDialog} />`

**The actions.** In `calls.ts`:

- `sessionAction(action, session)`: `delete` shows the `delete` dialog with the
  session's label; `pin`, `unpin`, `archive`, and `unarchive` call
  `session/pin`, `session/unpin`, `session/archive`, and `session/unarchive`
  with `{ session_id }` at once. The listing changes through the notifications
  `oxd` sends.
- `deleteSession(id)` calls `session/destroy`, and on success, while `id` is the
  selected session, selects none, so the desktop's detail reads "No Session
  Selected". On the phone the menu opens only from the sidebar, where nothing is
  selected.
- Any failure, an `RpcError`, `Disconnected`, or the relay's refusal, shows the
  `failed` dialog titled "Can’t Pin Session", "Can’t Unpin Session", "Can’t
  Archive Session", "Can’t Unarchive Session", or "Can’t Delete Session", with
  the error's message, as "Can’t Load Session" shows its message. Archive's
  refusal for a busy state the listing does not show, such as a configuration
  in progress, arrives this way.

`protocol.ts`'s `Methods` gains those five methods, each
`[{ session_id: string }, Empty]`. `navigation.ts`'s `select` takes `undefined`
to select none.

**The dialog components.** `Dialog.tsx` exports `Alert({ title, message,
onClose })`, with OK, and `Confirmation({ title, message, action, onConfirm,
onClose })`, with Cancel and a destructive button named `action`. Both render a
private modal: a `<dialog role="alertdialog">` labelled by its title and
described by its message, opened with `showModal()` in a layout effect, holding
a `<form method="dialog">` whose buttons carry `value`s. Its `close` event calls
`onConfirm` when `returnValue` is `"confirm"`, then `onClose`; Escape closes it
as a cancel. Cancel and OK take initial focus (`autoFocus`). The native dialog
traps focus, darkens the page behind it, and returns focus when it closes.

`Dialog.module.css` centers every dialog on the desktop. Under
`:root[data-layout="phone"]`, a confirmation sits at the bottom edge, full
width, above the safe-area inset, with its buttons stacked and the action above
Cancel, and rises into place with `@starting-style` over `--duration-medium`,
without motion under `prefers-reduced-motion`. A phone alert stays centered.

`Button.tsx` gains `variant?: "prominent" | "destructive"`: OK is prominent
(accent fill), Delete destructive (`--color-destructive` text). `tokens.css`
gains `--color-overlay` for the backdrop, `--dialog-width`, and
`--menu-min-width` with a phone value; the menu reads `--color-popover`,
`--shadow-md`, `--radius-md`, `--row-height`, and `--text-body`, so the phone's
menu takes the phone's larger rows and type. Menu items highlight under keyboard
focus (`:focus-visible`) and, where hover exists, under the pointer.

**The stand-in `oxd`.** `scripts/screenshots.py` answers the five methods with
the refusals the protocol names above, announcing each change before the reply
as `oxd` does. A session spec's `configuring: true` is a configuration in
progress, which the listing does not show; `session/archive` refuses a family
holding one with `-32002` `session is busy`, as it refuses a `running` or
`requires_action` member. `reset()` restores them: `self.live[sid]` gains `pinned` and
`archived` from the spec, `self.destroyed` starts empty, `listing()` reads the
flags from `live` and skips destroyed sessions, `session(params)` treats a
destroyed session as not found, and `configure` and `send` read `archived` from
`live`. Archive and unarchive act on the session and every listed session
beneath it, announcing each with `session/archived` or `session/unarchived`;
the stand-in runs no processes, so it sends no `parked` update.

## Check your assumptions

None.

## Test plan

- `src/sidebar.test.ts`, new test "lists a session's menu": `sessionMenu` gives
  an unpinned idle top-level session without children pin, rename, archive,
  delete, all enabled; a pinned one unpin first; one with a child (archived
  included) delete disabled; archive disabled for a running session, for one
  with a waiting grandchild, and for a child with a running child, and enabled
  for a family that is idle, background, or parked; an archived top-level
  session unarchive, enabled; a child archive and delete; an archived child
  unarchive, disabled under an archived parent and enabled under an unarchived
  one; and absent for an unlisted ID. No existing test calls `sessionMenu`,
  which is new.
- `src/menu.test.ts`, new, "places a menu at its point, flipped to stay on
  screen": `menuPosition` keeps a menu that fits at the point, flips it before
  the point when it would cross the right edge and above when it would cross
  the bottom, and holds it at 0 when it fits neither way. `menuPosition` is new.
- `tests/sidebar.spec.ts`: the "families" scene moves to a shared `families`
  constant, used by "families" and a new describe "session menus", and
  Resolvers gains `configuring: true`, which only `session/archive` reads. The
  existing `session/get` request wait becomes a `sent(page, method)` helper
  that returns the request's params. Each new test fails today, since no row
  has a menu:
  - "right-click and long press open the same menu": right-click Solo; the menu
    named Solo lists Pin, Rename…, Archive, Delete…, with Rename… disabled; Pin
    is focused, ArrowDown moves focus to Archive; Escape closes it. Right-click
    Root: Pin, Rename…, Archive, Delete…, with Rename…, Archive, and Delete…
    disabled. Open Root's family: Port services lists Archive and Delete…, both
    disabled; Cache builds lists Unarchive and Delete…, both enabled. In
    Archived, open Shelved's family: Shelved kid lists Unarchive, disabled, and
    Delete….
    Back in Workspaces, long-press Solo by dispatching a touch `pointerdown`,
    then `pointerup` and `click`: the same menu shows and stays open, and the
    URL names no session. Clicking the checked Workspaces radio closes it.
  - "Pin, Unpin, Archive, and Unarchive act at once": on Solo, Pin sends
    `session/pin` with Solo's ID and opens no dialog, and Solo's menu then
    offers Unpin, which sends `session/unpin`. Archive sends `session/archive`;
    Solo leaves basalt's rows and shows in Archived, where Unarchive sends
    `session/unarchive` and returns it to Workspaces.
  - "Delete… confirms before deleting": on Solo, Delete… opens the alertdialog
    "Delete “Solo”?" described "You can’t undo this action.", with Delete and
    Cancel. Cancel closes it with Solo listed, and Escape does too; no
    `session/destroy` was sent. Delete sends `session/destroy` with Solo's ID
    and Solo leaves the list. On the desktop, Solo is selected first, and after
    the delete the URL names no session and "No Session Selected" shows.
  - "a failed action shows an alert with OK": open Gateway's and Stitching's
    families; Archive on Resolvers, enabled though its configuration is in
    progress, sends `session/archive` and shows the alertdialog "Can’t Archive
    Session" described "session is busy"; OK closes it and Resolvers stays
    listed.
- `make compare ONLY="parity-menu-session parity-menu-child"` on both platforms
  runs both scenes to their capture.

## Implementation plan

1. `calls.ts`: move `rpc`, `quiet`, `loadSelected`, and `onConnect`'s loads
   from `main.tsx`; add `connected`, `routeChanged`, and the private `call`.
   Reduce `main.tsx` to `connect`, `subscribeRoute(routeChanged)`, and
   `createRoot`. Run the existing unit and Playwright tests before going on.
2. `protocol.ts`: the five methods. `navigation.ts`: `select(undefined)`
   selects none.
3. `sidebar.ts`: `SessionAction`, `SessionMenuItem`, `sessionMenu`, with its
   unit test.
4. `menu.ts`: `Point`, `menuPosition`, and `useMenuTrigger`, with
   `menu.test.ts`.
5. `Menu.tsx`, `Menu.module.css`; `Dialog.tsx`, `Dialog.module.css`;
   `Button.tsx` and `Button.module.css` variants; `tokens.css` tokens.
6. `Row.tsx`, `Row.module.css`: `onMenu` and the touch rules.
7. `store.ts`: `Dialog`, `dialog`, `showDialog`, `closeDialog`. `calls.ts`:
   `sessionAction` and `deleteSession`.
8. `Sidebar.tsx`: `openMenu`, the menu state, the labels, and `onAction`.
   `App.tsx`: pass `onAction={sessionAction}`; render the open dialog.
9. `scripts/screenshots.py`: the five methods, `configuring`, and the reset
   rules.
10. `tests/sidebar.spec.ts`: the shared scene, `sent`, and the new tests.
11. The visual check drives both menus, the confirmation, and the alert at
    desktop and phone widths, and in Safari in the iOS Simulator checks that a
    long press opens the menu without selecting the row, raising a callout, or
    closing as the finger lifts, and that the confirmation rises from the
    bottom.

## Documentation updates

- `docs/dev/architecture.md`, "Web client": the module table gives `main.tsx`
  connecting and rendering, adds `calls.ts` (every call to `oxd`: the loads it
  took from `main.tsx`, and the session actions, whose failures show in an
  alert) and `menu.ts` (a menu's right-click and long-press trigger, and its
  position), adds `Menu.tsx` and `Dialog.tsx` to the shared components, and
  adds each session's menu to `sidebar.ts`. "Across components" names
  `calls.ts` the one caller of `oxd`. The owners table adds the open dialog to
  the store and a `Sidebar` row for the open session menu, held as React state.
  A short "Menus and dialogs" subsection records the lasting choices: a menu is
  a manual popover in the top layer at its point, closed by a press outside it,
  Escape, or a choice, so the lift ending a long press leaves it open; a dialog
  is a native modal `<dialog>`; and the store holds the open dialog, so a
  failure outlives the component that started the action.
- `docs/dev/documentation.md`: the stand-in's method list adds `session/pin`,
  `session/unpin`, `session/archive`, `session/unarchive`, and
  `session/destroy`.
