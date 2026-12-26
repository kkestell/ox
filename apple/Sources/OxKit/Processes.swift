import Foundation

extension ShellProcess {
    // finishedAt is when the process ended, nil while it runs or stops.
    public var finishedAt: Date? {
        if case .ended(_, _, let at) = state { at } else { nil }
    }

    public var finished: Bool { finishedAt != nil }

    // status is what the process's icon shows.
    public var status: ToolCall.Status {
        switch state {
        case .waiting, .background, .stopping: .running
        case .ended(_, stopped: true, _): .cancelled
        case .ended(let exit, _, _): exit == .code(0) ? .done : .failed
        }
    }

    // The expanded process row shows status and elapsed time.
    public func detail(now: Date) -> String {
        let elapsed = (finishedAt ?? now).timeIntervalSince(startedAt)
        let duration = elapsed < 1 ? "<1s" : formatElapsed(elapsed)
        return "\(status(of: state)) · \(duration)"
    }

    private func status(of state: State) -> String {
        switch state {
        case .waiting: "Running"
        case .background: "Background"
        case .stopping: "Stopping"
        case .ended(let exit, let stopped, _):
            (stopped ? "Stopped · " : "") + {
                switch exit {
                case .code(let code): "Exit \(code)"
                case .signal(let signal): "Signal \(signal)"
                }
            }()
        }
    }
}

// processGroups splits processes into the running ones, stopping included,
// in oxd's order, and the finished ones, latest finish first.
public func processGroups(_ processes: [ShellProcess]) -> (running: [ShellProcess], finished: [ShellProcess]) {
    (
        processes.filter { !$0.finished },
        processes.filter(\.finished).sorted { $0.finishedAt! > $1.finishedAt! }
    )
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
