# Menu commands and in-context notification permission in Ox.app

## Goal

Ox.app (`macos/`) offers its actions only as buttons. Add a menu bar that
reaches every action the app has, with keyboard shortcuts, each item enabled
by the rule its button uses. Also move the notification permission prompt from
launch to the first notice, so the user is asked when a session first needs
them. `oxd`, the protocol, and the web client do not change.

Base: the committed `macos/` tree of `2026-11-30-native.md`,
`-native-composer.md`, and `-native-approvals.md`.

## Related code

- `macos/Sources/Ox/OxApp.swift` — the `Window` scene; `.commands` attaches
  here. `ContentView` holds the `NavigationSplitView`.
- `macos/Sources/OxKit/Store.swift` — `canSend`, `canStop`, `canConfigure`,
  `canAnswer`, `waiting`, `settings`, `select`, `selection`, `listing`. These
  are the rules the buttons read.
- `macos/Sources/Ox/ComposerView.swift` — `SettingsMenus` builds the model,
  effort, and permission mode choices and their enabled state in the view
  (the effort menu needs two or more efforts; a current value the catalog no
  longer offers is added as a choice). `actionButton` is Send or Stop.
- `macos/Sources/Ox/ApprovalsView.swift` — `PermissionCardView` enables Allow
  with `canAnswer && !draft.replied` and Deny with `canAnswer`;
  `QuestionFormView`'s Decline sends `FormDraft.decline`.
- `macos/Sources/Ox/SidebarView.swift`, `OxKit/Sidebar.swift` — the session
  tree; `collapsed` is `@State` in `SidebarView`, so only the view knows which
  rows are visible.
- `macos/Sources/Ox/Notifier.swift` — `AppNotifier.attach` calls
  `requestAuthorization` at launch; `post` bounces the Dock icon, then adds
  the request.
- `macos/Tests/OxKitTests/StoreTests.swift`, `Support.swift` — Store tests over
  a socket pair with a recording `Notifier`.

## Decisions

- **Requirements.** None change. Touched: Allow and Deny, Questions from
  Claude, Stop, Only the user sends (a menu item sends only when the user
  chooses it), Actions show at once, Lost connection (items disable when the
  link is down, as the buttons do). Notifications are not a requirement.
- **Construction.** One place decides each action's availability and effect:
  `Store`. Menu items and buttons both read it.
  - Send and Stop: `canSend` and `canStop` already decide; the menu reads them.
  - Settings: `SettingMenu { field: model | effort | permissionMode, title,
    choices: [Option], current, pending: Bool, enabled: Bool }` and
    `Store.settingMenus(_ session) -> [SettingMenu]` move out of
    `SettingsMenus`, including the choice-injection and the
    "effort needs two choices" rule. `Field` makes the `SettingsPatch` for a
    chosen value. The composer's pickers and the Session menu's submenus both
    render these.
  - Approvals: `Store.front(_ session) -> Approval?`, the first of `waiting`
    (the top card). `Store.canAllow(session, approval)` (`canAnswer`, a
    permission card rather than a form, no reply typed) and
    `Store.canDeny(session, approval)` (`canAnswer`) with `allow` and `deny`
    that send `CardDraft.response` or, for a form, `FormDraft.decline`. The
    card's and form's buttons call the same methods. The menu acts on `front`.
  - Sidebar order: `collapsed` moves from `SidebarView` into `Store`
    (`toggleCollapsed`), the single source for which rows show.
    `sidebarOrder(listing, collapsed)` in `Sidebar.swift` lists the visible
    session IDs in the sidebar's order, built from `sidebarTree`.
    `Store.canSelectNext`/`canSelectPrevious` and `selectNext`/`selectPrevious`
    read it; a selection that is not visible (inside a collapsed parent, or
    none) moves to the first or last visible row. No wrap-around.
- **Ownership.** New state: `Store.collapsed: Set<String>`, owned by `Store`
  because the menu and the sidebar both need it; lost on quit, as today.
  `AppNotifier.waiting: Set<String>` (approval IDs whose notice awaits the
  authorization answer), owned by `AppNotifier` on the main actor; it exists so
  an approval answered before the user answers the prompt does not leave a
  notice behind. `withdraw` removes the ID; the post task checks it after the
  await.
- **Settling.** The authorization wait ends with the user's answer or a
  failure; either way each pending notice is posted or dropped. A failure logs
  to stderr as today.
- **Notification.** `AppNotifier.post` bounces the Dock icon while inactive
  (unchanged, regardless of authorization), then awaits `authorization`, a
  `Task<Bool, Never>` created at the first notice that calls
  `requestAuthorization([.alert, .sound])` once. Every later notice awaits the
  same task, which is already complete; macOS remembers the answer across
  launches, so the call returns at once when it was answered. Granted: add the
  request. Denied or failed: log, post nothing. `attach` no longer asks.
  `center.delegate` is still set in `attach`.
- **Trust boundaries.** None changed. Live checks dial only an isolated
  `oxd` under `.state/` with the fake harness, never
  `~/.local/state/ox/oxd.sock`.

## Check your assumptions

Layout and shortcuts, each with the app it copies. The user answers only the
ones to change.

