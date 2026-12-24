import OxKit
import SwiftUI
#if os(iOS)
import UIKit
#endif

// ComposerView is the box under the transcript. The skill menu, any waiting
// approval, and the session's follow-ups sit above the attached images and the
// prompt row, which holds the attach button, editor, and action buttons.
// While the session works, Stop stops it, as Escape does while the prompt
// shows, and a typed prompt steers the turn. Steer's menu can also queue
// it or stop the turn and send it. Otherwise the prompt sends. Editing a
// follow-up turns the prompt into its editor, with Cancel and Save. A slash
// token opens the skill menu. While an approval waits, the prompt stays
// editable and a prompt sent then queues behind the approval.
struct ComposerView: View {
    let store: Store
    let session: String
    // actionSize is the action buttons' diameter, which follows the text
    // size.
    @ScaledMetric private var actionSize = defaultActionSize
    // highlighted is the skill menu's highlighted row, the first again
    // whenever the draft changes.
    @State private var highlighted = 0
    // dismissed is the draft Escape closed the skill menu at; the menu stays
    // closed while the draft is unchanged.
    @State private var dismissed: String?

    private var chat: Chat { store.chat(session) }

    // followUp is the open follow-up editor, which takes the prompt's place.
    private var followUp: FollowUpEditor? { store.followUpEditor(session) }

    // text is the editor's text: the follow-up's while its editor is open,
    // and the draft otherwise.
    private var text: Binding<String> {
        Binding(
            get: { store.followUpEditor(session)?.text ?? store.draft(session) },
            set: {
                if store.followUpEditor(session) != nil {
                    store.editFollowUpText(session, $0)
                } else {
                    store.setDraft(session, $0)
                }
            })
    }

