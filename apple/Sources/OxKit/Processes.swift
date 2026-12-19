import Foundation

public extension ShellProcess {
    // finishedAt is when the process ended, nil while it runs or stops.
    var finishedAt: Date? {
        if case .ended(_, let at) = state { at } else { nil }
    }

    var finished: Bool { finishedAt != nil }
}

// processGroups splits processes into the running ones, stopping included,
// in oxd's order, and the finished ones, latest finish first.
public func processGroups(_ processes: [ShellProcess]) -> (running: [ShellProcess], finished: [ShellProcess]) {
    (
        processes.filter { !$0.finished },
        processes.filter(\.finished).sorted { $0.finishedAt! > $1.finishedAt! }
    )
}

// ProcessStatus is what a process's row shows of its state.
public enum ProcessStatus: Sendable, Equatable {
    case running, stopping, exited, failed, stopped

    public var label: String {
        switch self {
        case .running: "Running"
        case .stopping: "Stopping"
        case .exited: "Exited"
        case .failed: "Failed"
        case .stopped: "Stopped"
        }
    }
}

// processStatus is stopped for a process a stop ended, exited for a zero
// exit, and failed for any other end.
public func processStatus(_ process: ShellProcess) -> ProcessStatus {
    switch process.state {
    case .waiting, .background: .running
    case .stopping: .stopping
    case .ended(let termination, _):
        termination.stopped ? .stopped : termination.kind == .exit(0) ? .exited : .failed
    }
}

// processBadgeDelay keeps short commands out of the badges: a process counts
// once it has run this long.
private let processBadgeDelay: TimeInterval = 5

// processBadge counts the starts at least processBadgeDelay before now, and
// gives when each of the others crosses it, soonest first.
public func processBadge(_ starts: [Date], now: Date) -> (count: Int, upcoming: [Date]) {
    let crossings = starts.map { $0.addingTimeInterval(processBadgeDelay) }
    return (crossings.count { $0 <= now }, crossings.filter { $0 > now }.sorted())
}

// formatElapsed is whole seconds as "7s", "3m 7s", or "1h 3m 7s".
public func formatElapsed(_ interval: TimeInterval) -> String {
    let seconds = max(0, Int(interval))
    let minutes = seconds / 60
    let tail = "\(seconds % 60)s"
    guard minutes > 0 else { return tail }
    let rest = "\(minutes % 60)m \(tail)"
    return minutes < 60 ? rest : "\(minutes / 60)h \(rest)"
}
