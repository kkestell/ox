import OxKit
import SwiftUI
#if os(iOS)
import UIKit
#endif

// ComposerView is the box under the transcript: the prompt and its attached
// images over a row of the attach button, the settings menu, and one button
// that is Stop while the session works and the draft is blank, and Send
// otherwise. While the session works, the button's long-press menu also stops it, as
// Escape does while the prompt shows. A draft that is a slash token opens the
// skill menu above the box. While an approval waits, its card takes the
// prompt's place, the draft kept unseen, and the button is Stop. Compact, the
// box is one row, the prompt and the button, and a tap in the prompt calls
// expand.
struct ComposerView<Settings: View>: View {
    let store: Store
    let session: String
    var compact = false
    var expand: () -> Void = {}
    @ViewBuilder let settings: Settings
    // actionSize is the action button's diameter, which follows the text
    // size.
    @ScaledMetric private var actionSize = defaultActionSize
    // highlighted is the skill menu's highlighted row, the first again
    // whenever the draft changes.
    @State private var highlighted = 0
    // dismissed is the draft Escape closed the skill menu at; the menu stays
    // closed while the draft is unchanged.
    @State private var dismissed: String?
    // glass joins the skill menu's and the box's glass into one surface.
    @Namespace private var glass

    private var chat: Chat { store.chat(session) }

    private var draft: Binding<String> {
        Binding(get: { store.draft(session) }, set: { store.setDraft(session, $0) })
    }

    // menuSkills are the skills the skill menu shows, none while it is
    // closed.
    private var menuSkills: [Skill] {
        store.draft(session) == dismissed ? [] : store.offeredSkills(session)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = chat.error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("composer-error")
            }
            if chat.isLoadingImages {
                ProgressView("Loading images…")
                    .controlSize(.small)
            }
            // The menu and the box are one glass surface. The menu rises
            // out of the box's top edge as it opens and sinks back into it
            // as it closes.
            let skills = menuSkills
            GlassEffectContainer(spacing: 20) {
                VStack(spacing: 0) {
                    SkillMenu(skills: skills, highlighted: min(highlighted, max(skills.count - 1, 0))) {
                        store.chooseSkill(session, $0)
                    }
                    .accessibilityIdentifier("skill-menu")
                    .glassEffectUnion(id: "composer", namespace: glass)
                    box
                        .glassEffectUnion(id: "composer", namespace: glass)
                }
            }
            .animation(.smooth, value: skills)
            .animation(.smooth, value: store.front(session)?.id)
        }
        .onChange(of: store.draft(session)) { _, draft in
            highlighted = 0
            if draft != dismissed { dismissed = nil }
        }
        .frame(maxWidth: 800)
        .frame(maxWidth: .infinity)
        .padding([.horizontal, .top], 12)
    }

    // box is the glass box: the prompt, or a waiting approval's card, fills
    // its top, over a row of the attach button and the settings. The attach
    // button shows while images can attach. Compact, the row is gone and the
    // prompt leaves room for the action button, which keeps to the box's
    // bottom trailing corner, so it slides between the two layouts.
    // An archived session's box is dimmed and read-only, with Unarchive
    // over its prompt.
    private var box: some View {
        let approval = store.front(session)
        let archived = store.listing?.sessions[session]?.archived == true
        return VStack(alignment: .leading, spacing: 8) {
            Group {
                if let approval {
                    PendingView(store: store, session: session, approval: approval)
                } else {
                    prompt
                        .disabled(archived)
                        .opacity(archived ? 0.5 : 1)
                        .overlay {
                            if archived {
                                Button("Unarchive") { store.unarchive(session) }
                                    .buttonStyle(.glassProminent)
                                    .accessibilityIdentifier("unarchive")
                                    .disabled(!store.canUnarchive(session))
                            }
                        }
                }
            }
            .frame(minHeight: compact ? actionSize : nil)
            .padding(.trailing, compact ? actionSize + 12 : 0)
            if !compact {
                HStack(spacing: 12) {
                    if store.canAttach(session) {
                        AttachButton(beginAttachment: { store.beginAttachment(session) })
                            .accessibilityIdentifier("attach")
                            .font(.title3)
                            .foregroundStyle(.primary)
                    }
                    settings
                    Spacer(minLength: 0)
                }
                .frame(minHeight: actionSize)
                .disabled(archived)
                .opacity(archived ? 0.5 : 1)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            actionButton
                .frame(width: actionSize, height: actionSize)
                .disabled(archived)
                .opacity(archived ? 0.5 : 1)
        }
        .padding(boxPadding)
        // The row that comes and goes stays inside the glass as it fades.
        .clipShape(RoundedRectangle(cornerRadius: boxCornerRadius))
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: boxCornerRadius))
    }

    // prompt is the attached images over the editor.
    private var prompt: some View {
        VStack(spacing: 4) {
            if !chat.images.isEmpty {
                AttachmentsView(images: chat.images) { store.detach(session, $0) }
                    .padding(.top, 6)
            }
            editor
                .padding(.vertical, 4)
        }
    }

    // editor grows with its text from one line to eight. A hidden copy of the
    // text sets the height, and the editor fills it.
    private var editor: some View {
        let text = store.draft(session)
        return Text(text.isEmpty ? " " : text)
            .lineLimit(8)
#if os(iOS)
            .fixedSize(horizontal: false, vertical: true)
#endif
            .frame(maxWidth: .infinity, alignment: .leading)
            .hidden()
            .padding(.horizontal, 5)
            .overlay {
#if os(macOS)
                PromptEditor(text: draft, submit: { store.send(session) }, menuKey: menuKey,
                             beginAttachment: { store.beginAttachment(session) }, tapped: tapped)
#else
                PromptEditor(text: draft, stop: { store.interrupt(session) },
                             beginAttachment: { store.beginAttachment(session) }, tapped: tapped)
#endif
            }
    }

    private func tapped() {
        if compact { expand() }
    }