    // menuSkills are the skills the skill menu shows, none while it is
    // closed or a follow-up is being edited.
    private var menuSkills: [Skill] {
        followUp != nil || store.draft(session) == dismissed ? [] : store.offeredSkills(session)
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
            let skills = menuSkills
            // The menu and approvals fade in as the glass grows around them.
            VStack(spacing: 0) {
                if !skills.isEmpty {
                    SkillMenu(skills: skills, highlighted: min(highlighted, skills.count - 1)) {
                        store.chooseSkill(session, $0)
                    }
                    .padding([.horizontal, .top], 6)
                }
                box
            }
            .clipShape(RoundedRectangle(cornerRadius: boxCornerRadius))
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: boxCornerRadius))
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

    // An archived session's box is dimmed and read-only, with Unarchive
    // over its prompt.
    private var box: some View {
        let archived = store.listing?.sessions[session]?.archived == true
        return VStack(alignment: .leading, spacing: 0) {
            Group {
                if let approval = store.front(session) {
                    PendingView(store: store, session: session, approval: approval)
                    Divider()
                }
                if let error = chat.followUpError {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .font(.callout)
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("follow-up-error")
                }
                FollowUpsView(store: store, session: session)
                images
                    .disabled(archived || followUp?.editable == false)
                    .opacity(archived ? 0.5 : 1)
            }
            .padding([.horizontal, .top], boxPadding)
            // The editor reaches the box's edges and the buttons beside it,
            // so no press between them misses it.
            HStack(alignment: .bottom, spacing: 0) {
                AttachButton(openAttachment: {
                    let target = store.attachmentTarget(session)
                    return { store.beginAttachment(session, to: target) }
                })
                    .font(.title3)
                    .foregroundStyle(.primary)
                    .frame(width: actionSize, height: actionSize)
                    .disabled(archived || followUp?.editable == false)
                    .padding([.leading, .vertical], boxPadding)
                editor
                    .frame(maxWidth: .infinity, minHeight: actionSize + 2 * boxPadding)
                    .disabled(archived || followUp?.editable == false)
                actions
                    .frame(height: actionSize)
                    .disabled(archived)
                    .padding([.trailing, .vertical], boxPadding)
            }
            .opacity(archived ? 0.5 : 1)
            .overlay {
                if archived {
                    Button("Unarchive") { store.unarchive(session) }
                        .buttonStyle(.glassProminent)
                        .disabled(!store.canUnarchive(session))
                }
            }
        }
    }

    // images are the attached images above the prompt row. A follow-up's
    // editor shows its stored images and the images added to it.
    @ViewBuilder private var images: some View {
        if let followUp {
            if !followUp.retained.isEmpty {
                StoredImagesView(ids: followUp.retained) { store.removeFollowUpImage(session, $0) }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 6)
            }
            if !followUp.draft.added.isEmpty {
                AttachmentsView(images: followUp.draft.added) { store.removeFollowUpImage(session, $0) }
                    .padding(.top, 6)
            }
        } else if !chat.images.isEmpty {
            AttachmentsView(images: chat.images) { store.detach(session, $0) }
                .padding(.top, 6)
        }
    }

    // placeholder is what the empty editor shows: that it edits a
    // follow-up, or that a prompt steers the turn.
    private var placeholder: String? {
        if followUp != nil { return editQueued }
        return store.canSteer(session) ? "Steer this turn" : nil
    }

    // editor grows with its text from one line to eight. A hidden copy of the
    // text sets the height, and the editor fills it.
    private var editor: some View {
        let shown = text.wrappedValue
        let label = followUp == nil ? "Prompt" : editQueued
        let inset = CGSize(width: 8, height: boxPadding + 5)
        // The text views pad each line by 5 points inside their inset.
        let margin = EdgeInsets(
            top: inset.height, leading: inset.width + 5, bottom: inset.height, trailing: inset.width + 5)
        return Text(shown.isEmpty ? " " : shown)
            .lineLimit(8)
#if os(iOS)
            .fixedSize(horizontal: false, vertical: true)
#endif
            .frame(maxWidth: .infinity, alignment: .leading)
            .hidden()
            .padding(margin)
            .overlay(alignment: .topLeading) {
                if shown.isEmpty, let placeholder {
                    Text(placeholder)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                        .padding(margin)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .overlay {
#if os(macOS)
                PromptEditor(text: text, label: label, placeholder: placeholder, inset: inset,
                             submit: submitKey, menuKey: menuKey,
                             beginAttachment: { store.beginAttachment(session) })
#else
                PromptEditor(text: text, label: label, inset: inset, escape: escapeKey,
                             beginAttachment: { store.beginAttachment(session) })
#endif
            }
    }

#if os(macOS)
    // submitKey is Return: it saves the follow-up being edited, or else
    // sends or steers.
    private func submitKey() {
        if followUp != nil { store.saveFollowUp(session) } else { store.submit(session, .send) }
    }

    // menuKey moves the skill menu's highlight, chooses its highlighted
    // skill, or dismisses it. While the menu is closed, Escape cancels a
    // follow-up's edit or else stops a working session, and Up in an empty
    // draft edits the last follow-up.
    private func menuKey(_ key: MenuKey) -> Bool {
        let skills = menuSkills
        guard !skills.isEmpty else {
            switch key {
            case .dismiss:
                if followUp != nil {
                    store.cancelFollowUpEdit(session)
                    return true
                }
                guard store.canStop(session) else { return false }
                store.interrupt(session)
                return true
            case .up:
                guard followUp == nil, store.draft(session).isEmpty, chat.images.isEmpty, !chat.isLoadingImages
                else { return false }
                return store.openLastFollowUp(session)
            case .down, .accept:
                return false
            }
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
#else
    // escapeKey cancels a follow-up's edit, or else stops the session.
    private func escapeKey() {
        if followUp != nil { store.cancelFollowUpEdit(session) } else { store.interrupt(session) }
    }
#endif

    // actions are Cancel and Save while a follow-up is edited. Otherwise
    // they are Stop while the session works, and, unless it works with a
    // blank draft, Steer while a typed prompt can steer the turn, or Send.
    // Steer's context menu, and on Mac the Send menu beside it, also queue
    // the prompt or stop the turn and send it.
    @ViewBuilder private var actions: some View {
        HStack(spacing: 8) {
            if let followUp {
                Button("Cancel") { store.cancelFollowUpEdit(session) }
                    .disabled(!followUp.editable)
                actionButton("Save", symbol: "checkmark.circle.fill", enabled: store.canSaveFollowUp(session)) {
                    store.saveFollowUp(session)
                }
            } else {
                let working = store.isWorking(session)
                let typed = store.sendable(session)
                if working {
                    actionButton("Stop", symbol: "stop.circle.fill", enabled: store.canStop(session)) {
                        store.interrupt(session)
                    }
                }
                if !working || typed {
                    let steer = typed && store.canSteer(session)
#if os(macOS)
                    if steer {
                        Menu { sendMenu } label: { Image(systemName: "chevron.down") }
                            .menuStyle(.button)
                            .buttonStyle(.plain)
                            .menuIndicator(.hidden)
                            .fixedSize()
                            .disabled(!store.canSubmit(session, .queue))
                            .accessibilityLabel("Send menu")
                    }
#endif
                    actionButton(
                        steer ? "Steer" : "Send", symbol: steer ? nil : "arrow.up.circle.fill",
                        enabled: store.canSubmit(session, .send)
                    ) {
                        send(.send)
                    }
                    .accessibilityIdentifier("composer-action")
                    .contextMenu {
                        if steer { sendMenu }
                    }
                }
            }
        }
    }

    // sendMenu is how a typed prompt can go while it can steer the turn,
    // offered only while it can also be queued.
    @ViewBuilder private var sendMenu: some View {
        Group {
            Button("Steer now", systemImage: "arrow.turn.down.right") { send(.send) }
            Button("Queue for after this turn", systemImage: "text.badge.plus") { send(.queue) }
            Button("Stop and send", systemImage: "stop") { send(.stopAndSend) }
        }
        .disabled(!store.canSubmit(session, .queue))
    }

    // send submits the prompt. On iPhone it also hides the keyboard, so the
    // transcript has the screen while the reply comes in.
    private func send(_ submit: Submit) {
        store.submit(session, submit)
#if os(iOS)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
#endif
    }

    // actionButton is a white glyph in an accent circle: symbol, a filled
    // circle symbol, or else Steer's arrow drawn in a circle.
    private func actionButton(
        _ label: String, symbol: String?, enabled: Bool, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            if let symbol {
                Image(systemName: symbol)
                    .resizable()
                    .scaledToFit()
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(.white, .tint)
            } else {
                Circle()
                    .fill(.tint)
                    .overlay {
                        Image(systemName: "arrow.turn.down.right")
                            .resizable()
                            .scaledToFit()
                            .fontWeight(.semibold)
                            .foregroundStyle(.white)
                            .padding(actionSize / 4)
                    }
            }
        }
        .buttonStyle(.plain)
        .frame(width: actionSize, height: actionSize)
        .disabled(!enabled)
        .accessibilityLabel(label)
    }
}

private let editQueued = "Edit queued message"

// StatusLine is the line under the composer, outside the transcript, so the
// transcript fades under the composer and never shows behind the line.
struct StatusLine<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: 12) { content }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, boxPadding)
            .frame(maxWidth: 800)
            .frame(maxWidth: .infinity)
            .padding(12)
    }
}

