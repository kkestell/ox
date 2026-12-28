import OxKit
import SwiftUI

// PullRequestsView is the pull requests that concern the user, by what they ask
// of them.
struct PullRequestsView: View {
    let store: Store

    var body: some View {
        content.safeAreaInset(edge: .top, spacing: 0) { DetailStatus(store: store) }
    }

    @ViewBuilder private var content: some View {
        if store.listing == nil {
            NoListing(store: store, title: "Can’t Connect to oxd")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let known = store.pullRequests {
            let accounts = Set(known.pulls.map(\.account))
            List {
                ForEach(known.problems, id: \.self) { problem in
                    Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                }
                ForEach(known.groups, id: \.group) { group in
                    Section(group.title) {
                        ForEach(group.pulls, id: \.key) { pull in
                            PullRow(store: store, pull: pull, showsAccount: accounts.count > 1)
                        }
                    }
                }
            }
            .overlay {
                if known.pulls.isEmpty, known.problems.isEmpty {
                    ContentUnavailableView(
                        "No Pull Requests", systemImage: "checkmark.circle",
                        description: Text("Those that concern the accounts signed in to the GitHub CLI show here."))
                }
            }
        } else {
            ContentUnavailableView(
                "Checking GitHub…", systemImage: "arrow.triangle.pull",
                description: Text("Ox reads your pull requests with the GitHub CLI."))
        }
    }
}

extension PullRequest {
    // key tells it from the others listed, which another account can share.
    fileprivate var key: [String] { [account, url] }
}

// PullRow is a pull request. Its title opens the session whose agent opened it,
// or GitHub if there is none.
private struct PullRow: View {
    let store: Store
    let pull: PullRequest
    // showsAccount is whether to tell which of the user's accounts it concerns.
    let showsAccount: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let session = pull.session, store.listing?.sessions[session] != nil {
                Button(pull.title) { store.select(session) }
                    .buttonStyle(.plain)
                    .help("Open Session")
            } else if let url = URL(string: pull.url) {
                Link(pull.title, destination: url)
                    .buttonStyle(.plain)
                    .foregroundStyle(.primary)
            }
            Text(about)
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pull-request")
    }

    private var about: AttributedString {
        let author = pull.author == pull.account ? "" : " by \(pull.author)"
        let account = showsAccount ? " · \(pull.account)" : ""
        return pullLink(pull.url) + AttributedString("\(author)\(account) · \(pull.reason)")
    }
}
