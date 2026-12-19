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
                // The clock ticks only while a process runs; a finished row
                // counts to its finish.
                TimelineView(.animation(minimumInterval: 1, paused: groups.running.isEmpty)) { context in
                    List {
                        Section {
                            ForEach(groups.running) { row(session, $0, now: context.date) }
                        }
                        if !groups.finished.isEmpty {
                            Section("Finished") {
                                ForEach(groups.finished) { row(session, $0, now: context.date) }
                            }
                        }
                    }
                    .accessibilityLabel("Shell processes")
                }
            }
        }
    }

    private func row(_ session: String, _ process: ShellProcess, now: Date) -> some View {
        ProcessRow(
            process: process, now: now, expanded: expanded.contains(process.id),
            canStop: store.canStopProcess(session, process.id),
            toggle: { if expanded.remove(process.id) == nil { expanded.insert(process.id) } },
            stop: { store.stopProcess(session, process.id) })
    }
}

// ProcessRow is a process's status, its description or else its command, and
// the time it has run. Expanded, it shows the whole command. Its context menu
// stops it.
private struct ProcessRow: View {
    let process: ShellProcess
    let now: Date
    let expanded: Bool
    let canStop: Bool
    let toggle: () -> Void
    let stop: () -> Void

    var body: some View {
        let status = processStatus(process)
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusIcon(status: status)
            Button(action: toggle) {
                title(finished: process.finished)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            Text(formatElapsed((process.finishedAt ?? now).timeIntervalSince(process.startedAt)))
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .help("Started \(process.startedAt.formatted())")
        }
        .contextMenu {
            Button(status == .stopping ? "Stopping…" : "Stop", action: stop)
                .disabled(!canStop)
        }
    }

    @ViewBuilder private func title(finished: Bool) -> some View {
        let description = process.description?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        VStack(alignment: .leading, spacing: 2) {
            if description.isEmpty {
                Text(process.command)
                    .monospaced()
                    .lineLimit(expanded ? nil : 1)
            } else {
                Text(description)
                    .lineLimit(expanded ? nil : 1)
                if expanded {
                    Text(process.command)
                        .monospaced()
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }
        }
        .foregroundStyle(finished ? .secondary : .primary)
    }
}

// StatusIcon is a process's status as an icon: a spinner while it runs, an
// orange one while it stops, and a mark once it has finished.
private struct StatusIcon: View {
    let status: ProcessStatus

    var body: some View {
        Group {
            switch status {
            case .running: ProgressView().controlSize(.small).tint(.secondary)
            case .stopping: ProgressView().controlSize(.small).tint(.orange)
            case .exited: Image(systemName: "checkmark").foregroundStyle(.green)
            case .failed: Image(systemName: "xmark").foregroundStyle(.red)
            case .stopped: Image(systemName: "stop.fill").foregroundStyle(.secondary)
            }
        }
        .frame(width: 16)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(status.label)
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
