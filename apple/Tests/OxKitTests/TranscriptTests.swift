import Foundation
import Testing
@testable import OxKit

private let epoch = Date(timeIntervalSince1970: 1_000_000)

// conversation is one oxd begins with, of items at the positions from first on.
private func conversation(_ items: [Any], first: Int = 0) -> Conversation {
    var conversation = Conversation()
    for (index, value) in items.enumerated() { conversation.add(response("item", item(first + index, value))) }
    return conversation
}

@MainActor
private func live(_ items: [Any], first: Int = 0) -> LiveTranscript {
    LiveTranscript(conversation(items, first: first))
}

private func appended(_ position: Int, _ text: String, complete: Bool = false) -> Response {
    response("append", ["position": position, "text": text, "complete": complete])
}

private func ran(_ call: String, work: Int = 1, printed: String) -> Response {
    let ended: [String: Any] = ["ended": ["exit": ["code": 0], "stopped": false, "at": 1000]]
    return response("called", [
        "work": work, "call": call, "output": ["type": "ran", "process": process("p", ended), "printed": printed],
    ])
}

@MainActor
private func kinds(_ live: LiveTranscript) -> [String] {
    live.rows.map { String("\($0.kind)".prefix { $0 != "(" }) }
}

@MainActor
private func calls(_ live: LiveTranscript) -> [ToolCall] {
    live.rows.compactMap { if case .tool(let call) = $0.kind { call } else { nil } }
}

private func printed(_ call: ToolCall?) -> String? {
    if case .ran(_, let printed)? = call?.output { printed } else { nil }
}

