import OxKit
import SwiftUI

// ProcessesView lists the selected session's scheduled jobs in the order they
// were created, then its shell processes: the running ones in oxd's order,
// then the finished ones, latest first. A row stays expanded when it moves
// under Finished.
struct ProcessesView: View {
    let store: Store
    @State private var expanded: Set<String> = []

    var body: some View {
        if let id = store.selectedSession, let session = store.listing?.sessions[id] {
            if session.processes.isEmpty && session.jobs.isEmpty {
                ContentUnavailableView("No Processes", systemImage: "apple.terminal")
            } else {
                let groups = processGroups(session.processes)
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        group("Scheduled", session.jobs) { job in
                            JobRow(store: store, session: id, job: job, open: open("job \(job.id)"))
                        }
                        group("Running", groups.running) { process in
                            ProcessRow(store: store, session: id, process: process, open: open(process.id))
                        }
                        group("Finished", groups.finished) { process in
                            ProcessRow(store: store, session: id, process: process, open: open(process.id))
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                }
                .accessibilityLabel("Scheduled jobs and shell processes")
            }
        }
    }

    private func open(_ key: String) -> Binding<Bool> {
        Binding {
            expanded.contains(key)
        } set: { open in
            if open { expanded.insert(key) } else { expanded.remove(key) }
        }
    }

    @ViewBuilder private func group<Item: Identifiable>(
        _ title: LocalizedStringKey, _ items: [Item], @ViewBuilder row: @escaping (Item) -> some View
    ) -> some View {
        if !items.isEmpty {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
                .padding(.vertical, 6)
            ForEach(items) { row($0) }
        }
    }
}

// PanelRow is a row of the processes that opens to show its details and
// command.
private struct PanelRow<Icon: View, Actions: View, Details: View>: View {
    let title: String
    let command: String
    @Binding var open: Bool
    @ViewBuilder let icon: Icon
    @ViewBuilder let actions: Actions
    @ViewBuilder let details: Details

    var body: some View {
        Button {
            withAnimation(.disclosure(opening: !open)) { open.toggle() }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                icon
                Text(title).fontWeight(.medium)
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
        .contextMenu { actions }
        if open {
            HStack(alignment: .top, spacing: 6) {
                RowIcon(symbol: "terminal").hidden()
                VStack(alignment: .leading, spacing: 6) {
                    details
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                    CodeBox(wraps: true) {
                        CodeText(code: command, language: "sh", font: .smallCode)
                    }
                }
            }
            .font(.tool)
            .textSelection(.enabled)
            .padding(.bottom, 4)
        }
    }
}

private struct ProcessRow: View {
    let store: Store
    let session: String
    let process: ShellProcess
    @Binding var open: Bool

    var body: some View {
        PanelRow(title: process.description, command: process.command, open: $open) {
            ToolStatusIcon(symbol: "terminal", status: process.status, marksFailure: true)
        } actions: {
            Button(process.state == .stopping ? "Stopping…" : "Stop") {
                store.stopProcess(session, process)
            }
            .disabled(!store.canStopProcess(session, process))
        } details: {
            TimelineView(.animation(minimumInterval: 1, paused: process.finished)) { context in
                Text(process.detail(now: context.date))
            }
        }
        .tint(process.state == .stopping ? .orange : .secondary)
        .help("Started \(process.startedAt.formatted())")
    }
}

private struct JobRow: View {
    let store: Store
    let session: String
    let job: Job
    @Binding var open: Bool

    var body: some View {
        let details = job.details(store.jobHold(session))
        PanelRow(title: job.description, command: job.command, open: $open) {
            RowIcon(symbol: "clock").foregroundStyle(.secondary)
        } actions: {
            Button("Delete", role: .destructive) { store.deleteJob(session, job) }
                .disabled(!store.canDeleteJobs)
        } details: {
            ForEach(details, id: \.self) { Text($0) }
        }
        .help(details.joined(separator: "\n"))
    }
}

// ProcessCount gives content the number of process starts a badge counts,
// updating as each start crosses the badge's delay. A timeline shows its first
// date at once, even one to come, and never updates at its last, so the
// crossings go between now and a date that never comes. Most rows of the
// sidebar have none to come, and do without a timeline.
struct ProcessCount<Content: View>: View {
    let starts: [Date]
    @ViewBuilder let content: (Int) -> Content

    var body: some View {
        let badge = processBadge(starts, now: .now)
        if badge.upcoming.isEmpty {
            content(badge.count)
        } else {
            TimelineView(.explicit([.now] + badge.upcoming + [.distantFuture])) { context in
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
