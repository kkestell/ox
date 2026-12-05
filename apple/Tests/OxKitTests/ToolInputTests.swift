import Foundation
import Testing
@testable import OxKit

private func approval(_ tool: String, _ input: [String: JSONValue]) -> Approval {
    Approval(id: "r", tool: tool, input: input)
}

@Suite struct ToolInputTests {
    @Test func subjectAndLabel() {
        let bash = approval("Bash", ["command": .string("echo hi"), "description": .string("Say hi")])
        #expect(bash.label == "Bash")
        #expect(bash.subject == "Say hi")
        #expect(bash.detail == "echo hi")
        #expect(approval("Bash", ["command": .string("echo hi")]).subject == "echo hi")
        #expect(approval("Bash", ["command": .string("echo hi")]).detail == nil)
        #expect(approval("shell", ["command": .string("ls")]).detail == nil)
        #expect(approval("Read", ["file_path": .string("/a"), "description": .string("x")]).detail == nil)
        #expect(approval("shell", ["command": .string("ls")]).label == "Bash")
        // Pi's tools.
        #expect(approval("bash", ["command": .string("ls -la")]).label == "Bash")
        #expect(approval("bash", ["command": .string("ls -la")]).subject == "ls -la")
        #expect(approval("read", ["path": .string("/a")]).label == "Read")
        #expect(approval("edit", ["path": .string("/a")]).label == "Edit")
        #expect(approval("mcp__ox__send_message", ["to": .string("x"), "text": .string("Hello")]).subject == "Hello")
        #expect(approval("mcp__ox__send_message", [:]).label == "SendMessage")
        #expect(approval("Odd", ["zeta": .string("z"), "alpha": .string("a")]).subject == "a")
    }

    // A top-level session approval shows the whole request beneath its title,
    // naming each choice it leaves to the calling session.
    @Test func topLevelSessionDetail() {
        let chosen: [String: JSONValue] = [
            "title": .string("Fix it"), "message": .string("First line\nSecond line"), "workspace": .string("/w"),
            "worktree": .bool(false), "harness": .string("pi"), "model": .string("m"), "effort": .string("high"),
        ]
        let defaults: [String: JSONValue] = ["title": .string("Fix it"), "message": .string("Go")]
        for tool in ["mcp__ox__create_top_level_session", "create_top_level_session"] {
            #expect(approval(tool, chosen).subject == "Fix it")
            #expect(approval(tool, chosen).detail == """
                Workspace: /w
                Runs in: workspace directory
                Harness: pi
                Model: m
                Effort: high

                First line
                Second line
                """)
            #expect(approval(tool, defaults).detail == """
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
        let result = try #require(try json(fixture("tools.jsonl")[0])["result"] as? [String: Any])
        var fields: [String: [String: String]] = [:]
        for tool in try #require(result["tools"] as? [[String: Any]]) {
            let schema = try #require(tool["inputSchema"] as? [String: Any])
            let properties = schema["properties"] as? [String: [String: Any]] ?? [:]
            fields[try #require(tool["name"] as? String)] = properties.mapValues { $0["type"] as? String ?? "" }
        }
        #expect(Set(fields.keys) == oxTools)
        for (tool, field) in subjectField where oxTool(tool) != nil {
            #expect(fields[tool]?[field] != nil, "\(tool) takes no \(field)")
        }
        var input: [String: JSONValue] = [:]
        for (field, type) in try #require(fields["create_top_level_session"]) {
            input[field] = type == "boolean" ? .bool(false) : .string("<\(field)>")
        }
        let shown = { (input: [String: JSONValue]) in
            let call = approval("mcp__ox__create_top_level_session", input)
            return [call.subject, call.detail ?? ""]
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

    @Test func subjectIsTheFirstNonblankLineAndNeverEmpty() {
        #expect(approval("Bash", ["command": .string("\n  \nfirst\nsecond")]).subject == "first")
        #expect(approval("Bash", [:]).subject == "Input")
        #expect(approval("Odd", ["n": .number(1)]).subject == "Input")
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