@MainActor
@Suite struct TranscriptTests {
    @Test func messagesShowByWhoSentThem() {
        let pull = "https://github.com/o/r/pull/7"
        let ended: [String: Any] = ["Command": ["description": "Build", "exit": ["code": 2], "stopped": false]]
        func job(_ exit: Any) -> [String: Any] { ["Job": ["job": 1, "description": "Watch", "exit": exit]] }
        let transcript = live([
            ["Message": message("Go.")], ["Message": message("Done.", from: ["Session": "review"])],
            ["Message": message("Restarted.", from: "Ox")], ["Message": message("make: error", from: ended)],
            ["Message": message("See.", images: ["i1", "i2"])], ["Message": message(" \n", images: ["i3"])],
            ["Message": message("It was merged.", from: ["PullRequest": ["url": pull, "account": "me"]])],
            ["Message": message("red", from: job(["code": 1]))], ["Message": message("It is gone.", from: job(NSNull()))],
        ])
        #expect(transcript.rows.map(\.kind) == [
            .input("Go."),
            .received(from: "review", text: "Done."),
            .notice("Restarted."),
            .ended(EndedCommand(description: "Build", exit: .code(2), stopped: false, printed: "make: error")),
            .input("See."),
            .inputImages(["i1", "i2"], first: false),
            .inputImages(["i3"], first: true),
            .news(url: pull, "It was merged."),
            .job(JobMessage(description: "Watch", exit: .code(1), text: "red")),
            .job(JobMessage(description: "Watch", exit: nil, text: "It is gone.")),
        ])
        #expect(Set(transcript.rows.map(\.id)).count == transcript.rows.count)
    }

    @Test func onlyATurnThatDidNotCompleteShowsItsEnd() {
        let transcript = live(["Completed", "Interrupted", "Truncated", ["Failed": "Rate limit reached"]].map { ["Outcome": $0] })
        #expect(transcript.rows.map(\.kind) == [
            .notice("Interrupted"), .notice("Output limit reached"), .error("Rate limit reached"),
        ])
        #expect(transcript.failed)
        #expect(!live([["Outcome": ["Failed": "x"]], ["Message": message("Again.")]]).failed)
    }

    @Test func replyClosesIntoChunksAsItStreams() {
        let transcript = live([["Message": message("Go.")], said("One.\n\nTw", complete: false)])
        #expect(transcript.rows.dropFirst().map(\.kind) == [.replyTail("One.\n\nTw")])
        transcript.apply([appended(1, "o.\n")])
        #expect(transcript.rows.dropFirst().map(\.kind) == [
            .reply([.paragraph(AttributedString("One."))]), .replyTail("Two.\n"),
        ])
        transcript.apply([appended(1, "", complete: true)])
        #expect(transcript.rows.dropFirst().map(\.kind) == [
            .reply([.paragraph(AttributedString("One."))]), .reply([.paragraph(AttributedString("Two."))]),
        ])
    }

    @Test func everyReplyRowCopiesTheOriginalMarkdownSoFar() {
        let start = "## Title\n\n**Bold** and [link](https://example.org)\n\n```swift\n"
        let transcript = live([said("Thought", thinking: true), said(start, complete: false)], first: 8)
        #expect(transcript.replyMarkdown(for: transcript.rows[0].id) == nil)
        let heading = transcript.rows[1].id
        transcript.apply([appended(9, "let x = 1")])
        #expect(transcript.replyMarkdown(for: heading) == start + "let x = 1")
        transcript.apply([appended(9, "\n```\n", complete: true)])
        transcript.prepend(conversation([said("Earlier")], first: 7))
        for row in transcript.rows.dropFirst(2) {
            #expect(transcript.replyMarkdown(for: row.id) == start + "let x = 1\n```\n")
        }
    }

    @Test func aChangeKeepsTheRowsItLeavesAlone() {
        let transcript = live([said("Think", thinking: true, complete: false), said("Reply.")])
        let rows = transcript.rows
        transcript.apply([appended(0, "ing.")])
        #expect(transcript.rows.map(ObjectIdentifier.init) == rows.map(ObjectIdentifier.init))
        #expect(rows.map(\.kind) == [.reasoning("Thinking."), .reply([.paragraph(AttributedString("Reply."))])])
    }

    @Test func aCallSettlesWithWhatItDid() {
        let transcript = live([called("a", "Running")])
        #expect(transcript.toolRunning)
        // What a call did can come before the item that ends it, or before
        // the item itself.
        transcript.apply([
            ran("a", printed: "a"), response("item", item(0, called("a", result: [["type": "text", "text": "ok"]]))),
            ran("b", printed: "b"), response("item", item(1, called("b", "Failed"))),
        ])
        #expect(!transcript.toolRunning)
        #expect(calls(transcript).map(\.status) == [.done, .failed])
        #expect(calls(transcript).map(printed) == ["a", "b"])
        #expect(calls(transcript)[0].result == "ok")
    }

    // Agents can use a call's ID again in a later turn.
    @Test func aCallIsNamedByItsTurnToo() {
        let transcript = live([called("a"), ["Outcome": "Completed"]])
        transcript.apply([response("item", item(2, called("a"), work: 2)), ran("a", work: 2, printed: "two")])
        #expect(calls(transcript).map(printed) == [nil, "two"])
    }

    @Test func aCallThatNeverRanOrIsUnknownIsCancelled() {
        #expect(calls(live([called("a", "NotRun"), called("b", "Unknown")])).map(\.status) == [.cancelled, .cancelled])
    }

    @Test func earlierEntriesGoBeforeThoseHeld() {
        let transcript = live([said("C."), said("D.")], first: 2)
        #expect(transcript.hasEarlier)
        let held = transcript.rows
        // A page that doesn't join what is held is out of date.
        transcript.prepend(conversation([said("A.")]))
        #expect(transcript.rows.count == 2)
        transcript.prepend(conversation([said("A."), called("b")]))
        #expect(kinds(transcript) == ["reply", "tool", "reply", "reply"])
        #expect(transcript.rows.suffix(2).map(ObjectIdentifier.init) == held.map(ObjectIdentifier.init))
        #expect(transcript.prepended == 2)
        #expect(!transcript.hasEarlier)
        transcript.apply([ran("b", printed: "b"), appended(9, "Past the end."), response("item", item(4, said("E.")))])
        #expect(printed(calls(transcript).first) == "b")
        #expect(transcript.rows.count == 5)
    }

    // Reading a conversation again after a reconnect keeps the rows in place.
    @Test func loadingAgainKeepsTheEntriesThatStillJoin() {
        let transcript = live([said("A."), said("B."), said("C", complete: false)])
        let rows = transcript.rows
        transcript.load(conversation([said("C."), said("D.")], first: 2))
        #expect(transcript.rows.prefix(3).map(ObjectIdentifier.init) == rows.map(ObjectIdentifier.init))
        #expect(transcript.rows.count == 4)
        #expect(!transcript.hasEarlier)
        transcript.load(conversation([said("Z.")], first: 9))
        #expect(transcript.rows.count == 1, "a gap drops what came before it")
        #expect(transcript.hasEarlier)
    }

    @Test func approvalsAndPromptsAreReplacedWhole() {
        let transcript = live([])
        let approval: [String: Any] = [
            "id": "x", "call": "a", "tool": "shell", "path": "/w", "arguments": ["command": "ls"],
        ]
        transcript.apply([
            response("approvals", ["approvals": [approval]]),
            response("waiting", ["prompts": [["id": 1, "message": message("Next."), "queued": true]]]),
        ])
        #expect(transcript.approvals.map(\.call) == ["a"])
        #expect(transcript.waiting.map(\.message.text) == ["Next."])
        transcript.apply([response("approvals", ["approvals": []]), response("waiting", ["prompts": []])])
        #expect(transcript.approvals.isEmpty && transcript.waiting.isEmpty)
    }

    @Test func usageReadingsShowUseAndTimeToReset() {
        let limit = { (seconds: Int, percent: Double, left: TimeInterval) in
            UsageLimit(seconds: seconds, usedPercent: percent, resetsAt: epoch + left)
        }
        #expect(limit(18000, 50, 9000).name == "5h")
        #expect(limit(604800, 50, 9000).name == "7d")
        #expect(limit(18000, 50, 9000).longName == "5-hour")
        #expect(limit(604800, 50, 9000).longName == "Weekly")
        #expect(limit(18000, 150, 9000).usedFraction == 1)
        #expect(limit(18000, 50, 9000).elapsedFraction(at: epoch) == 0.5)
        #expect(limit(18000, 52.4, 9000).reading(at: epoch) == .current(percent: 52, pace: nil, left: "2h 30m"))
        #expect(limit(604800, 3, 6 * 86400 + 9 * 3600 + 120).reading(at: epoch) == .current(percent: 3, pace: nil, left: "6d 9h"))
        #expect(limit(18000, 50, 20).reading(at: epoch) == .current(percent: 50, pace: .veryUnder, left: "1m"))
        #expect(limit(18000, 50, 0).reading(at: epoch) == .reset)
    }

    // Halfway through a window, use is paced by how far it runs from 50%.
    @Test(arguments: [
        (20.0, UsageLimit.Pace.veryUnder), (35, .under), (45, nil), (55, nil), (65, .over), (80, .veryOver),
    ] as [(Double, UsageLimit.Pace?)])
    func usagePaceComparesUseWithTimePassed(used: Double, pace: UsageLimit.Pace?) {
        let reading = UsageLimit(seconds: 18000, usedPercent: used, resetsAt: epoch + 9000).reading(at: epoch)
        #expect(reading == .current(percent: Int(used), pace: pace, left: "2h 30m"))
    }

    @Test(arguments: [
        ("Plan the change.", "Plan the change.", ""),
        ("\n  **Planning**  \n\nRead the file.\nThen edit it.\n", "Planning", "Read the file.\nThen edit it."),
        (" \n", "", ""),
    ])
    func excerptSplitsAtTheFirstLine(text: String, first: String, rest: String) {
        let excerpt = Excerpt(text)
        #expect(String(excerpt.first.characters) == first)
        #expect(excerpt.rest == rest)
    }
}
