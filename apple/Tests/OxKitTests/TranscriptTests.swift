import Foundation
import Testing
@testable import OxKit

// updates are the session's updates among lines, or every session's when
// session is nil.
private func updates(_ lines: [String], session: String? = nil) -> [Update] {
    lines.compactMap {
        if case .update(let id, let update)? = try! decodeLine(Data($0.utf8), replies: { _ in nil }),
            session == nil || id == session
        {
            return update
        }
        return nil
    }
}

private let epoch = Date(timeIntervalSince1970: 1_000_000)

private let timedDecoder = {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return decoder
}()

private func built(_ updates: [Update]) -> Transcript {
    var transcript = Transcript()
    for update in updates { transcript.apply(update) }
    return transcript
}

private func kinds(_ rows: [Row]) -> [String] {
    rows.map {
        switch $0.kind {
        case .input: "input"
        case .received: "received"
        case .inputImages: "images"
        case .reasoning: "reasoning"
        case .tool: "tool"
        case .shellCompletion: "shellCompletion"
        case .reply: "reply"
        case .replyTail: "tail"
        case .error: "error"
        }
    }
}

// toolImages is every tool's images, in order.
private func toolImages(_ rows: [Row]) -> [[String]] {
    rows.compactMap { if case .tool(let tool) = $0.kind { tool.images } else { nil } }
}

private func tools(_ rows: [Row]) -> [Tool.Outcome] {
    rows.compactMap { if case .tool(let tool) = $0.kind { tool.outcome } else { nil } }
}

private let prompt = Update.prompt(Input(messageID: "m", text: "Go."), sidebarRecency: nil, turnStartedAt: nil)

@Suite struct TranscriptTests {
    @Test func historyAndStreamBuildTheSameRows() throws {
        let streamed = built(updates(try fixture("stream.jsonl"), session: "pinned"))
        let snapshot = try timedDecoder.decode(
            Snapshot.self, from: try JSONSerialization.data(withJSONObject: try json(fixture("get.jsonl")[0])["result"]!))
        let loaded = Transcript(snapshot: snapshot)
        #expect(streamed.rows == loaded.rows)
        #expect(streamed.queued == loaded.queued)
        #expect(kinds(loaded.rows) == ["input", "reasoning", "reply", "input", "tool", "reply", "input", "reply", "input", "reply"])
        #expect(tools(loaded.rows) == [.done])
        #expect(toolImages(loaded.rows) == [["image1"]])

        let withImages: [[String: Any]] = [
            ["type": "prompt", "message_id": "a", "text": "Look.", "images": ["i1"]],
            ["type": "prompt", "message_id": "b", "text": "", "images": ["i2", "i3"]],
            ["type": "tool_use", "tool_use_id": "t", "tool_name": "Read", "input": ["file_path": "red.png"]],
            ["type": "tool_result", "tool_use_id": "t", "result": ["text": "", "is_error": false], "images": ["i4"]],
        ]
        let history = withImages.map { $0.merging(["time": "2026-11-30T00:00:00Z"]) { a, _ in a } }
        let imagesLoaded = Transcript(snapshot: try timedDecoder.decode(
            Snapshot.self,
            from: try JSONSerialization.data(withJSONObject: [
                "model": "m", "permission_mode": "manual", "queued": [], "processes": [], "history": history,
            ])))
        let imagesStreamed = built(updates(withImages.map { update("s", $0) }))
        #expect(imagesStreamed.rows == imagesLoaded.rows)
        #expect(kinds(imagesLoaded.rows) == ["input", "images", "images", "tool"])
        #expect(toolImages(imagesLoaded.rows) == [["i4"]])
    }

    @Test func toolResultSettlesItsTool() {
        let transcript = built([
            prompt,
            .toolUse(id: "a", tool: "Bash", input: ["command": "ls"], command: "ls"),
            .toolUse(id: "b", tool: "Read", input: ["file_path": "x"]),
            .toolResult(id: "b", isError: true, images: []),
            .toolResult(id: "a", isError: false, images: ["i"]),
        ])
        #expect(tools(transcript.rows) == [.done, .failed])
        #expect(toolImages(transcript.rows) == [["i"], []])
    }

