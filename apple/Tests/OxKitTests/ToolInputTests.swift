import Foundation
import Testing
@testable import OxKit

private func approval(_ tool: String, _ input: [String: JSONValue]) -> Approval {
    Approval(id: "r", tool: tool, input: input)
}

@Suite struct ToolInputTests {
    @Test func subjectAndLabel() throws {
        let ox = try decodedCatalog().oxTools
        let bash = approval("Bash", ["command": .string("echo hi"), "description": .string("Say hi")])
        #expect(bash.label(ox) == "Bash")
        #expect(bash.subject(ox) == "Say hi")
        #expect(bash.detail(ox) == "echo hi")
        #expect(approval("Bash", ["command": .string("echo hi")]).subject(ox) == "echo hi")
        #expect(approval("Bash", ["command": .string("echo hi")]).detail(ox) == nil)
        #expect(approval("shell", ["command": .string("ls")]).detail(ox) == nil)
        #expect(approval("Read", ["file_path": .string("/a"), "description": .string("x")]).detail(ox) == nil)
        #expect(approval("shell", ["command": .string("ls")]).label(ox) == "Bash")
        // Pi's tools.
        #expect(approval("bash", ["command": .string("ls -la")]).label(ox) == "Bash")
        #expect(approval("bash", ["command": .string("ls -la")]).subject(ox) == "ls -la")
        #expect(approval("read", ["path": .string("/a")]).label(ox) == "Read")
        #expect(approval("edit", ["path": .string("/a")]).label(ox) == "Edit")
        #expect(approval("mcp__ox__send_message", ["to": .string("x"), "text": .string("Hello")]).subject(ox) == "Hello")
        #expect(approval("mcp__ox__send_message", [:]).label(ox) == "SendMessage")
        #expect(approval("Odd", ["zeta": .string("z"), "alpha": .string("a")]).subject(ox) == "a")
    }

    // Before the catalog arrives, an Ox tool shows as the harness names it.
    @Test func oxToolsShowTheirRawNamesWithoutTheCatalog() throws {
        let ox = try decodedCatalog().oxTools
        let send = approval("mcp__ox__send_message", ["to": .string("x"), "text": .string("Hello")])
        #expect(send.label(.none) == "mcp__ox__send_message")
        #expect(send.label(ox) == "SendMessage")
    }

