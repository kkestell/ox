import Foundation
import Testing
@testable import OxKit

private func updates(_ lines: [String]) -> [Timed] {
    lines.compactMap {
        if case .update(_, let update, let time)? = try! decodeLine(Data($0.utf8), kinds: { _ in nil }) {
            return Timed(update, at: time)
        }
        return nil
    }
}

private let epoch = Date(timeIntervalSince1970: 1_000_000)

// built applies updates one second apart, starting at epoch.
private func built(_ updates: [Update]) -> Transcript {
    built(updates.enumerated().map { Timed($1, at: epoch + TimeInterval($0)) })
}

private func built(_ updates: [Timed]) -> Transcript {
    var transcript = Transcript()
    for entry in updates { transcript.apply(entry.update, at: entry.time) }
    return transcript
}

// work is the transcript's work groups, in order.
private func groups(_ transcript: Transcript) -> [Work] {
    transcript.rows.compactMap { if case .work(let work) = $0.kind { work } else { nil } }
}

private func kinds(_ rows: [Row]) -> [String] {
    rows.map {
        switch $0.kind {
        case .input: "input"
        case .inputImages: "images"
        case .reasoning: "reasoning"
        case .tool: "tool"
        case .reply: "reply"
        case .replyTail: "tail"
        case .error: "error"
        case .work: "work"
        }
    }
}

// allIDs is every row's id, inside groups too.
private func allIDs(_ rows: [Row]) -> [Int] {
    rows.flatMap { row -> [Int] in
        if case .work(let work) = row.kind { return [row.id] + allIDs(work.items) + allIDs(work.final) }
        return [row.id]
    }
}

// toolImages is every tool's images, in order.
private func toolImages(_ rows: [Row]) -> [[String]] {
    rows.flatMap { row -> [[String]] in
        switch row.kind {
        case .tool(let tool): [tool.images]
        case .work(let work): toolImages(work.items)
        default: []
        }
    }
}

