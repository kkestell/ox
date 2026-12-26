import Foundation

// Where sessions stand in their Git repositories, and how the apps show what changed there.
// `web/src/web/repositories.ts` is the web client's.

/// Every repository `urd` told of.
struct Repositories {
    private struct Seen {
        let repository: Repository
        let scan: Int
    }

    /// By ID.
    private var seen: [String: Seen] = [:]

    mutating func put(_ repository: Repository, scan: Int) {
        seen[repository.id] = repository.checkouts.isEmpty ? nil : Seen(repository: repository, scan: scan)
    }

    /// The checkout that `directory` is in, the innermost if one holds another.
    func place(of directory: String) -> Place? {
        var found: (seen: Seen, checkout: Checkout)?
        for seen in seen.values {
            for checkout in seen.repository.checkouts
            where directory == checkout.path || directory.hasPrefix(checkout.path + "/") {
                if checkout.path.utf8.count > found?.checkout.path.utf8.count ?? 0 { found = (seen, checkout) }
            }
        }
        return found.map { place($0.checkout, in: $0.seen) }
    }

    private func place(_ checkout: Checkout, in seen: Seen) -> Place {
        Place(checkout: checkout, repository: seen.repository.id, base: seen.repository.base, scan: seen.scan)
    }

    /// The checkouts with unfinished work that no session works in but archived ones, by the
    /// workspace to list each in: the one of its repository's main checkout, or else the
    /// repository's first.
    func strays(_ workspaces: [WorkspaceSessions]) -> [String: [Place]] {
        let working = workspaces.flatMap(\.sessions).flatMap { $0.flattened() }.map(\.session)
        let shown = Set(working.filter { !$0.archived }.compactMap { place(of: $0.directory)?.checkout.path })
        var homes: [String: String] = [:]
        for workspace in workspaces {
            guard let place = place(of: workspace.id) else { continue }
            let main = seen[place.repository]?.repository.checkouts.first
            if place.checkout == main || homes[place.repository] == nil { homes[place.repository] = workspace.id }
        }
        var strays: [String: [Place]] = [:]
        for (repository, workspace) in homes.sorted(by: { $0.key < $1.key }) {
            let seen = seen[repository]!
            strays[workspace, default: []] += seen.repository.checkouts.map { place($0, in: seen) }
                .filter { $0.unfinished && !shown.contains($0.checkout.path) }
        }
        return strays
    }
}

/// A checkout, as `urd` last saw its repository.
public struct Place: Sendable, Equatable {
    public let checkout: Checkout
    /// Its repository's ID.
    let repository: String
    /// The repository's default branch, if it has one.
    public let base: String?
    let scan: Int

    /// How many commits it has that the default branch does not, or `nil` if none.
    public var unmerged: String? {
        guard checkout.unmerged > 0, let base else { return nil }
        return "\(checkout.unmerged) \(checkout.unmerged == 1 ? "commit" : "commits") not in \(base)"
    }

    /// Whether it has work that is not in the default branch.
    public var unfinished: Bool { checkout.changed || checkout.unmerged > 0 }

    /// The comparison to open its changes with, one that has some.
    public var firstComparison: Comparison {
        !checkout.changed && checkout.unmerged > 0 ? .branch : .uncommitted
    }
}

extension FileDiff.Hunk {
    /// Its lines, each by its number in the file that has it.
    public var diffLines: [DiffLine] {
        var (before, after) = (old, new)
        return lines.map { line in
            // Its first scalar, as a character can take in a mark that follows.
            let text = String(line.unicodeScalars.dropFirst())
            switch line.unicodeScalars.first {
            case "-":
                before += 1
                return DiffLine(kind: .removed, number: before - 1, text: text)
            case "+":
                after += 1
                return DiffLine(kind: .added, number: after - 1, text: text)
            default:
                (before, after) = (before + 1, after + 1)
                return DiffLine(kind: .same, number: after - 1, text: text)
            }
        }
    }
}