    // A top-level session approval shows the whole request beneath its title,
    // naming each choice it leaves to the calling session.
    @Test func topLevelSessionDetail() throws {
        let ox = try decodedCatalog().oxTools
        let chosen: [String: JSONValue] = [
            "title": .string("Fix it"), "message": .string("First line\nSecond line"), "workspace": .string("/w"),
            "worktree": .bool(false), "harness": .string("pi"), "model": .string("m"), "effort": .string("high"),
        ]
        let defaults: [String: JSONValue] = ["title": .string("Fix it"), "message": .string("Go")]
        for tool in ["mcp__ox__create_top_level_session", "create_top_level_session"] {
            #expect(approval(tool, chosen).subject(ox) == "Fix it")
            #expect(approval(tool, chosen).detail(ox) == """
                Workspace: /w
                Runs in: workspace directory
                Harness: pi
                Model: m
                Effort: high

                First line
                Second line
                """)
            #expect(approval(tool, defaults).detail(ox) == """
                Workspace: this session's
                Runs in: new worktree
                Harness: this session's
                Model: this session's
                Effort: this session's

                Go
                """)
        }
    }

    // Ox's tools, the fields that summarize them, and the fields a top-level
    // session approval shows are those oxd's MCP server lists: the approval
    // fills each choice it names from them, and shows each one.
    @Test func oxToolsAreTheMCPServers() throws {
        let ox = try decodedCatalog().oxTools
        let result = try #require(try json(fixture("tools.jsonl")[0])["result"] as? [String: Any])
        var fields: [String: [String: String]] = [:]
        for tool in try #require(result["tools"] as? [[String: Any]]) {
            let schema = try #require(tool["inputSchema"] as? [String: Any])
            let properties = schema["properties"] as? [String: [String: Any]] ?? [:]
            fields[try #require(tool["name"] as? String)] = properties.mapValues { $0["type"] as? String ?? "" }
        }
        #expect(ox.names == Set(fields.keys))
        for (tool, field) in subjectField where ox.name(of: tool) != nil {
            #expect(fields[tool]?[field] != nil, "\(tool) takes no \(field)")
        }
        var input: [String: JSONValue] = [:]
        for (field, type) in try #require(fields["create_top_level_session"]) {
            input[field] = type == "boolean" ? .bool(false) : .string("<\(field)>")
        }
        let shown = { (input: [String: JSONValue]) in
            let call = approval("mcp__ox__create_top_level_session", input)
            return [call.subject(ox), call.detail(ox) ?? ""]
        }
        #expect(shown(input) == [
            "<title>",
            """
            Workspace: <workspace>
            Runs in: workspace directory
            Harness: <harness>
            Model: <model>
            Effort: <effort>

            <message>
            """,
        ])
        for (field, value) in input {
            var changed = input
            changed[field] = value == .bool(false) ? .bool(true) : .string("<other \(field)>")
            #expect(shown(changed) != shown(input), "the approval leaves out \(field)")
        }
    }

    // firstLine trims the line before and after the cut, so it returns its
    // own result unchanged.
    @Test func firstLineIsIdempotent() {
        for text in [
            String(repeating: " ", count: 120) + "text",
            "\n  \n  first line \nsecond",
            String(repeating: "a", count: 119) + " b" + String(repeating: "c", count: 10),
        ] {
            let line = firstLine(of: text)
            #expect(firstLine(of: line) == line)
            #expect(!line.isEmpty)
        }
        #expect(firstLine(of: String(repeating: " ", count: 120) + "text") == "text")
        #expect(firstLine(of: String(repeating: "a", count: 119) + " b") == String(repeating: "a", count: 119))
    }

    @Test func subjectIsTheFirstNonblankLineAndNeverEmpty() throws {
        let ox = try decodedCatalog().oxTools
        #expect(approval("Bash", ["command": .string("\n  \nfirst\nsecond")]).subject(ox) == "first")
        #expect(approval("Bash", [:]).subject(ox) == "Input")
        #expect(approval("Odd", ["n": .number(1)]).subject(ox) == "Input")
    }

    @Test func questionsParse() throws {
        let call = try JSONDecoder().decode(
            Approval.self, from: Data(try fixture("approvals.jsonl")[3].utf8).approvalResult())
        let questions = try #require(call.questions)
        #expect(questions.map(\.text) == ["Which database?", "Which extras?"])
        #expect(questions.map(\.header) == ["Database", "Extras"])
        #expect(questions.map(\.multiSelect) == [false, true])
        #expect(questions[0].options.map(\.label) == ["SQLite", "Postgres"])
        #expect(questions[0].options[0].description == "Embedded")
        #expect(questions[0].options[0].preview == "```sql\nSELECT 1;\n```")
        #expect(questions[1].options[0].description == nil)
    }

    @Test func malformedQuestionsFallBackToTheCard() {
        #expect(approval("Bash", ["questions": .array([])]).questions == nil)
        #expect(approval("AskUserQuestion", [:]).questions == nil)
        #expect(approval("AskUserQuestion", ["questions": .array([])]).questions == nil)
        let noOptions: JSONValue = .object(["question": .string("Q")])
        #expect(approval("AskUserQuestion", ["questions": .array([noOptions])]).questions == nil)
        let noLabel: JSONValue = .object(["question": .string("Q"), "options": .array([.object([:])])])
        #expect(approval("AskUserQuestion", ["questions": .array([noLabel])]).questions == nil)
    }
}

extension Data {
    // approvalResult is the first approval of a session/get result, as the
    // approval's own JSON.
    fileprivate func approvalResult() -> Data {
        let result = (try! JSONSerialization.jsonObject(with: self) as! [String: Any])["result"] as! [String: Any]
        return try! JSONSerialization.data(withJSONObject: (result["approvals"] as! [Any])[0])
    }
}
