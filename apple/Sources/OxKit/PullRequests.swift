import Foundation

/// The pull requests of a group, under what it asks of the user.
public struct PullGroup: Sendable, Equatable {
    public let group: PullRequest.Group
    public let pulls: [PullRequest]

    public var title: String {
        switch group {
        case .fix: "Your pull requests to fix"
        case .replies: "Replies and re-reviews"
        case .merge: "Ready to merge"
        case .review: "Reviews to do"
        case .waiting: "Waiting on others"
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
}

/// What GitHub calls the pull request at `url`, such as `owner/name#7`, linked to it.
public func pullLink(_ url: String) -> AttributedString {
    let parts = url.split(separator: "/")
    var name = AttributedString("\(parts[2])/\(parts[3])#\(parts[5])")
    name.link = URL(string: url)
    return name
}