    @Test func shellCallsKeepTheirCommandAndOutput() {
        let transcript = built([
            prompt,
            .toolUse(id: "a", tool: "Bash", input: ["command": "ls", "description": "List files"], command: "ls"),
            .toolUse(id: "b", tool: "Read", input: ["file_path": "x"]),
            .toolResult(id: "a", isError: false, text: "README.md"),
            .toolResult(id: "b", isError: false, text: "contents"),
        ])
        let shells = transcript.rows.compactMap { if case .tool(let tool) = $0.kind { tool.shell } else { nil } }
        #expect(shells == [Tool.Shell(command: "ls", output: "README.md")])
    }

    @Test func onlyASendThatRunsOrSucceedsShowsAsAMessage() throws {
        let ox = try decodedCatalog().oxTools
        let message = Tool.Message(recipient: .session("s2"), text: "hi")
        func send(_ id: String) -> Update {
            .toolUse(id: id, tool: "mcp__ox__send_message", input: ["to": "s2", "text": "hi"])
        }
        let transcript = built([
            prompt,
            send("ok"), .toolResult(id: "ok", isError: false),
            send("bad"), .toolResult(id: "bad", isError: true),
            send("running"),
        ])
        let sent = transcript.rows.compactMap { if case .tool(let tool) = $0.kind { tool.sentMessage(ox) } else { nil } }
        #expect(sent == [message, message])
        let stopped = built([prompt, send("a"), .parked])
        #expect(stopped.rows.contains { if case .tool(let tool) = $0.kind { tool.sentMessage(ox) == nil } else { false } })
    }

