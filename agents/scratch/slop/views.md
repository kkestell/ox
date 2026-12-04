# Slop hunt: `apple/Sources/Ox`

Area read in full: all 20 Swift files in `apple/Sources/Ox` (3,986 lines), plus the
OxKit declarations they read (`Store`, `Link`, `SettingMenu`, `Chat`, `Attachment`,
`Sidebar`) and the Mac UI tests that drive these views (`apple/macOS/Tests/*.swift`)
to judge the one test finding. No code changed. 20 findings, ~128 removable lines.

---

## SLOP-VW-1 — Dead code

`apple/Sources/Ox/TranscriptView.swift:514-523` (call site `:500`)

`ToolView.setExpanded` is optional and both `expanded` and `setExpanded` have
defaults, so the type carries a shape (a tool row that ignores expansion) that the
only caller never asks for. The doc comment promises it: "A shell call's row, given
setExpanded, opens on a click".

```swift
struct ToolView: View {
    let tool: Tool
    let awaiting: Set<String>
    var expanded = false
    var setExpanded: ((Bool) -> Void)? = nil

    var body: some View {
        if let shell = tool.shell, let setExpanded {
```

Proof that one caller passes both:

```
$ rg -n "ToolView\(" apple --glob '*.swift'
apple/Sources/Ox/TranscriptView.swift:500:                    ToolView(tool: tool, awaiting: awaiting, expanded: expanded, setExpanded: setExpanded)
apple/Sources/Ox/TranscriptView.swift:514:struct ToolView: View {
```

**Removable:** ~5 lines (`let expanded`, `let setExpanded: (Bool) -> Void`, and
`let setExpanded` drops out of the `if`), and it removes the optional.

---

## SLOP-VW-2 — Duplication

`apple/Sources/Ox/SidebarView.swift:226-246`

`ActionButton` writes out the memberwise initializer Swift synthesizes for its four
`let` properties, then declares it, which suppresses the synthesized one. Every call
site already uses the synthesized order.

```swift
struct ActionButton<Target>: View {
    let title: String
    let target: Target?
    let can: @MainActor (Target) -> Bool
    let act: @MainActor (Target) -> Void

    init(
        _ title: String, on target: Target?, can: @escaping @MainActor (Target) -> Bool,
        act: @escaping @MainActor (Target) -> Void
    ) {
        self.title = title
        self.target = target
        self.can = can
        self.act = act
    }
```

```
$ rg -n "ActionButton\(" apple/Sources/Ox
apple/Sources/Ox/SidebarView.swift:209:            ActionButton("Unpin", on: session, can: store.canPin, act: store.unpin)
apple/Sources/Ox/SidebarView.swift:211:            ActionButton("Pin", on: session, can: store.canPin, act: store.pin)
apple/Sources/Ox/SidebarView.swift:214:            ActionButton("Unarchive", on: session, can: store.canUnarchive, act: store.unarchive)
apple/Sources/Ox/SidebarView.swift:216:            ActionButton("Archive", on: session, can: store.canArchive, act: store.archive)
apple/Sources/Ox/SidebarView.swift:220:        ActionButton("Delete…", on: session, can: store.canDestroy, act: store.askToDestroy)
apple/Sources/Ox/Commands.swift:23:            ActionButton("Send", on: id, can: store.canSend, act: store.send)
apple/Sources/Ox/Commands.swift:25:            ActionButton("Stop", on: id, can: store.canStop, act: store.interrupt)
apple/Sources/Ox/Commands.swift:33:            ActionButton("Allow", on: front, can: { store.canAllow($0.0, $0.1) }, act: { store.allow($0.0, $0.1) })
apple/Sources/Ox/Commands.swift:35:            ActionButton("Deny", on: front, can: { store.canAnswer($0.0, $0.1) }, act: { store.deny($0.0, $0.1) })
```

**Removable:** ~10 lines.

---

## SLOP-VW-3 — Duplication

`apple/Sources/Ox/ImageViews.swift:48-79` and `:141-176`

`Thumbnail` and `LoadedImage` each implement the same four-step image rule: show the
cache on the first pass, decode off the main actor in a `.task` keyed by a string of
id and size, keep the result in `@State`, and fall back to a spinner or placeholder.
Only the pixel-count function and the fit differ.

`Thumbnail`:

```swift
    @State private var shown: DisplayImage?
    ...
            if let shown = shown ?? cachedImage(key) {
                shown.image.resizable().scaledToFill()
            } else {
                Color.secondary
            }
        ...
        .task(id: key) {
            let pixels = side * scale
            shown = await displayImage(attachment.data, key: key) {
                pixels * $0.longer / max(1, min($0.width, $0.height))
            }
        }
    }

    private var key: String { "\(attachment.id) fill \(side)@\(scale)" }
```