private func tools(_ rows: [Row]) -> [Tool.Outcome] {
    rows.flatMap { row -> [Tool.Outcome] in
        switch row.kind {
        case .tool(let tool): [tool.outcome]
        case .work(let work): tools(work.items)
        default: []
        }
    }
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
        #expect(kinds(loaded.rows) == ["input", "work"])
        let work = try #require(groups(loaded).first)
        #expect(work.ended != nil)
        #expect(kinds(work.items) == ["reasoning", "tool", "reasoning"])
        #expect(work.final.count > 3)
        #expect(kinds(work.final).allSatisfy { $0 == "reply" })
        #expect(work.ended!.timeIntervalSince(work.started) > 38)
        #expect(tools(loaded.rows) == [.done])

        let withImages: [[String: Any]] = [
            ["type": "prompt", "message_id": "a", "text": "Look.", "images": ["i1"]],
            ["type": "prompt", "message_id": "b", "text": "", "images": ["i2", "i3"]],
            ["type": "tool_use", "tool_use_id": "t", "tool_name": "Read", "input": ["file_path": "red.png"]],
            ["type": "tool_result", "tool_use_id": "t", "result": ["text": "", "is_error": false], "images": ["i4"]],
        ]
        let history = withImages.map { $0.merging(["time": "2026-11-30T00:00:00Z"]) { a, _ in a } }
        let imagesLoaded = Transcript(snapshot: try JSONDecoder().decode(
            Snapshot.self,
            from: try JSONSerialization.data(withJSONObject: [
                "model": "m", "permission_mode": "manual", "queued": [], "history": history,
            ])))
        let imagesStreamed = built(updates(withImages.map { update("s", $0) }))
        #expect(imagesStreamed.rows == imagesLoaded.rows)
        #expect(kinds(imagesLoaded.rows) == ["input", "images", "images", "work"])
        #expect(toolImages(imagesLoaded.rows) == [["i4"]])
    }

    @Test func toolResultSettlesItsTool() {
        let transcript = built([
            prompt,
            .toolUse(id: "a", label: "Bash", summary: "ls"),
            .toolUse(id: "b", label: "Read", summary: "x"),
            .toolResult(id: "b", isError: true, images: []),
            .toolResult(id: "a", isError: false, images: ["i"]),
        ])
        #expect(tools(transcript.rows) == [.done, .failed])
        #expect(toolImages(transcript.rows) == [["i"], []])
    }

    @Test func shellCallsKeepTheirCommandAndOutput() {
        let transcript = built([
            prompt,
            .toolUse(id: "a", label: "Bash", summary: "List files", command: "ls"),
            .toolUse(id: "b", label: "Read", summary: "x"),
            .toolResult(id: "a", isError: false, text: "README.md"),
            .toolResult(id: "b", isError: false, text: "contents"),
        ])
        func all(_ rows: [Row]) -> [Tool] {
            rows.flatMap { row -> [Tool] in
                switch row.kind {
                case .tool(let tool): [tool]
                case .work(let work): all(work.items)
                default: []
                }
            }
        }
        #expect(all(transcript.rows).map(\.shell) == [Tool.Shell(command: "ls", output: "README.md"), nil])
    }

    @Test func onlyARunningToolWithAWaitingApprovalWaits() {
        func status(_ outcome: Tool.Outcome, _ awaiting: Set<String>) -> Tool.Status {
            Tool(id: "t", label: "Bash", summary: "ls", outcome: outcome).status(awaiting: awaiting)
        }
        #expect(status(.running, ["t"]) == .waiting)
        #expect(status(.running, ["other"]) == .running)
        #expect(status(.running, []) == .running)
        #expect(status(.done, ["t"]) == .done)
        #expect(status(.failed, ["t"]) == .failed)
        #expect(status(.stopped, ["t"]) == .stopped)
    }

    @Test(arguments: [Update.result(isError: false, text: "ok"), .parked, .exited("killed")])
    func endStopsRunningTools(end: Update) {
        let transcript = built([
            prompt,
            .toolUse(id: "a", label: "Bash", summary: "ls"),
            .toolResult(id: "a", isError: false, images: []),
            .toolUse(id: "b", label: "Bash", summary: "sleep"),
            end,
        ])
        #expect(tools(transcript.rows) == [.done, .stopped])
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
        transcript.apply(.promptQueued(b), at: epoch)
        transcript.apply(.promptQueued(c), at: epoch)
        #expect(transcript.queued == [a, b, c])
        transcript.apply(.prompt(a), at: epoch)
        transcript.apply(.promptCancelled(messageID: "c"), at: epoch)
        #expect(transcript.queued == [b])
    }

    @Test func messagesAndReportsHaveHeaders() {
        let transcript = built([
            .prompt(Input(messageID: "m", text: "Hello.", fromLabel: "Planner")),
            .prompt(Input(messageID: "r", text: "", reports: [
                Input.Report(fromLabel: "Child", text: "Done.\n\n# Notes\n"),
                Input.Report(fromLabel: "Other", text: "Failed."),
            ])),
            .prompt(Input(messageID: "a", text: "See.", images: ["i1", "i2"])),
            .prompt(Input(messageID: "b", text: " \n", images: ["i3"])),
        ])
        #expect(transcript.rows.map(\.kind) == [
            .input(header: "Planner", chunk: [.paragraph(AttributedString("Hello."))], first: true),
            .input(header: "Child", chunk: [.paragraph(AttributedString("Done."))], first: true),
            .input(header: nil, chunk: [.heading(1, AttributedString("Notes"))], first: false),
            .input(header: "Other", chunk: [.paragraph(AttributedString("Failed."))], first: false),
            .input(header: nil, chunk: [.paragraph(AttributedString("See."))], first: true),
            .inputImages(["i1", "i2"], first: false),
            .inputImages(["i3"], first: true),
        ])
    }

    @Test func replyClosesIntoChunksAsItStreams() {
        var transcript = built([prompt, .textDelta("One.\n\nTw")])
        #expect(transcript.rows.dropFirst().map(\.kind) == [.replyTail("One.\n\nTw")])
        transcript.apply(.textDelta("o.\n"), at: epoch)
        #expect(transcript.rows.dropFirst().map(\.kind) == [
            .reply([.paragraph(AttributedString("One."))]),
            .replyTail("Two.\n"),
        ])
        transcript.apply(.reasoningDelta("Next"), at: epoch)
        transcript.apply(.reasoningDelta(" step"), at: epoch)
        #expect(kinds(transcript.rows) == ["input", "reply", "reply", "work"])
        #expect(transcript.rows[1...2].map(\.kind) == [
            .reply([.paragraph(AttributedString("One."))]),
            .reply([.paragraph(AttributedString("Two."))]),
        ])
        #expect(groups(transcript)[0].items.map(\.kind) == [.reasoning("Next step")])
        let ids = allIDs(transcript.rows)
        #expect(ids.count == 5 && Set(ids).count == 5)
    }

    @Test func aTurnWithoutToolsOrReasoningHasNoGroup() {
        let transcript = built([prompt, .textDelta("Hi."), .result(isError: false, text: "Hi.")])
        #expect(kinds(transcript.rows) == ["input", "reply"])
    }

    @Test func eachRunOfWorkBetweenRepliesIsItsOwnGroupUntilTheTurnEnds() {
        var transcript = built([
            prompt,
            .textDelta("Let me look."),
            .toolUse(id: "a", label: "Bash", summary: "ls"),
            .toolResult(id: "a", isError: false, images: []),
            .textDelta(" \n"),
            .textDelta("Now I will fix it."),
            .reasoningDelta("Think."),
            .toolUse(id: "b", label: "Bash", summary: "make"),
        ])
        #expect(kinds(transcript.rows) == ["input", "reply", "work", "reply", "work"])
        var all = groups(transcript)
        #expect(all[0].started == epoch + 1)
        #expect(all[0].phase == .paused(ended: epoch + 5))
        #expect(kinds(all[0].items) == ["tool"])
        #expect(all[1].started == epoch + 5)
        #expect(all[1].phase == .running)
        #expect(kinds(all[1].items) == ["reasoning", "tool"])

        let first = transcript.rows[2].id
        transcript.apply(.textDelta("Fixed."), at: epoch + 8)
        transcript.apply(.result(isError: false, text: "Fixed."), at: epoch + 9)
        #expect(kinds(transcript.rows) == ["input", "work"])
        #expect(transcript.rows[1].id == first)
        all = groups(transcript)
        #expect(all[0].started == epoch)
        #expect(all[0].ended == epoch + 9)
        #expect(kinds(all[0].items) == ["reply", "tool", "reply", "reasoning", "tool"])
        #expect(all[0].final.map(\.kind) == [.reply([.paragraph(AttributedString("Fixed."))])])
        let ids = allIDs(transcript.rows)
        #expect(Set(ids).count == ids.count)
    }

    @Test(arguments: [
        Update.result(isError: false, text: "ok"), .result(isError: true, text: "bad"), .exited("killed"), .parked,
        .prompt(Input(messageID: "n", text: "Next.")),
    ])
    func endsCloseTheGroupAndMoveTheReplyToFinal(end: Update) {
        let transcript = built([
            prompt,
            .reasoningDelta("Think."),
            .toolUse(id: "a", label: "Bash", summary: "ls"),
            .toolResult(id: "a", isError: false, images: []),
            .textDelta("Done"),
            end,
        ])
        let work = groups(transcript)[0]
        #expect(work.started == epoch)
        #expect(work.ended == epoch + 5)
        #expect(kinds(work.items) == ["reasoning", "tool"])
        #expect(work.final.map(\.kind) == [.reply([.paragraph(AttributedString("Done"))])])
        let after = Array(kinds(transcript.rows).dropFirst(2))
        switch end {
        case .result(true, _), .exited: #expect(after == ["error"])
        case .prompt: #expect(after == ["input"])
        default: #expect(after == [])
        }
    }

    @Test func aToolResultAfterAMidTurnPromptSettlesItsTool() {
        let next = Update.prompt(Input(messageID: "n", text: "Also."))
        var transcript = built([prompt, .toolUse(id: "a", label: "Bash", summary: "ls"), next, .toolResult(id: "a", isError: false, images: [])])
        #expect(tools(transcript.rows) == [.done])
        transcript = built([prompt, .toolUse(id: "a", label: "Bash", summary: "ls"), next, .result(isError: false, text: "ok")])
        #expect(tools(transcript.rows) == [.stopped])
    }

    @Test func aTurnEndingOnAToolHasNoFinal() {
        let transcript = built([prompt, .toolUse(id: "a", label: "Bash", summary: "ls"), .parked])
        let work = groups(transcript)[0]
        #expect(work.final.isEmpty)
        #expect(work.ended != nil)
        #expect(tools(transcript.rows) == [.stopped])
    }

    @Test func twoTurnsMakeTwoGroupsWithUniqueIDs() {
        let transcript = built([
            prompt, .reasoningDelta("A"), .textDelta("One."), .result(isError: false, text: "One."),
            .prompt(Input(messageID: "n", text: "Again.")), .toolUse(id: "a", label: "Bash", summary: "ls"),
        ])
        let all = groups(transcript)
        #expect(all.count == 2)
        #expect(all[0].started == epoch)
        #expect(all[1].started == epoch + 4)
        #expect(all[1].ended == nil)
        let ids = allIDs(transcript.rows)
        #expect(Set(ids).count == ids.count)
    }

    @Test func aTurnWithoutAPromptStartsAtItsFirstItem() {
        let transcript = built([.textDelta("Hm."), .reasoningDelta("A")])
        #expect(groups(transcript)[0].started == epoch)
    }

    @Test func durationsRoundDown() {
        #expect(formatDuration(45.9) == "45s")
        #expect(formatDuration(150) == "2m 30s")
        #expect(formatDuration(3900) == "1h 5m")
        #expect(formatDuration(-3) == "0s")
    }

    @Test func approvalsAppendDeduplicateAndEnd() {
        func ask(_ id: String) -> Update { .approval(Approval(id: id, tool: "Bash", input: ["command": .string(id)])) }
        var transcript = built([ask("a"), ask("b"), ask("a")])
        #expect(transcript.approvals.map(\.id) == ["a", "b"])
        transcript.apply(.approvalEnded("a"), at: epoch)
        #expect(transcript.approvals.map(\.id) == ["b"])
        transcript.apply(.approvalEnded("b"), at: epoch)
        transcript.apply(.approvalEnded("b"), at: epoch)
        #expect(transcript.approvals.isEmpty)
    }

    @Test func snapshotApprovalsWinOverReplayedHistory() {
        let kept = Approval(id: "kept", tool: "Bash", input: [:])
        let snapshot = Snapshot(queued: [], history: [Timed(.approval(Approval(id: "gone", tool: "Bash", input: [:])), at: epoch)], approvals: [kept])
        #expect(Transcript(snapshot: snapshot).approvals == [kept])
    }
}