1. **A Session menu between View and Window**, as Mail's Message menu and
   Messages' Conversation menu sit. Items, top to bottom:
   - **Plan:** Send (⇧⌘D, Mail's Message > Send; Return still sends in the
     box), Stop (⌘., Xcode's Product > Stop), a divider, Model, Effort, and
     Permission Mode as submenus whose current choice is checked (Finder's
     View > Sort By), a divider, Allow (⌘↩) and Deny (⌘D, the "Don't Save"
     key in macOS sheets), a divider, Previous Session (⇧⌘[) and Next Session
     (⇧⌘], Safari's and Messages' tab and conversation keys).
   - **Alternative:** Send on ⌘↩, which many chat apps use. It would sit beside
     Allow on ⌘↩, so Allow would need another key.
2. **Deny also declines a question form.** Allow is unavailable on a form,
   as its button is.
   - **Plan:** one Deny item covers both, so the menu stays short.
   - **Alternative:** a separate "Decline" item. It would add a menu row
     that is enabled only when Deny is not.
3. **Allow and Deny act on the top pending approval of the selected
   session.** The question form's Back, Next, and Submit stay in the form,
   where Return and Tab reach them; they are not in the menu.
   - **Alternative:** Submit, Next, and Back as menu items, which grow the
     menu for steps inside one card.
4. **Previous and Next Session follow the sidebar from top to bottom and stop
   at the ends**, skipping rows in collapsed groups.
   - **Alternative:** wrap from the last to the first, as Safari does with
     tabs.
5. **Toggle Sidebar is the standard ⌃⌘S**, supplied by SwiftUI's
   `SidebarCommands`, with no custom item. File, Edit, Window, and Help keep
   their standard contents; Ox adds no File items because it has no documents.
6. **Notification prompt at the first notice.** The first time an approval
   would notify, macOS asks; the notice posts once the user allows. The Dock
   bounce happens whatever the answer.
   - **Alternative:** ask at launch, as now, which asks before the user has
     seen why.

The shortcuts in 1 are copied from memory of the apps; the implementer checks
each against the app's own menu where it can (`Messages`, `Mail`, `Xcode`)
without screen capture, and reports any that differs, leaving the plan's
choice if it cannot check.

## Test plan

OxKit tests (`make mac-test`) in `StoreTests.swift`, or beside the
sidebar tests:

- `settingMenus`: choices, the injected unknown current value, effort disabled
  with fewer than two efforts, all disabled while a turn runs or a request is
  in flight, `pending` names the field in flight. Replaces nothing: the rules
  were untested in the view.
- `front`, `canAllow`, `canDeny`: first waiting approval; Allow unavailable
  with a typed reply and on a form; Deny sends the typed reply or the decline;
  nothing available while the answer is in flight or the link is down.
- `sidebarOrder`, `selectNext`/`selectPrevious`: workspace order, pinned and
  nested sessions, a collapsed group's children skipped, ends, no selection,
  a selection hidden by a collapse.
- Notification authorization is AppKit-only and is checked by hand (below);
  `Notifier` and the store's notice rules are unchanged.

Live and by hand, against an isolated `oxd` with the fake harness under
`.state/` (`make dev`'s socket), from the `make mac` build in `macos/build/`:

- `Ox --snapshot` of a session still renders the composer and a pending card
  after the refactor (`open -n -W macos/build/Ox.app --args --socket ABS
  --select ID --snapshot ABS.png`). A menu is not in the window, so no
  snapshot shows it.
- By the user: the menu items, shortcuts, enabled states, and the permission
  prompt appearing at the first approval and not at launch (the prompt shows only while
  macOS has no answer for the app). Not run by
  the agent: it needs the user's desktop and permission dialog.
- Skipped: `make test`, `make e2e`, `make live`; no Go or web code changes.

## Implementation plan

1. `OxKit/Sidebar.swift`, `Store.swift`: `collapsed`, `toggleCollapsed`,
   `sidebarOrder`, select next/previous. Tests.
2. `Store.swift`: `SettingMenu` and `settingMenus`; `front`, `canAllow`,
   `canDeny`, `allow`, `deny`. Tests.
3. `Ox/SidebarView.swift`: read `store.collapsed`. `Ox/ComposerView.swift`:
   `SettingsMenus` renders `store.settingMenus`. `Ox/ApprovalsView.swift`:
   buttons call the store methods.
4. `Ox/Commands.swift` (new): `OxCommands: Commands` with
   `CommandMenu("Session")` (items per assumption 1, `.keyboardShortcut`,
   `.disabled` from the store rules, `Picker` submenus for settings), acting on
   `store.selection`; `SidebarCommands()`. `OxApp.swift`:
   `.commands { OxCommands(store: store); SidebarCommands() }`.
5. `Ox/Notifier.swift`: remove the launch request; add `authorization` and
   `waiting`; `post` awaits then adds; `withdraw` clears `waiting`.
6. `docs/architecture.md` "macOS app": the menu commands and their single
   source in `Store`, the sidebar's collapsed set, the notifier's
   authorization at the first notice.
7. Live check above; hand-check list for the user.

## Requirement changes

None.

## Documentation updates

- `docs/architecture.md` ("macOS app"): the Session menu reads `Store`'s rules;
  `Store.collapsed`; the notification prompt at the first notice.
- `README.md`: only if its Ox.app description lists features; add the menu
  bar and keyboard shortcuts there, and no shortcut list.