`LoadedImage`:

```swift
    @State private var shown: DisplayImage?
    ...
            if let shown = shown ?? cachedImage(key) {
                let size = fitted(shown.size, in: Self.bound)
                shown.image
                    .resizable()
                    .frame(width: size.width, height: size.height)
            } else if failed {
                ...
            } else {
                ProgressView().controlSize(.small).frame(width: 56, height: 56)
            }
        ...
        .task(id: key) {
            let (scale, bound) = (scale, Self.bound)
            shown = await displayImage(data, key: key) { fitted($0, in: bound).longer * scale }
            failed = shown == nil
        }
    }

    private var key: String { "\(id) fit \(Self.bound)@\(scale)" }
```

The `56` spinner frame is also written twice (`:129` and `:163`).

**Removable:** ~18 lines net (one decode-and-show view with the fit as a closure),
and the two keys stay one rule.

---

## SLOP-VW-4 — Duplication

`apple/Sources/Ox/ApprovalsView.swift:101-111` and `:162-168`

"Copy the approval's draft, change one field, write it back" is written twice, once
inline in the permission card and once as `QuestionFormView.change`. Both call the
same two store methods in the same order.

Permission card:

```swift
            text: Binding(
                get: { draft.reply },
                set: { reply in
                    var next = draft
                    next.reply = reply
                    store.setDraft(session, approval, next)
                })
```

Question form:

```swift
    private func change(_ edit: (inout FormDraft) -> Void) {
        var next = store.draft(session, approval)
        edit(&next.form)
        store.setDraft(session, approval, next)
    }
```

The form already has `change`; the card's setter is the same rule without it.

**Removable:** ~5 lines, plus the second copy of the write-back order.

---

## SLOP-VW-5 — Duplication

`apple/Sources/Ox/ComposerView.swift:203-212` and `:403-414`

The new-session draft is edited by "read `store.newSession?.form`, mutate it, hand it
back with `editNewSession`" in two places: the generic `newSessionBinding`, and the
model picker's own binding, which repeats that scaffolding around `form.choose`.

```swift
    private var model: Binding<ModelChoice> {
        Binding(
            get: { ModelChoice(harness: draft.form.harness, model: draft.form.model) },
            set: { choice in
                guard var form = store.newSession?.form else { return }
                form.choose(harness: choice.harness, model: choice.model, in: catalog)
                store.editNewSession(form)
            })
    }
```

```swift
@MainActor
func newSessionBinding<Value>(
    _ store: Store, _ draft: NewSession, _ field: WritableKeyPath<NewSessionForm, Value>
) -> Binding<Value> {
    Binding(
        get: { draft.form[keyPath: field] },
        set: { value in
            guard var form = store.newSession?.form else { return }
            form[keyPath: field] = value
            store.editNewSession(form)
        })
}
```

**Removable:** ~7 lines (one `newSessionBinding`-style helper taking an edit closure).

---

## SLOP-VW-6 — Duplication

`apple/Sources/Ox/TranscriptView.swift:456, 619, 624, 683`

The session-message header is copy-pasted three times as a one-line string
interpolation with the same font and color, plus a fourth copy for the recipient.
A change to how a "From"/"To" label reads has to be made in each.

```
$ rg -n 'font\(\.callout\.weight\(\.semibold\)\)\.foregroundStyle\(\.secondary\)' apple/Sources/Ox
apple/Sources/Ox/TranscriptView.swift:456:                    Text("From \(header)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
apple/Sources/Ox/TranscriptView.swift:619:                    Text("From \(report.fromLabel)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
apple/Sources/Ox/TranscriptView.swift:624:                    Text("From \(from)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
apple/Sources/Ox/TranscriptView.swift:683:                    .font(.callout.weight(.semibold)).foregroundStyle(.secondary)
```

```
$ rg -n 'Text\("From ' apple/Sources/Ox
apple/Sources/Ox/TranscriptView.swift:456:                    Text("From \(header)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
apple/Sources/Ox/TranscriptView.swift:619:                    Text("From \(report.fromLabel)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
apple/Sources/Ox/TranscriptView.swift:624:                    Text("From \(from)").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
```

**Removable:** ~6 lines (one `FromLabel(preposition:text:)` view).

---

## SLOP-VW-7 — Duplication

`apple/Sources/Ox/SidebarView.swift:175-178` and `apple/Sources/Ox/SettingsView.swift:27-29`