#if os(macOS)
    // menuKey moves the skill menu's highlight, chooses its highlighted
    // skill, or dismisses it. While the menu is closed, it takes Escape to
    // stop a working session, and no other key.
    private func menuKey(_ key: MenuKey) -> Bool {
        let skills = menuSkills
        guard !skills.isEmpty else {
            guard key == .dismiss, store.canStop(session) else { return false }
            store.interrupt(session)
            return true
        }
        let current = min(highlighted, skills.count - 1)
        switch key {
        case .up: highlighted = max(current - 1, 0)
        case .down: highlighted = min(current + 1, skills.count - 1)
        case .accept: store.chooseSkill(session, skills[current])
        case .dismiss: dismissed = store.draft(session)
        }
        return true
    }
#endif

    // actionButton is Stop while the session works and the draft is blank or
    // an approval waits, and Send otherwise: a white glyph in an accent circle. While the session
    // works, its long-press menu holds Stop.
    @ViewBuilder private var actionButton: some View {
        let stopping = store.isWorking(session) && (store.front(session) != nil || !store.sendable(session))
        Button {
            if stopping { store.interrupt(session) } else { store.send(session) }
        } label: {
            Image(systemName: stopping ? "stop.circle.fill" : "arrow.up.circle.fill")
                .resizable()
                .scaledToFit()
                .symbolRenderingMode(.palette)
                .foregroundStyle(.white, .tint)
        }
        .buttonStyle(.plain)
        .disabled(stopping ? !store.canStop(session) : !store.canSend(session))
        .accessibilityLabel(stopping ? "Stop" : "Send")
        .accessibilityIdentifier("composer-action")
        .contextMenu {
            if store.canStop(session) {
                Button("Stop", systemImage: "stop.circle") { store.interrupt(session) }
            }
        }
    }
}

// StatusLine is the line under the composer, outside the transcript, so the
// transcript fades under the composer and never shows behind the line. Its
// content sits at its trailing edge, and it keeps one line's height while
// empty, so the composer stays put when content arrives.
struct StatusLine<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        // The blank line sets the height; the content lies over it.
        Text(" ")
            .frame(maxWidth: .infinity, alignment: .trailing)
            .overlay(alignment: .trailing) { content }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .padding(.horizontal, boxPadding)
            .frame(maxWidth: 800)
            .frame(maxWidth: .infinity)
            .padding(12)
    }
}

// UsageLine is the session's subscription usage, one entry per limit,
// refreshed each minute.
struct UsageLine: View {
    let windows: [UsageWindow]

    var body: some View {
        TimelineView(.everyMinute) { context in
            HStack(spacing: 8) {
                ForEach(Array(windows.enumerated()), id: \.element.intervalSeconds) { index, window in
                    if index > 0 { Text("·").foregroundStyle(.tertiary) }
                    label(window, at: context.date)
                }
            }
        }
    }

    // label is a window such as "5h 22% 1h 44m", its percentage colored by
    // how far its use runs from its pace.
    private func label(_ window: UsageWindow, at now: Date) -> Text {
        switch window.reading(at: now) {
        case .reset:
            return Text("\(window.name) reset")
        case .current(let percent, let pace, let left):
            let used = Text("\(percent)%").foregroundStyle(pace?.color ?? .secondary)
            let remaining = Text(left).foregroundStyle(.tertiary)
            return Text("\(window.name) \(used) \(remaining)")
        }
    }
}

extension UsageWindow.Pace {
    fileprivate var color: Color {
        switch self {
        case .veryUnder: .blue
        case .under: .cyan
        case .over: .orange
        case .veryOver: .red
        }
    }
}

// SettingsMenus are a session's model, effort, and permission mode menus. A
// change in flight shows its requested value and a spinner.
struct SettingsMenus: View {
    let store: Store
    let session: String
    let harness: String

    var body: some View {
        let menus = store.settingMenus(session)
        Menu {
            ForEach(menus, id: \.title) { SettingPicker(store: store, session: session, menu: $0).pickerStyle(.menu) }
        } label: {
            SettingsLabel(
                harness: harness, model: name(menus, .model), effort: name(menus, .effort),
                pending: menus.contains(where: \.pending))
        }
        .settingsMenuStyle()
        .accessibilityIdentifier("composer-settings")
    }

