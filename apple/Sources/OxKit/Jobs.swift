import Foundation

/// Why a session's jobs don't run.
public enum JobHold: Sendable, Equatable {
    case archived
    /// The user stopped its last turn, or that failed.
    case stopped
}

extension Job {
    /// When it runs, next runs and last ran, a line for each. `web/src/web/jobRows.ts` is the web
    /// client's.
    public func details(_ hold: JobHold?) -> [String] {
        [schedule, next(hold), lastRun]
    }

    private func next(_ hold: JobHold?) -> String {
        switch hold {
        case .archived: "On hold while archived"
        case .stopped: "On hold until you send a prompt"
        case nil: "Next run \(time(next))"
        }
    }

    private var lastRun: String {
        if running { return "Running now" }
        guard let last else { return "No run yet" }
        let how =
            switch last.exit {
            case .code(let code): "Exit \(code)"
            case .signal(let signal): "Signal \(signal)"
            }
        return "Last run \(time(last.at)) · \(how)"
    }

    private func time(_ date: Date) -> String { date.formatted(date: .abbreviated, time: .shortened) }
}