"oxd's link is up" is decided twice, in inverse forms, in two files. One of them
reads as a negation of the other.

```swift
    private var isReconnecting: Bool {
        if case .up = store.link { return false }
        return true
    }
```

```swift
    private var isUp: Bool {
        if case .up = store.link { true } else { false }
    }
```

Neither is the Store's; `Store.link` is the only source, and each view re-decides it:

```
$ rg -n "case \.up" apple/Sources/Ox
apple/Sources/Ox/ComposerView.swift:162:        case .up: highlighted = max(current - 1, 0)
apple/Sources/Ox/SettingsView.swift:28:        if case .up = store.link { true } else { false }
apple/Sources/Ox/SidebarView.swift:176:        if case .up = store.link { return false }
```

**Removable:** ~4 lines (one `Store.isUp` or `Link.isUp` read by both).

---

## SLOP-VW-8 — Duplication

`apple/Sources/Ox/SidebarView.swift:63-72` and `apple/Sources/Ox/TranscriptView.swift:151-157`

The "no listing yet" placeholder is written twice: a down link with an error becomes
a `ContentUnavailableView` with the same symbol and the same `description:`, and a
down link without one becomes a `ProgressView`. The two copies even name the same
server differently (see SLOP-VW-9).

Sidebar (iPhone only):

```swift
        .overlay {
            if store.listing == nil {
                if case .down(let error?) = store.link {
                    ContentUnavailableView(
                        "Can’t Connect to Mac", systemImage: "bolt.horizontal.circle", description: Text(error))
                } else {
                    ProgressView()
                }
            }
        }
```

Detail:

```swift
        if store.listing == nil {
            if case .down(let error?) = store.link {
                ContentUnavailableView(
                    "Can’t Connect to oxd", systemImage: "bolt.horizontal.circle", description: Text(error))
            } else {
                ProgressView()
            }
```

**Removable:** ~8 lines (one `NotConnectedView(title:)`).

---

## SLOP-VW-9 — Inconsistent names

`apple/Sources/Ox/SidebarView.swift:67` vs `apple/Sources/Ox/TranscriptView.swift:154`

The same no-connection state is titled "Can’t Connect to Mac" in the iPhone sidebar
and "Can’t Connect to oxd" in the detail beside it. On the iPhone nothing else the
user sees is called oxd: connecting is "Connect to Mac" (`iOSApp.swift:21`), the
address is "the Mac running Ox on your Tailscale network" (`iOSApp.swift:23`).

```
$ rg -n "Can’t Connect" apple/Sources/Ox
apple/Sources/Ox/SidebarView.swift:67:                        "Can’t Connect to Mac", systemImage: "bolt.horizontal.circle", description: Text(error))
apple/Sources/Ox/TranscriptView.swift:154:                    "Can’t Connect to oxd", systemImage: "bolt.horizontal.circle", description: Text(error))
```

The `ReconnectingLabel` string has the same problem on iPhone: "Reconnecting to oxd…"
(`SidebarView.swift:169`), shown in the iPhone's bottom bar (`:82`) and over the
detail (`TranscriptView.swift:88`).

**Removable:** 0; one name for one thing.

---

## SLOP-VW-10 — Duplication

`apple/Sources/Ox/SettingsView.swift:31-52` and `:73-94`

Both Settings tabs open with the same four-step scaffolding over their own store
value: not connected, no reply yet, refused, value.

iPhone tab:

```swift
        if !isUp {
            Note("Not connected to oxd.")
        } else {
            switch store.iphone {
            case nil:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            case .failed(let message):
                Note(verbatim: message)
```

OpenRouter tab:

```swift
            if !isUp {
                Note("Not connected to oxd.")
            } else {
                switch store.openRouterKey {
                case nil:
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                case .failed(let message):
                    Note(verbatim: message)
```

**Removable:** ~10 lines net (one `LoadedSection` view over `Loaded<Value>?` and the
link state).

---

## SLOP-VW-11 — Defensive code

`apple/Sources/Ox/ContentView.swift:60-65`

The failure alert takes an empty-string title as a fallback while its `isPresented`
binding is true exactly when `store.failure != nil`. The nil case is handled twice:
once by `?? ""` for the title, once by the binding.

```swift
            .alert(
                store.failure ?? "",
                isPresented: Binding(get: { store.failure != nil }, set: { if !$0 { store.dismissFailure() } })
            ) {
```

`confirmationTitle` (`:139-150`) ends the same way, with `case nil: ""`.

**Removable:** ~2 lines, with the title driven by the value itself.

---

## SLOP-VW-12 — Defensive code

`apple/Sources/Ox/FilesView.swift:31-35`