    private func name(_ menus: [SettingMenu], _ field: SettingsPatch.Field) -> String? {
        guard let menu = menus.first(where: { $0.field == field }) else { return nil }
        return menu.choices.first { $0.id == menu.current }?.name ?? menu.current
    }
}

// SettingPicker is one of a session's setting menus as a picker. Choosing
// another value configures the session.
struct SettingPicker: View {
    let store: Store
    let session: String
    let menu: SettingMenu

    var body: some View {
        Picker(
            menu.title,
            selection: Binding(
                get: { menu.current },
                set: { if $0 != menu.current { store.configure(session, SettingsPatch(menu.field, $0)) } })
        ) {
            ForEach(menu.choices, id: \.id) { Text($0.name).tag($0.id) }
        }
        .disabled(!menu.enabled)
    }
}

// SettingsLabel is the composer's settings menu button: the harness's icon,
// the model, and the effort beside it in secondary text.
struct SettingsLabel: View {
    let harness: String
    let model: String?
    let effort: String?
    var pending = false

    var body: some View {
        HStack(spacing: 5) {
            HarnessIcon(harness: harness)
            if let model { Text(model).fontWeight(.semibold).foregroundStyle(.primary) }
            if let effort { Text(effort).foregroundStyle(.secondary) }
            if pending { ProgressView().controlSize(.mini) }
        }
        .lineLimit(1)
    }
}

// NewSessionMenus are a new-session draft's settings menu: the model grouped
// by harness, the effort, and the permission mode. Nothing changes while the
// creation is in flight.
struct NewSessionMenus: View {
    let store: Store
    let draft: NewSession
    let catalog: Catalog

    var body: some View {
        let form = draft.form
        Menu {
            pickers
        } label: {
            SettingsLabel(
                harness: form.harness,
                model: catalog.harnesses[form.harness]?.models.first { $0.id == form.model }?.name ?? form.model,
                effort: form.efforts(in: catalog).first { $0.id == form.effort }?.name)
        }
        .settingsMenuStyle()
        .accessibilityIdentifier("composer-settings")
        .disabled(store.creating(draft.id))
    }

    @ViewBuilder private var pickers: some View {
        let efforts = draft.form.efforts(in: catalog)
        Group {
            Picker("Model", selection: model) {
                ForEach(catalog.harnesses.keys.sorted(), id: \.self) { harness in
                    Section(harness) {
                        ForEach(catalog.harnesses[harness]!.models, id: \.id) { model in
                            Text(model.name).tag(ModelChoice(harness: harness, model: model.id))
                        }
                    }
                }
            }
            Picker("Effort", selection: newSessionBinding(store, draft, \.effort)) {
                ForEach(efforts, id: \.id) { Text($0.name).tag($0.id) }
            }
            .disabled(efforts.count < 2)
            Picker("Permission Mode", selection: newSessionBinding(store, draft, \.permissionMode)) {
                ForEach(catalog.permissionModes, id: \.id) { Text($0.name).tag($0.id) }
            }
        }
        .pickerStyle(.menu)
    }

    // model is the Model menu's selection: a harness and one of its models.
    private var model: Binding<ModelChoice> {
        Binding(
            get: { ModelChoice(harness: draft.form.harness, model: draft.form.model) },
            set: { choice in
                editNewSessionForm(store, draft) { $0.choose(harness: choice.harness, model: choice.model, in: catalog) }
            })
    }
}

extension View {
    // settingsMenuStyle shows a composer menu as its label alone and lists its
    // items in their written order, although the menu opens upward, in the
    // primary color rather than the accent color.
    @ViewBuilder func settingsMenuStyle() -> some View {
#if os(macOS)
        menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .fixedSize()
            .menuOrder(.fixed)
            .tint(.primary)
#else
        menuOrder(.fixed).tint(.primary)
#endif
    }
}

// newSessionBinding edits one field of the draft's form through the store.
@MainActor
func newSessionBinding<Value>(
    _ store: Store, _ draft: NewSession, _ field: WritableKeyPath<NewSessionForm, Value>
) -> Binding<Value> {
    Binding(
        get: { draft.form[keyPath: field] },
        set: { value in editNewSessionForm(store, draft) { $0[keyPath: field] = value } })
}

@MainActor
private func editNewSessionForm(_ store: Store, _ draft: NewSession, _ edit: (inout NewSessionForm) -> Void) {
    guard var form = store.newSession(draft.id)?.form else { return }
    edit(&form)
    store.editNewSession(draft.id, form)
}

private struct ModelChoice: Hashable {
    let harness: String
    let model: String
}

// defaultActionSize is the action button's diameter at the default text
// size, and boxPadding and boxCornerRadius shape the box, at each platform's
// scale.
#if os(macOS)
private let defaultActionSize: CGFloat = 26
private let boxPadding: CGFloat = 10
private let boxCornerRadius: CGFloat = 18
#else
private let defaultActionSize: CGFloat = 32
private let boxPadding: CGFloat = 12
private let boxCornerRadius: CGFloat = 24
#endif
