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
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        group("Running", groups.running, session: session)
                        group("Finished", groups.finished, session: session)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                }
                .accessibilityLabel("Shell processes")
            }
        }
    }

    @ViewBuilder private func group(_ title: LocalizedStringKey, _ processes: [ShellProcess], session: String) -> some View {
        if !processes.isEmpty {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
                .padding(.vertical, 6)
            ForEach(processes) { process in
                let open = expanded.contains(process.id)
                let description = process.description?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                Button {
                    withAnimation(.disclosure(opening: !open)) {
                        if open { expanded.remove(process.id) } else { expanded.insert(process.id) }
                    }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        ToolStatusIcon(symbol: "terminal", status: process.status)
                        if description.isEmpty {
                            // Keep the work, not the standard timeout prefix, in the preview.
                            let command = process.command.replacing(/^\s*timeout\s+\d+[smhd]?\s+/, with: "")
                            Text(command.split(whereSeparator: \.isWhitespace).joined(separator: " ")).monospaced()
                        } else {
                            Text(description).fontWeight(.medium)
                        }
                        Spacer(minLength: 0)
                        Chevron(open: open).foregroundStyle(.secondary)
                    }
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, 8)
#if os(iOS)
                    // Center just the header in the tap target. Including the
                    // details would lift a one-line title when the row opens.
                    .frame(minHeight: 50)
#endif
                    .contentShape(Rectangle())
                }
                .font(.tool)
                .buttonStyle(.disclosure)
                .accessibilityValue(open ? "Expanded" : "Collapsed")
                .tint(process.state == .stopping ? .orange : .secondary)
                .help("Started \(process.startedAt.formatted())")
                .contextMenu {
                    Button(process.state == .stopping ? "Stopping…" : "Stop") {
                        store.stopProcess(session, process.id)
                    }
                    .disabled(!store.canStopProcess(session, process.id))
                }
                if open {
                    HStack(alignment: .top, spacing: 6) {
                        RowIcon(symbol: "terminal").hidden()
                        VStack(alignment: .leading, spacing: 6) {
                            TimelineView(.animation(minimumInterval: 1, paused: process.finished)) { context in
                                Text(process.detail(now: context.date))
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                            ShellView(command: process.command)
                        }
                    }
                    .font(.tool)
                    .textSelection(.enabled)
                    .padding(.bottom, 4)
                }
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
        Label(count > 0 ? "Processes (\(count))" : "Processes", systemImage: "apple.terminal")
            .badge(count)
            .accessibilityLabel(count > 0 ? "Processes · \(count) running" : "Processes")
    }
}
