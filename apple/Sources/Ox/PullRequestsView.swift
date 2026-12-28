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
            if known.pulls.isEmpty, known.problems.isEmpty {
                ContentUnavailableView(
                    "No Pull Requests", systemImage: "checkmark.circle",
                    description: Text("Those that concern the accounts signed in to the GitHub CLI show here."))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(known.problems, id: \.self) { problem in
                            Label(problem, systemImage: "exclamationmark.triangle")
                                .font(.callout)
                                .foregroundStyle(.secondary)
                                .padding(.vertical, 6)
                        }
                        ForEach(known.groups, id: \.group) { group in
                            Text(group.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.vertical, 6)
                            VStack(spacing: 0) {
                                ForEach(group.pulls, id: \.key) { pull in
                                    PullRow(store: store, pull: pull, detail: known.detail(of: pull))
                                }
                            }
                            .padding(.bottom, 12)
                        }
                    }
                    // The column a session's transcript has.
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
                    .frame(maxWidth: 800, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .accessibilityLabel("Pull requests")
            }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

extension PullRequest {
    // key tells it from the others listed, which another account can share.
    fileprivate var key: [String] { [account, url] }
}

// PullRow is a pull request, marked as its session is in the sidebar. It opens
// what the store finds for it, and the button at its end opens GitHub.
private struct PullRow: View {
    let store: Store
    let pull: PullRequest
    let detail: String
    @Environment(\.openURL) private var openURL

    var body: some View {
        let target = store.target(of: pull)
        let unread = if case .session(let session) = target { store.isUnread(session.id) } else { false }
        HStack(spacing: 6) {
            Button {
                if target == .gitHub { openGitHub() } else { store.open(pull) }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    // The text puts the mark beside the title's first line.
                    Text(verbatim: "0").hidden()
                        .frame(width: leadWidth)
                        .overlay { lead(target) }
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(pull.title)
                                .fontWeight(unread ? .semibold : nil)
                                .lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if unread { UnreadMark().accessibilityLabel("Unread") }
                        }
                        Text(detail)
                            .font(.tool)
                            .foregroundStyle(.secondary)
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 6)
                .contentShape(Rectangle())
            }
            .accessibilityIdentifier("pull-request")
            Button(action: openGitHub) {
                Image(systemName: "arrow.up.forward.square")
                    .font(iconFont)
                    .foregroundStyle(.secondary)
                    .frame(width: buttonSize, height: buttonSize, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .help("Open on GitHub")
            .accessibilityLabel("Open \(pull.title) on GitHub")
        }
        .font(rowFont)
        .buttonStyle(.plain)
    }

    @ViewBuilder private func lead(_ target: PullTarget) -> some View {
        switch target {
        case .session(let session): StatusDot(session: session)
        case .draft: LeadIcon(symbol: "doc").accessibilityLabel("Draft")
        case .new, .gitHub: LeadIcon(symbol: "arrow.triangle.pull").accessibilityHidden(true)
        }
    }

    private func openGitHub() {
        if let url = URL(string: pull.url) { openURL(url) }
    }

#if os(macOS)
    private let buttonSize: CGFloat = 32
#else
    private let buttonSize: CGFloat = 44
#endif
}