The List's selection setter ignores `nil`, which the comment says cannot happen
("Only Back closes it"), so either the branch is dead or the List's selection and
`store.openFile` can disagree.

```swift
    // selection is the file shown. Only Back closes it, so clicking outside
    // the rows leaves it shown.
    private var selection: Binding<String?> {
        Binding(get: { store.openFile }, set: { if let path = $0 { store.showFile(path) } })
```

**Removable:** ~2 lines, by not letting the List set the value at all.

---

## SLOP-VW-13 — Duplication

`apple/Sources/Ox/ComposerView.swift:62` and `:160`

The skill menu's highlighted row is clamped to the list twice: when it is handed to
the menu, and when a key moves it.

```swift
                        SkillMenu(skills: skills, highlighted: min(highlighted, skills.count - 1)) {
```
```swift
        let current = min(highlighted, skills.count - 1)
```

```
$ rg -n "min\(highlighted" apple/Sources/Ox
apple/Sources/Ox/ComposerView.swift:62:                        SkillMenu(skills: skills, highlighted: min(highlighted, skills.count - 1)) {
apple/Sources/Ox/ComposerView.swift:160:        let current = min(highlighted, skills.count - 1)
```

**Removable:** ~2 lines (one clamped `highlighted`).

---

## SLOP-VW-14 — Over-engineering

`apple/Sources/Ox/ApprovalsView.swift:317-330`

`replyFieldStyle` is a private extension with exactly one user, twelve lines for a
modifier chain that its caller could write.

```
$ rg -n "replyFieldStyle" apple --glob '*.swift'
apple/Sources/Ox/ApprovalsView.swift:112:        .replyFieldStyle()
apple/Sources/Ox/ApprovalsView.swift:318:    // replyFieldStyle draws a one-line reply field as the platform draws a
apple/Sources/Ox/ApprovalsView.swift:320:    @ViewBuilder func replyFieldStyle() -> some View {
```

**Removable:** ~12 lines.

---

## SLOP-VW-15 — Narrating comment

`apple/Sources/Ox/ImageViews.swift:137-140` and `:175`

The comment states a measurement the code states, so the two can disagree:

```swift
// LoadedImage is a stored image fitted to 240 by 160 points, never enlarged.
...
    private static let bound = CGSize(width: 240, height: 160)
```

**Removable:** 1 line (the numbers).

---

## SLOP-VW-16 — Hollow test

`apple/macOS/Tests/ApprovalTests.swift:13-33`

`testAllowRunsTheCall` skips itself before it does anything, so its seventeen lines
of assertions never run; the permission card, its Allow button, and the opened shell
row have no test that the allow path runs.

```swift
    func testAllowRunsTheCall() throws {
        throw XCTSkip("the opened call's output text starts with its exit code, which the output query misses")
        try launchWaiting()
        let card = app.element("permission-request")
        ...
        XCTAssertEqual(app.action.label, "Stop")
        app.buttons["Allow"].click()
```

```
$ rg -n "XCTSkip" apple --glob '*.swift'
apple/macOS/Tests/OxUITestCase.swift:15:            throw XCTSkip("Claude Code isn't installed")
apple/macOS/Tests/ApprovalTests.swift:14:        throw XCTSkip("the opened call's output text starts with its exit code, which the output query misses")
```

The one it names is a query on the row's text, which `testDenyStopsTheCall` and
`testCommandReturnAllows` avoid by asserting on card presence and `"Finished:"`. This
is the test for this area's `PermissionCardView` and `ToolView`.

**Removable:** 0 removable until fixed; 18 lines that today prove nothing.

---

## SLOP-VW-17 — Inconsistent names

`apple/Sources/Ox/ApprovalsView.swift:8`, `apple/Sources/Ox/TranscriptView.swift:146, 286, 642`, `apple/Sources/Ox/ComposerView.swift:313`

