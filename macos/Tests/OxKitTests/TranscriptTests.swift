import Foundation
import Testing
@testable import OxKit

private func updates(_ lines: [String]) -> [Update] {
    lines.compactMap {
        if case .update(_, let update)? = try! decodeLine(Data($0.utf8), kinds: { _ in nil }) { return update }
        return nil
    }
}

private func built(_ updates: [Update]) -> Transcript {
    var transcript = Transcript()
    for update in updates { transcript.apply(update) }
    return transcript
}

private func tools(_ transcript: Transcript) -> [Tool.Outcome] {
    transcript.rows.compactMap { if case .tool(let tool) = $0.kind { tool.outcome } else { nil } }
}

private let prompt = Update.prompt(Input(messageID: "m", text: "Go."))

@Suite struct TranscriptTests {
    @Test func historyAndStreamBuildTheSameRows() throws {
        let streamed = built(updates(fixture("stream.jsonl")))
        let snapshot = try JSONDecoder().decode(
            Snapshot.self, from: try JSONSerialization.data(withJSONObject: json(fixture("get.jsonl")[0])["result"]!))
        let loaded = Transcript(snapshot: snapshot)
        #expect(streamed.rows == loaded.rows)
        #expect(streamed.queued == loaded.queued)
        let kinds = loaded.rows.map {
            switch $0.kind {
            case .input: "input"
            case .reasoning: "reasoning"
            case .tool: "tool"
            case .reply: "reply"
            case .replyTail: "tail"
            case .error: "error"
            }
        }
        #expect(kinds.first == "input")
        #expect(kinds.contains("reasoning"))
        #expect(kinds.filter { $0 == "reply" }.count > 3)
        #expect(!kinds.contains("tail"))
        #expect(tools(loaded) == [.done])
    }

    @Test func toolResultSettlesItsTool() {
        let transcript = built([
            prompt,
            .toolUse(id: "a", label: "Bash", summary: "ls"),
            .toolUse(id: "b", label: "Read", summary: "x"),
            .toolResult(id: "b", isError: true),
            .toolResult(id: "a", isError: false),
        ])
        #expect(tools(transcript) == [.done, .failed])
    }

    @Test(arguments: [Update.result(isError: false, text: "ok"), .parked, .exited("killed")])
    func endStopsRunningTools(end: Update) {
        let transcript = built([
            prompt,
            .toolUse(id: "a", label: "Bash", summary: "ls"),
            .toolResult(id: "a", isError: false),
            .toolUse(id: "b", label: "Bash", summary: "sleep"),
            end,
        ])
        #expect(tools(transcript) == [.done, .stopped])
    }

    @Test func errorsAddRows() {
        let transcript = built([
            prompt,
            .textDelta("Working"),
            .result(isError: true, text: "Interrupted"),
            .result(isError: false, text: "not shown"),
            .exited("claude exited: signal 9"),
        ])
        #expect(transcript.rows.map(\.kind) == [
            .input(header: nil, chunk: [.paragraph(AttributedString("Go."))], first: true),
            .reply([.paragraph(AttributedString("Working"))]),
            .error("Interrupted"),
            .error("claude exited: signal 9"),
        ])
    }

    @Test func queueFollowsPrompts() {
        let a = Input(messageID: "a", text: "A")
        let b = Input(messageID: "b", text: "B")
        let c = Input(messageID: "c", text: "C")
        var transcript = Transcript(snapshot: Snapshot(queued: [a], history: []))
        transcript.apply(.promptQueued(b))
        transcript.apply(.promptQueued(c))
        #expect(transcript.queued == [a, b, c])
        transcript.apply(.prompt(a))
        transcript.apply(.promptCancelled(messageID: "c"))
        #expect(transcript.queued == [b])
    }

    @Test func messagesAndReportsHaveHeaders() {
        let transcript = built([
            .prompt(Input(messageID: "m", text: "Hello.", fromLabel: "Planner")),
            .prompt(Input(messageID: "r", text: "", reports: [
                Input.Report(fromLabel: "Child", text: "Done.\n\n# Notes\n"),
                Input.Report(fromLabel: "Other", text: "Failed."),
            ])),
        ])
        #expect(transcript.rows.map(\.kind) == [
            .input(header: "Planner", chunk: [.paragraph(AttributedString("Hello."))], first: true),
            .input(header: "Child", chunk: [.paragraph(AttributedString("Done."))], first: true),
            .input(header: nil, chunk: [.heading(1, AttributedString("Notes"))], first: false),
            .input(header: "Other", chunk: [.paragraph(AttributedString("Failed."))], first: false),
        ])
    }

    @Test func replyClosesIntoChunksAsItStreams() {
        var transcript = built([prompt, .textDelta("One.\n\nTw")])
        #expect(transcript.rows.dropFirst().map(\.kind) == [.replyTail("One.\n\nTw")])
        transcript.apply(.textDelta("o.\n"))
        #expect(transcript.rows.dropFirst().map(\.kind) == [
            .reply([.paragraph(AttributedString("One."))]),
            .replyTail("Two.\n"),
        ])
        transcript.apply(.reasoningDelta("Next"))
        transcript.apply(.reasoningDelta(" step"))
        #expect(transcript.rows.dropFirst().map(\.kind) == [
            .reply([.paragraph(AttributedString("One."))]),
            .reply([.paragraph(AttributedString("Two."))]),
            .reasoning("Next step"),
        ])
        #expect(transcript.rows.map(\.id) == Array(0..<4))
    }

    @Test func approvalsAppendDeduplicateAndEnd() {
        func ask(_ id: String) -> Update { .approval(Approval(id: id, tool: "Bash", input: ["command": .string(id)])) }
        var transcript = built([ask("a"), ask("b"), ask("a")])
        #expect(transcript.approvals.map(\.id) == ["a", "b"])
        transcript.apply(.approvalEnded("a"))
        #expect(transcript.approvals.map(\.id) == ["b"])
        transcript.apply(.approvalEnded("b"))
        transcript.apply(.approvalEnded("b"))
        #expect(transcript.approvals.isEmpty)
    }

    @Test func snapshotApprovalsWinOverReplayedHistory() {
        let kept = Approval(id: "kept", tool: "Bash", input: [:])
        let snapshot = Snapshot(queued: [], history: [.approval(Approval(id: "gone", tool: "Bash", input: [:]))], approvals: [kept])
        #expect(Transcript(snapshot: snapshot).approvals == [kept])
    }
}