// UsageStatus shows subscription usage and the context ring in the status
// line. On iPhone and in narrow Mac panes the windows stack in a popover.
struct UsageStatus: View {
    let windows: [UsageWindow]
    let context: ContextUsage?
    @State private var showingPopover = false

    var body: some View {
        if context != nil || !windows.isEmpty {
#if os(macOS)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) {
                    if !windows.isEmpty { UsageLine(windows: windows) }
                    if let context { ContextRing(context: context) }
                }
                usageButton
            }
#else
            usageButton
#endif
        }
    }

    private var usageButton: some View {
        Button {
            showingPopover = true
        } label: {
            Group {
                if let context {
                    ContextRing(context: context)
                } else {
                    Image(systemName: "gauge.with.dots.needle.50percent")
                }
            }
#if os(iOS)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
#endif
        }
        .buttonStyle(.plain)
#if os(iOS)
        // Expand the tap target without moving the ring or the composer.
        .padding(-13)
#endif
        .accessibilityLabel(context != nil ? "Context and usage" : "Usage")
        .popover(isPresented: $showingPopover, arrowEdge: .bottom) {
            popoverContent
        }
    }

    private var popoverContent: some View {
        TimelineView(.everyMinute) { timeline in
            VStack(alignment: .leading, spacing: 16) {
                if let context {
                    let percent = Int((context.fraction * 100).rounded())
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Context")
                            .font(.subheadline.weight(.semibold))
                        HStack(alignment: .firstTextBaseline) {
                            Text("\(percent)%")
                                .fontWeight(.medium)
                            Spacer()
                            Text("\(context.tokens.formatted()) / \(context.window.formatted()) tokens")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        UsageBar(fraction: context.fraction)
                    }
                }
                if !windows.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Usage")
                            .font(.subheadline.weight(.semibold))
                        ForEach(windows, id: \.intervalSeconds) { window in
                            windowRow(window, at: timeline.date)
                        }
                    }
                }
            }
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(.primary)
            .padding(16)
            .frame(minWidth: 240, idealWidth: 260)
        }