"Pending" names four different things in one flow: a waiting approval (`PendingView`),
the user's prompt on its way (`TranscriptView.pending`), a queued input row
(`QueuedView`'s `row-pending`), and a setting change in flight (`SettingsLabel.pending`).
The approval is also called "awaiting" and "approval" in the same file that calls it
"pending".

```swift
// PendingView is the session's oldest waiting approval, on a card in the
struct PendingView: View {
```
```swift
    private var pending: Outgoing? { session.flatMap { store.chat($0.id).outgoing } }
    private var awaiting: Set<String> { session.map { store.awaiting($0.id) } ?? [] }
```
```swift
        .accessibilityIdentifier("row-pending")
```

```
$ rg -n "PendingView|row-pending|var pending" apple/Sources/Ox
apple/Sources/Ox/ApprovalsView.swift:4:// PendingView is the session's oldest waiting approval, on a card in the
apple/Sources/Ox/ApprovalsView.swift:8:struct PendingView: View {
apple/Sources/Ox/ComposerView.swift:93:                PendingView(store: store, session: session, approval: approval)
apple/Sources/Ox/TranscriptView.swift:146:    private var pending: Outgoing? { session.flatMap { store.chat($0.id).outgoing } }
apple/Sources/Ox/TranscriptView.swift:286:    let pending: Outgoing?
apple/Sources/Ox/TranscriptView.swift:642:        .accessibilityIdentifier("row-pending")
```

**Removable:** 0; one word per concept.

---

## SLOP-VW-18 — Duplication

`apple/Sources/Ox/SidebarView.swift:94, 105, 117`

"Whether a sidebar group is open" is the same negative lookup three times in one
file: for the heading, for the animation's direction, and for a workspace's rows.

```swift
        let open = !store.collapsed.contains(key)          // group
        let closing = !store.collapsed.contains(key)       // toggle
        let open = !store.collapsed.contains(key)          // workspaceGroup
```

```
$ rg -n "collapsed.contains" apple/Sources/Ox
apple/Sources/Ox/SidebarView.swift:94:        let open = !store.collapsed.contains(key)
apple/Sources/Ox/SidebarView.swift:105:        let closing = !store.collapsed.contains(key)
apple/Sources/Ox/SidebarView.swift:117:        let open = !store.collapsed.contains(key)
```

**Removable:** ~3 lines (one `open` read per key).

---

## SLOP-VW-19 — Dead code

`apple/Sources/Ox/iOSApp.swift:110-115`

The Connect button's action cannot reach its `guard`: the button is disabled whenever
`endpoint` is nil, so the two checks are the same check.

```swift
                    Button("Connect") {
                        guard let endpoint else { return }
                        save(endpoint)
                        dismiss()
                    }
                    .disabled(endpoint == nil)
```

**Removable:** ~1 line.

---

## SLOP-VW-20 — Defensive code

`apple/Sources/Ox/TranscriptView.swift:735, 742`

`BubbleLayout` is constructed in one place (`MessageBubble.body`, `:717`) with
exactly one child, yet both layout methods guard for an empty subview list.

```swift
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let subview = subviews.first else { return .zero }
```
```swift
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let subview = subviews.first else { return }
```

```
$ rg -n "BubbleLayout\(" apple/Sources/Ox
apple/Sources/Ox/TranscriptView.swift:717:        BubbleLayout(fraction: fraction, edge: edge) {
```

**Removable:** ~2 lines (`subviews[0]` for a layout whose comment already says
"places its one subview").

---

## Not findings (checked, rejected)

- Framework-required members are not counted: every `App.body`, `View.body`,
  `Commands.body`, `Layout` and `Representable` witness, `@main`, `Coordinator`, and
  delegate method. `apple/Sources/Ox` has no `#Preview` at all.
- `HarnessIcon`'s `default: EmptyView()` (`HarnessIcon.swift:22`) is reached by any
  harness Ox gains; `internal/fake` is a real harness name in oxd.
- `ToolView` being used from one place is not itself slop; SLOP-VW-1 is its optional.
- `messageBubble`/`inputBubble` (`TranscriptView.swift:694-702`) is two wrappers over
  one modifier, but `inputBubble` is used twice and names the bubble's meaning.
- `StatusLine<Content>` (`ComposerView.swift:201`) has two users (`UsageLine` and
  `{}`), so its generic is the content it is given, not an option with one user.
- `Options.value(of:)` (`OxApp.swift:69`) has one flag as its user, but it is the
  only reader of `CommandLine.arguments`; inlining it would not remove a concept.
- `imageData(from:)` overloaded for `URL`s and for an `NSPasteboard`
  (`ImageInput.swift:109`, `PromptEditor.swift:142`) is one concept on two inputs.
- `Thumbnail`'s `shown ?? cachedImage(key)` is not defensive: the cache is what shows
  an image on the first pass, before the `.task` runs; SLOP-VW-3 is about the second
  copy of that rule.
- `AppNotifier.authorization`'s cached `Task` and its force unwrap
  (`Notifier.swift:36-50`) guard one `requestAuthorization` per launch, which the
  comment says macOS memoizes; it is one-shot state, not an impossible one.
- No unexported declaration in the area is dead. Every non-private type was checked
  against its uses in `apple/Sources/Ox`; the only unreachable members are
  SLOP-VW-1's optional and SLOP-VW-19's guard.
