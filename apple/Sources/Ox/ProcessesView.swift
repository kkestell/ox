import OxKit
import SwiftUI

// ProcessesView lists the selected session's shell processes: the running
// ones in oxd's order, then the finished ones, latest first. Nothing shows
// while the session loads, and why it failed to load shows instead. A row
// stays expanded when it moves under Finished.
struct ProcessesView: View {
    let store: Store
    @State private var expanded: Set<String> = []

    var body: some View {
        if case .failed(_, let message) = store.transcript {
            ContentUnavailableView(
                "Can’t Load Session", systemImage: "exclamationmark.triangle", description: Text(message))
        } else if let session = store.selectedSession, let processes = store.processes(session) {
            if processes.isEmpty {
                ContentUnavailableView("No Processes", systemImage: "apple.terminal")
            } else {
                let groups = processGroups(processes)
                List {
                    group("Running", groups.running, session: session)
                    group("Finished", groups.finished, session: session)
                }
                .listStyle(.sidebar)
                .scrollContentBackground(.hidden)
#if os(iOS)
                .contentMargins(.top, 8, for: .scrollContent)
                .environment(\.defaultMinListRowHeight, 44)
#endif
                .accessibilityLabel("Shell processes")
            }
        }
    }

    // Use ordinary rows for headings so they don't pin or unpin as a command opens.
    @ViewBuilder private func group(_ title: LocalizedStringKey, _ processes: [ShellProcess], session: String) -> some View {
        if !processes.isEmpty {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
                .sidebarRow()
            ForEach(processes) { process in
                let open = expanded.contains(process.id)
                let description = process.description?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                TimelineView(.animation(minimumInterval: 1, paused: !open || process.finished)) { context in
                    ToolView(
                        label: description.isEmpty ? "Shell" : description, symbol: "terminal",
                        summary: description.isEmpty ? .text(process.command) : nil,
                        status: process.status, shell: process.shell(expanded: open, now: context.date),
                        expanded: open, setExpanded: { show in
                            if show { expanded.insert(process.id) } else { expanded.remove(process.id) }
                        })
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .tint(process.state == .stopping ? .orange : .secondary)
                        .help("Started \(process.startedAt.formatted())")
                }
                .padding(.vertical, 4)
                .contextMenu {
                    Button(process.state == .stopping ? "Stopping…" : "Stop") {
                        store.stopProcess(session, process.id)
                    }
                    .disabled(!store.canStopProcess(session, process.id))
                }
                .sidebarRow()
            }
        }
    }
}

// ProcessCount gives content the number of process starts a badge counts,
// updating as each start crosses the badge's delay. An explicit timeline
// needs a date to come, so with none the count shows as it is.
struct ProcessCount<Content: View>: View {
    let starts: [Date]
    @ViewBuilder let content: (Int) -> Content

    var body: some View {
        let badge = processBadge(starts, now: .now)
        if badge.upcoming.isEmpty {
            content(badge.count)
        } else {
            TimelineView(.explicit(badge.upcoming)) { context in
                content(processBadge(starts, now: context.date).count)
            }
        }
    }
}

// ProcessesButtonLabel labels the button that shows the processes, badged
// with the number running.
struct ProcessesButtonLabel: View {
    let count: Int

    var body: some View {
        Label("Processes", systemImage: "apple.terminal")
            .badge(count)
            .accessibilityLabel(count > 0 ? "Processes · \(count) running" : "Processes")
    }
}