#if os(iOS)
        .presentationCompactAdaptation(.popover)
#endif
    }

    @ViewBuilder private func windowRow(_ window: UsageWindow, at now: Date) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            switch window.reading(at: now) {
            case .reset:
                HStack(alignment: .firstTextBaseline) {
                    Text(window.longName).fontWeight(.medium)
                    Spacer()
                    Text("reset").foregroundStyle(.secondary)
                }
            case .current(let percent, let pace, let left):
                HStack(alignment: .firstTextBaseline) {
                    Text(window.longName).fontWeight(.medium)
                    Spacer()
                    Text("\(percent)%").foregroundStyle(pace?.color ?? .primary)
                }
                UsageBar(
                    fraction: window.usedFraction, tick: window.elapsedFraction(at: now),
                    tint: pace?.color ?? .secondary)
                Text("\(pace?.label ?? "even pace") · resets in \(left)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

// ContextRing is the share of the model's context window in use: a ring
// that fills clockwise from the bottom.
struct ContextRing: View {
    let context: ContextUsage
#if os(iOS)
    @ScaledMetric(relativeTo: .caption) private var diameter: CGFloat = 16
    @ScaledMetric(relativeTo: .caption) private var lineWidth: CGFloat = 2.5
#else
    @ScaledMetric(relativeTo: .caption) private var diameter: CGFloat = 11
    @ScaledMetric(relativeTo: .caption) private var lineWidth: CGFloat = 2
#endif

    var body: some View {
        let summary = "\(Int((context.fraction * 100).rounded()))% of \(context.window.formatted()) tokens used"
        ZStack {
#if os(iOS)
            Circle().stroke(.tertiary, lineWidth: lineWidth)
#else
            Circle().stroke(.quaternary, lineWidth: lineWidth)
#endif
            // A trim starts at 3 o'clock and runs clockwise; the turn starts
            // it at 6 o'clock.
            Circle()
                .trim(from: 0, to: context.fraction)
#if os(iOS)
                .stroke(.primary, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
#else
                .stroke(.secondary, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
#endif
                .rotationEffect(.degrees(90))
        }
        .frame(width: diameter, height: diameter)
        .accessibilityElement()
        .accessibilityLabel("Context")
        .accessibilityValue(summary)
        .help(summary)
    }
}

// UsageLine is the session's subscription usage, one horizontal bar section
// per limit, refreshed each minute.
struct UsageLine: View {
    let windows: [UsageWindow]

    var body: some View {
        TimelineView(.everyMinute) { context in
            HStack(spacing: 16) {
                ForEach(windows, id: \.intervalSeconds) { window in
                    section(window, at: context.date)
                }
            }
        }
    }

    // section is a window such as "5h [==|--] 22% 1h 44m", its bar and
    // percentage colored by how far its use runs from its pace.
    @ViewBuilder private func section(_ window: UsageWindow, at now: Date) -> some View {
        switch window.reading(at: now) {
        case .reset:
            Text("\(window.name) reset")
        case .current(let percent, let pace, let left):
            HStack(spacing: 6) {
                Text(window.name)
                UsageBar(
                    fraction: window.usedFraction, tick: window.elapsedFraction(at: now),
                    tint: pace?.color ?? .secondary
                )
                .frame(width: 48)
                Text("\(percent)%").foregroundStyle(pace?.color ?? .primary)
                Text(left).foregroundStyle(.tertiary)
            }
        }
    }
}

// UsageBar is a horizontal pill bar showing a fraction filled, with an optional
// vertical tick marking elapsed progress through a usage window.
private struct UsageBar: View {
    let fraction: Double
    var tick: Double? = nil
    var tint: Color = .secondary

    private let trackHeight: CGFloat = 4

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(.fill.secondary)
                    .frame(height: trackHeight)
                Capsule()
                    .fill(tint)
                    .frame(width: width * fraction, height: trackHeight)
                if let tick {
                    Rectangle()
                        .fill(.primary)
                        .frame(width: 1, height: trackHeight + 4)
                        .offset(x: (width - 1) * tick)
                }
            }
            .frame(maxHeight: .infinity)
        }
        .frame(height: trackHeight + 4)
        .accessibilityHidden(true)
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

    fileprivate var label: String {
        switch self {
        case .veryUnder, .under: "behind pace"
        case .over, .veryOver: "ahead of pace"
        }
    }
}

// permissionSymbol is the SF Symbol for a permission mode ID.
private func permissionSymbol(_ mode: String) -> String {
    switch mode {
    case "manual": "hand.raised"
    case "auto": "checkmark.shield"
    case "yolo": "bolt"
    default: "shield"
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
                permissionMode: option(menus, .permissionMode), pending: menus.contains(where: \.pending))
        }
        .settingsMenuStyle()
        .accessibilityIdentifier("composer-settings")
    }

    private func option(_ menus: [SettingMenu], _ field: SettingsPatch.Field) -> Option? {
        guard let menu = menus.first(where: { $0.field == field }), !menu.current.isEmpty else { return nil }
        return Option(id: menu.current, name: menu.choices.first { $0.id == menu.current }?.name ?? menu.current)
    }

    private func name(_ menus: [SettingMenu], _ field: SettingsPatch.Field) -> String? {
        option(menus, field)?.name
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
// the model, the effort beside it in secondary text, and the permission mode's
// icon.
struct SettingsLabel: View {
    let harness: String
    let model: String?
    let effort: String?
    let permissionMode: Option?
    var pending = false

    var body: some View {
        HStack(spacing: 5) {
            HarnessIcon(harness: harness)
            if let model { Text(model).fontWeight(.semibold).foregroundStyle(.primary) }
            if let effort { Text(effort).foregroundStyle(.secondary) }
            if let permissionMode {
                Image(systemName: permissionSymbol(permissionMode.id))
                    .foregroundStyle(.secondary)
                    .accessibilityLabel(permissionMode.name)
            }
            if pending { ProgressView().controlSize(.mini) }
        }
        .font(labelFont)
        .lineLimit(1)
    }

#if os(iOS)
    private let labelFont = Font.subheadline
#else
    private let labelFont = Font.callout
#endif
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
        let mode = form.permissionMode.isEmpty
            ? nil
            : catalog.permissionModes.first { $0.id == form.permissionMode }
                ?? Option(id: form.permissionMode, name: form.permissionMode)
        Menu {
            pickers
        } label: {
            SettingsLabel(
                harness: form.harness,
                model: catalog.harnesses[form.harness]?.models.first { $0.id == form.model }?.name ?? form.model,
                effort: form.efforts(in: catalog).first { $0.id == form.effort }?.name,
                permissionMode: mode)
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
            .layoutPriority(1)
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