    @Test func onlyARunningToolWithAWaitingApprovalWaits() {
        func status(_ outcome: Tool.Outcome, _ awaiting: Set<String>) -> Tool.Status {
            Tool(id: "t", tool: "Bash", outcome: outcome).status(awaiting: awaiting)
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
            .toolUse(id: "a", tool: "Bash", input: ["command": "ls"], command: "ls"),
            .toolResult(id: "a", isError: false, images: []),
            .toolUse(id: "b", tool: "Bash", input: ["command": "sleep"], command: "sleep"),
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
            .input([.paragraph(AttributedString("Go."))]),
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
        transcript.apply(.prompt(a, sidebarRecency: nil, turnStartedAt: nil))
        transcript.apply(.promptCancelled(messageID: "c", error: nil))
        #expect(transcript.queued == [b])
    }

    @Test func messagesAndReportsAreReceivedRows() {
        let planner = Sender(id: "planner", label: "Planner")
        let child = Sender(id: "child", label: "Child", name: "worker")
        let other = Sender(id: "other", label: "Other")
        let prompts: [[String: Any]] = [
            ["message_id": "m", "text": "Hello.", "from": "planner", "from_label": "Planner"],
            ["message_id": "r", "reports": [
                ["from": "child", "from_label": "Child", "from_name": "worker", "text": "Done.\n\n# Notes\n"],
                ["from": "other", "from_label": "Other", "text": "Failed."],
            ]],
            ["message_id": "a", "text": "See.", "images": ["i1", "i2"]],
            ["message_id": "b", "text": " \n", "images": ["i3"]],
            ["message_id": "c", "text": "Look.", "from": "planner", "from_label": "Planner", "images": ["i4"]],
        ]
        let transcript = built(updates(prompts.map { update("s", ["type": "prompt"].merging($0) { $1 }) }))
        #expect(transcript.rows.map(\.kind) == [
            .received(planner, text: "Hello."),
            .received(child, text: "Done.\n\n# Notes\n"),
            .received(other, text: "Failed."),
            .input([.paragraph(AttributedString("See."))]),
            .inputImages(["i1", "i2"], first: false),
            .inputImages(["i3"], first: true),
            .received(planner, text: "Look."),
            .inputImages(["i4"], first: false),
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
        let ids = transcript.rows.map(\.id)
        #expect(ids.count == 4 && Set(ids).count == 4)
    }

    @Test func aTurnKeepsEveryRowInOrder() {
        let transcript = built([
            prompt,
            .textDelta("Let me look."),
            .toolUse(id: "a", tool: "Bash", input: ["command": "ls"], command: "ls"),
            .toolResult(id: "a", isError: false, images: []),
            .textDelta(" \n"),
            .textDelta("Now I will fix it."),
            .reasoningDelta("Think."),
            .toolUse(id: "b", tool: "Bash", input: ["command": "make"], command: "make"),
            .textDelta("Fixed."),
            .result(isError: false, text: "Fixed."),
        ])
        #expect(kinds(transcript.rows) == ["input", "reply", "tool", "reply", "reasoning", "tool", "reply"])
        #expect(tools(transcript.rows) == [.done, .stopped])
        let ids = transcript.rows.map(\.id)
        #expect(Set(ids).count == ids.count)
    }

    @Test func aToolResultAfterAMidTurnPromptSettlesItsTool() {
        let next = Update.prompt(Input(messageID: "n", text: "Also."), sidebarRecency: nil, turnStartedAt: nil)
        var transcript = built([prompt, .toolUse(id: "a", tool: "Bash", input: ["command": "ls"], command: "ls"), next, .toolResult(id: "a", isError: false, images: [])])
        #expect(tools(transcript.rows) == [.done])
        transcript = built([prompt, .toolUse(id: "a", tool: "Bash", input: ["command": "ls"], command: "ls"), next, .result(isError: false, text: "ok")])
        #expect(tools(transcript.rows) == [.stopped])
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

    @Test func theLatestUsageWins() {
        let first = [UsageWindow(intervalSeconds: 18000, usedPercent: 1, resetsAt: epoch)]
        let second = [UsageWindow(intervalSeconds: 18000, usedPercent: 2, resetsAt: epoch)]
        #expect(Transcript().usage.isEmpty)
        #expect(built([.usage(first), .textDelta("hi"), .usage(second)]).usage == second)
    }

    @Test func theLatestContextWins() {
        let first = ContextUsage(tokens: 1000, window: 200000)
        let second = ContextUsage(tokens: 2000, window: 200000)
        #expect(Transcript().context == nil)
        #expect(built([.context(first), .textDelta("hi"), .context(second)]).context == second)
        #expect(built([.context(first), .context(nil)]).context == nil)
        #expect(ContextUsage(tokens: 50000, window: 200000).fraction == 0.25)
        #expect(ContextUsage(tokens: 300000, window: 200000).fraction == 1)
        #expect(ContextUsage(tokens: -1, window: 200000).fraction == 0)
    }

    @Test func usageReadingsShowUseAndTimeToReset() {
        let window = { (interval: Int, percent: Double, left: TimeInterval) in
            UsageWindow(intervalSeconds: interval, usedPercent: percent, resetsAt: epoch + left)
        }
        #expect(window(18000, 50, 9000).name == "5h")
        #expect(window(604800, 50, 9000).name == "7d")
        #expect(window(18000, 50, 9000).longName == "5-hour")
        #expect(window(604800, 50, 9000).longName == "Weekly")
        #expect(window(18000, 50, 9000).usedFraction == 0.5)
        #expect(window(18000, 150, 9000).usedFraction == 1)
        #expect(window(18000, -5, 9000).usedFraction == 0)
        #expect(window(18000, 50, 9000).elapsedFraction(at: epoch) == 0.5)
        #expect(window(18000, 50, 0).elapsedFraction(at: epoch) == 1)
        #expect(window(18000, 52.4, 9000).reading(at: epoch) == .current(percent: 52, pace: nil, left: "2h 30m"))
        #expect(window(604800, 3, 6 * 86400 + 9 * 3600 + 120).reading(at: epoch) == .current(percent: 3, pace: nil, left: "6d 9h"))
        #expect(window(18000, 50, 20).reading(at: epoch) == .current(percent: 50, pace: .veryUnder, left: "1m"))
        #expect(window(18000, 50, 0).reading(at: epoch) == .reset)
    }

    // Halfway through a window, use is paced by how far it runs from 50%.
    @Test(arguments: [
        (20.0, UsageWindow.Pace.veryUnder), (35, .under), (45, nil), (55, nil), (65, .over), (80, .veryOver),
    ] as [(Double, UsageWindow.Pace?)])
    func usagePaceComparesUseWithTimePassed(used: Double, pace: UsageWindow.Pace?) {
        let reading = UsageWindow(intervalSeconds: 18000, usedPercent: used, resetsAt: epoch + 9000).reading(at: epoch)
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
