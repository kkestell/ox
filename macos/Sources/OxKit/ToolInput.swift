import Foundation

// Question is one question of an AskUserQuestion call, Claude's payload.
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
    public var label: String { toolLabel(tool) }

    // subject is what the call acts on: an Ox tool's subject field, a known
    // field, or the first string in the input, and "Input" for an input with
    // none.
    public var subject: String {
        if input.isEmpty { return "Input" }
        let line = firstLine(of: subjectText)
        return line.isEmpty ? "Input" : line
    }

    private var subjectText: String {
        func string(_ key: String) -> String? { input[key]?.string }
        let field = oxTool(tool).flatMap { oxSubjectField[$0] }
        return field.flatMap(string)
            ?? subjectFields.lazy.compactMap(string).first
            ?? input.keys.sorted().lazy.compactMap(string).first
            ?? ""
    }

    // inputJSON is the whole input, indented, with its keys sorted.
    public var inputJSON: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return String(decoding: (try? encoder.encode(input)) ?? Data(), as: UTF8.self)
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

// firstLine is the first nonblank line of text, cut to 120 characters.
func firstLine(of text: String) -> String {
    let line = text.split(whereSeparator: \.isNewline).first { !$0.allSatisfy(\.isWhitespace) } ?? ""
    return String(line.prefix(120))
}
