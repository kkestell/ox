import OxKit
import SwiftUI
#if os(iOS)
import UIKit
#endif

// ComposerView is the box under the transcript, with the calls waiting for
// approval on cards above it. In the box, the skill menu and the session's
// follow-ups sit above the attached images and the prompt row, which holds the
// attach button, editor, and action buttons. While the session works, Stop
// stops it, as Escape does while the prompt shows, and a typed prompt steers
// the turn or is queued for after it. Steer's menu can also stop the turn and
// send it. Otherwise the prompt sends. Editing a follow-up turns the prompt
// into its editor, with Cancel and Save. A slash token opens the skill menu.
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

    // skillsFailure is what the menu shows in their place if oxd can't list
    // them.
    private var skillsFailure: String? { followUp == nil ? store.skillsFailure(session) : nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ApprovalsView(store: store, session: session)
            if let error = store.error(session) {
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
            // The menu fades in as the glass grows around it.
            VStack(alignment: .leading, spacing: 0) {
                if let skillsFailure {
                    Text("Can’t list skills: \(skillsFailure)")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .padding([.horizontal, .top], boxPadding)
                }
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
        }
        .onChange(of: store.draft(session)) { _, draft in
            highlighted = 0
            if draft != dismissed { dismissed = nil }
        }
        .frame(maxWidth: 800)
        .frame(maxWidth: .infinity)
        .padding([.horizontal, .top], 12)
    }

    private var archived: Bool { store.listing?.sessions[session]?.archived == true }

    // An archived session's box is dimmed and read-only, with Unarchive
    // over its prompt.
    private var box: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group {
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
                        .tint(AdaptiveColor.accent)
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

    // placeholder is what the empty editor shows: what a prompt would do. An
    // archived session shows Unarchive there.
    private var placeholder: String? {
        if archived { return nil }
        if followUp != nil { return editQueued }
        if store.newSession(session) != nil { return "What should this session do?" }
        return store.canSteer(session) ? "Steer this turn" : "Ask anything"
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
                PromptEditor(text: text, chat: session, shown: { store.editor = $0 },
                             label: label, placeholder: placeholder, inset: inset,
                             submit: submitKey, menuKey: menuKey,
                             beginAttachment: { store.beginAttachment(session) })
#else
                PromptEditor(text: text, chat: session, shown: { store.editor = $0 },
                             label: label, inset: inset, escape: escapeKey,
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
    // blank draft, Send, which is Steer with Queue beside Stop while a typed
    // prompt can steer the turn. Steer's context menu, and on Mac the Send menu
    // beside it, also stop the turn and send the prompt.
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
                let steer = typed && store.canSteer(session)
                if steer {
                    Button { send(.queue) } label: { Image(systemName: "text.badge.plus") }
                        .buttonStyle(.plain)
                        .font(.title3)
                        .foregroundStyle(.secondary)
                        .disabled(!store.canSubmit(session, .queue))
                        .help(queuePrompt)
                        .accessibilityLabel(queuePrompt)
                }
                if working {
                    actionButton("Stop", symbol: "stop.circle.fill", enabled: store.canStop(session)) {
                        store.interrupt(session)
                    }
                }
                if !working || typed {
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
            Button("Steer Now", systemImage: "arrow.turn.down.right") { send(.send) }
            Button(queuePrompt, systemImage: "text.badge.plus") { send(.queue) }
            Button("Stop and Send", systemImage: "stop") { send(.stopAndSend) }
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
                    .foregroundStyle(.white, AdaptiveColor.accent)
            } else {
                Circle()
                    .fill(AdaptiveColor.accent)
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

private let editQueued = "Edit queued prompt"
let queuePrompt = "Queue for After This Turn"

// StatusLine is the line under the composer: what the session or draft runs
// on, its approvals, and the limits of what pays for it. It is outside the
// transcript, so the transcript fades under the composer and never shows
// behind the line.
struct StatusLine: View {
    let store: Store
    let session: String
    let limits: [UsageLimit]

    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 6) {
                ModelButton(store: store, session: session)
                if let percent = store.contextUsed(session) { ContextUse(percent: percent) }
            }
#if os(macOS)
                // The usage gives up its bars before the model's name is cut.
                .layoutPriority(1)
#endif
            ApprovalsMenu(store: store, session: session)
            Spacer(minLength: 0)
            UsageStatus(limits: limits)
        }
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

// ContextUse is how much of its context window a session uses. It keeps its
// width, so a long model name before it is cut instead.
private struct ContextUse: View {
    let percent: Int

    var body: some View {
        let label = "\(percent)% of the context window used"
        Text("\(percent)%")
            .font(statusFont.monospacedDigit())
            .fixedSize()
            .help(label)
            .accessibilityLabel(label)
            .accessibilityIdentifier("composer-context")
    }
}

// UsageStatus shows subscription usage in the status line. On iPhone and in
// narrow Mac windows that is how much of the shortest limit is used, which
// opens a popover of them all.
private struct UsageStatus: View {
    let limits: [UsageLimit]
    @State private var showingPopover = false

    var body: some View {
        if !limits.isEmpty {
#if os(macOS)
            ViewThatFits(in: .horizontal) {
                UsageLine(limits: limits)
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
            TimelineView(.everyMinute) { timeline in
                if let limit = limits.min(by: { $0.seconds < $1.seconds }) {
                    UsageSummary(limit: limit, now: timeline.date)
                }
            }
            .statusTarget()
        }
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityLabel("Usage")
        .accessibilityValue(limits.min { $0.seconds < $1.seconds }?.summary(at: .now) ?? "")
        .popover(isPresented: $showingPopover, arrowEdge: .bottom) {
            popoverContent
        }
    }

    private var popoverContent: some View {
        TimelineView(.everyMinute) { timeline in
            VStack(alignment: .leading, spacing: 12) {
                Text("Usage")
                    .font(.subheadline.weight(.semibold))
                ForEach(limits, id: \.seconds) { limit in
                    limitRow(limit, at: timeline.date)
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

    @ViewBuilder private func limitRow(_ limit: UsageLimit, at now: Date) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            switch limit.reading(at: now) {
            case .reset:
                HStack(alignment: .firstTextBaseline) {
                    Text(limit.longName).fontWeight(.medium)
                    Spacer()
                    Text("reset").foregroundStyle(.secondary)
                }
            case .current(let percent, let pace, let left):
                HStack(alignment: .firstTextBaseline) {
                    Text(limit.longName).fontWeight(.medium)
                    Spacer()
                    Text("\(percent)%").foregroundStyle(pace?.color ?? .primary)
                }
                UsageBar(
                    fraction: limit.usedFraction, tick: limit.elapsedFraction(at: now),
                    tint: pace?.color ?? .secondary)
                Text("\(pace?.label ?? "even pace") · resets in \(left)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

// UsageSummary is how much is used of a limit, such as "5h 22%".
private struct UsageSummary: View {
    let limit: UsageLimit
    let now: Date

    var body: some View {
        switch limit.reading(at: now) {
        case .reset: Text("\(limit.name) reset")
        case .current(let percent, let pace, _):
            HStack(spacing: 6) {
                Text(limit.name)
                Text("\(percent)%").foregroundStyle(pace?.color ?? .primary)
            }
        }
    }
}

// UsageLine is the session's subscription usage, one horizontal bar section
// per limit, refreshed each minute.
private struct UsageLine: View {
    let limits: [UsageLimit]

    var body: some View {
        TimelineView(.everyMinute) { context in
            HStack(spacing: 16) {
                ForEach(limits, id: \.seconds) { limit in
                    section(limit, at: context.date)
                }
            }
        }
    }

    // section is a limit such as "5h [==|--] 22% 1h 44m", its bar and
    // percentage colored by how far its use runs from its pace.
    @ViewBuilder private func section(_ limit: UsageLimit, at now: Date) -> some View {
        switch limit.reading(at: now) {
        case .reset:
            Text("\(limit.name) reset")
        case .current(let percent, let pace, let left):
            HStack(spacing: 6) {
                Text(limit.name)
                UsageBar(
                    fraction: limit.usedFraction, tick: limit.elapsedFraction(at: now),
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
// vertical tick marking elapsed progress through a usage limit.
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

extension UsageLimit.Pace {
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

// defaultActionSize is the action button's diameter at the default text
// size, and boxPadding and boxCornerRadius shape the box, at each platform's
// scale.
#if os(macOS)
private let defaultActionSize: CGFloat = 26
let boxPadding: CGFloat = 10
let boxCornerRadius: CGFloat = 18
#else
private let defaultActionSize: CGFloat = 32
let boxPadding: CGFloat = 12
let boxCornerRadius: CGFloat = 24
#endif
