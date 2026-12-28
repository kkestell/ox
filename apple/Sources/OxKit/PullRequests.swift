import Foundation

/// The pull requests of a group, under what it asks of the user.
public struct PullGroup: Sendable, Equatable {
    public let group: PullRequest.Group
    public let pulls: [PullRequest]

    public var title: String {
        switch group {
        case .fix: "Yours to Fix"
        case .replies: "Replies and Re-reviews"
        case .merge: "Ready to Merge"
        case .review: "Reviews to Do"
        case .waiting: "Waiting on Others"
        }
    }
}

extension PullRequests {
    /// The groups that have any, the most pressing first.
    public var groups: [PullGroup] {
        PullRequest.Group.allCases
            .map { group in PullGroup(group: group, pulls: pulls.filter { $0.group == group }) }
            .filter { !$0.pulls.isEmpty }
    }

    /// How many need the user. One that concerns two of the user's accounts counts once.
    public var needing: Int {
        Set(pulls.filter { $0.group != .waiting }.map(\.url)).count
    }

    /// What is known of `pull` beside its title: its name, its people and why it is listed.
    public func detail(of pull: PullRequest) -> String {
        [
            pullName(pull.url), pull.author == pull.account ? nil : pull.author,
            severalAccounts ? "as \(pull.account)" : nil, pull.reason,
        ].compactMap(\.self).joined(separator: " · ")
    }

    /// The first prompt of a session for `pull`, for the user to add to. It names the account when
    /// several are concerned, since the agent has to pick one.
    func prompt(for pull: PullRequest) -> String {
        let task = pull.author == pull.account ? pull.url : "Review \(pull.url)"
        return severalAccounts ? "\(task) as \(pull.account)" : task
    }

    private var severalAccounts: Bool { Set(pulls.map(\.account)).count > 1 }
}

/// What the app opens for a pull request.
public enum PullTarget: Sendable, Equatable {
    case session(Session)
    case draft(String)
    /// A new draft in a workspace.
    case new(workspace: String)
    case gitHub
}

/// What GitHub calls the pull request at `url`, such as `owner/name#7`.
public func pullName(_ url: String) -> String {
    let parts = url.split(separator: "/")
    return "\(parts[2])/\(parts[3])#\(parts[5])"
}
