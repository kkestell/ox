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
        #expect(bash.command == "echo hi")
        #expect(approval("Bash", ["command": .string("echo hi")]).subject == "echo hi")
        #expect(approval("Bash", ["command": .string("echo hi")]).command == nil)
        #expect(approval("shell", ["command": .string("ls")]).command == nil)
        #expect(approval("Read", ["file_path": .string("/a"), "description": .string("x")]).command == nil)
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
