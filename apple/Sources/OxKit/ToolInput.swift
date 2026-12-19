import Foundation

// Question is one question of an AskUserQuestion call.
public struct Question: Sendable, Equatable {
    public struct Choice: Sendable, Equatable {
        public let label: String
        public let description: String?
        public let preview: String?
    }

    public let text: String
    public let header: String?
    public let options: [Choice]
    public let multiSelect: Bool
}

extension Approval {
    // label is the name of the tool being approved.
    public func label(_ ox: OxTools) -> String { toolLabel(tool, ox) }

    // subject is the call's summary, as its transcript row shows it, and
    // "Input" for an input with none.
    public func subject(_ ox: OxTools) -> String {
        let line = toolSummary(tool, input.compactMapValues(\.string), ox).line
        return line.isEmpty ? "Input" : line
    }

    // detail is what the call does beyond its subject, and nil when the
    // subject says it all: a shell call's whole command when the subject is
    // something else, such as the call's description, and a
    // create_top_level_session call's whole request, with the choices it
    // leaves to the calling session named as such.
    public func detail(_ ox: OxTools) -> String? {
        if ox.name(of: tool) == "create_top_level_session" {
            let string = { (key: String) in input[key]?.string.flatMap { $0.isEmpty ? nil : $0 } }
            var worktree = "new worktree"
            if case .bool(false)? = input["worktree"] { worktree = "workspace directory" }
            return [
                "Workspace: " + (string("workspace") ?? "this session's"),
                "Runs in: " + worktree,
                "Harness: " + (string("harness") ?? "this session's"),
                "Model: " + (string("model") ?? "this session's"),
                "Effort: " + (string("effort") ?? "this session's"),
                "",
                string("message") ?? "",
            ].joined(separator: "\n")
        }
        guard let command = toolCommand(tool, input.compactMapValues(\.string)), firstLine(of: command) != subject(ox)
        else {
            return nil
        }
        return command
    }

    // questions are the questions of an AskUserQuestion approval, or nil for
    // any other tool or an input without the recorded shape, which shows as a
    // permission card.
    public var questions: [Question]? {
        guard tool == "AskUserQuestion", case .array(let list)? = input["questions"], !list.isEmpty else {
            return nil
        }
        var questions: [Question] = []
        for item in list {
            guard case .object(let q) = item, let text = q["question"]?.string, case .array(let options)? = q["options"]
            else { return nil }
            var choices: [Question.Choice] = []
            for option in options {
                guard case .object(let o) = option, let label = o["label"]?.string else { return nil }
                choices.append(.init(label: label, description: o["description"]?.string, preview: o["preview"]?.string))
            }
            var multi = false
            if case .bool(true)? = q["multiSelect"] { multi = true }
            questions.append(.init(text: text, header: q["header"]?.string, options: choices, multiSelect: multi))
        }
        return questions
    }
}

// firstLine is the first nonblank line of text, trimmed and cut to 120
// characters. It returns its own result unchanged.
func firstLine(of text: String) -> String {
    String(wholeLine(of: text).prefix(120)).trimmingCharacters(in: .whitespaces)
}

// wholeLine is the first nonblank line of text, trimmed.
func wholeLine(of text: String) -> String {
    let line = text.split(whereSeparator: \.isNewline).first { !$0.allSatisfy(\.isWhitespace) } ?? ""
    return line.trimmingCharacters(in: .whitespaces)
}
