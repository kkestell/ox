import Foundation

extension UsageLimit {
    /// How use compares with the share of the limit's time that has passed: under leaves allowance
    /// unused at the reset, and over runs out before it.
    public enum Pace: Sendable, Equatable {
        case veryUnder, under, over, veryOver
    }

    /// A limit at a moment, or that it has reset since it was read.
    public enum Reading: Sendable, Equatable {
        case current(percent: Int, pace: Pace?, left: String)
        case reset
    }

    /// How long it lasts, such as "5h" or "7d".
    public var name: String { compact(seconds, units: 1) }

    /// Its readable name, such as "5-hour" or "Weekly".
    public var longName: String {
        let short = name
        if short == "7d" { return "Weekly" }
        if short.hasSuffix("h") { return "\(short.dropLast())-hour" }
        return short
    }

    /// How much is used of a limit at `now`, such as "5h 78%".
    public func summary(at now: Date) -> String {
        switch reading(at: now) {
        case .reset: "\(name) reset"
        case .current(let percent, _, _): "\(name) \(percent)%"
        }
    }

    /// The share used, from 0 to 1.
    public var usedFraction: Double { min(max(usedPercent / 100, 0), 1) }

    /// The share of its time passed at `now`, from 0 to 1.
    public func elapsedFraction(at now: Date) -> Double {
        let left = Int(resetsAt.timeIntervalSince(now).rounded(.up))
        guard left > 0 else { return 1 }
        return Double(max(seconds - left, 0)) / Double(seconds)
    }

    /// The limit at `now`. Use within 10 points of the share of time passed has no pace, and use 25
    /// points or more off it is very under or very over.
    public func reading(at now: Date) -> Reading {
        let left = Int(resetsAt.timeIntervalSince(now).rounded(.up))
        guard left > 0 else { return .reset }
        let ahead = usedPercent - 100 * elapsedFraction(at: now)
        let pace: Pace? =
            switch ahead {
            case ...(-25): .veryUnder
            case ...(-10): .under
            case 25...: .veryOver
            case 10...: .over
            default: nil
            }
        return .current(percent: Int(usedPercent.rounded()), pace: pace, left: compact(max(left, 60), units: 2))
    }
}

/// `seconds` in days, hours and minutes, at most `units` of them from the largest nonzero one, such
/// as "6d 9h" or "44m".
private func compact(_ seconds: Int, units: Int) -> String {
    let parts = [(seconds / 86400, "d"), (seconds % 86400 / 3600, "h"), (seconds % 3600 / 60, "m")]
    guard let first = parts.firstIndex(where: { $0.0 > 0 }) else { return "0m" }
    return parts[first...].prefix(units).filter { $0.0 > 0 }.map { "\($0.0)\($0.1)" }.joined(separator: " ")
}
