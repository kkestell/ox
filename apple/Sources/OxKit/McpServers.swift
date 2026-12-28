import Foundation

/// An MCP server of the user's, whose tools agents get besides Ox's while it is on.
public struct McpServer: Sendable, Equatable, Identifiable, Decodable {
    public let name: String
    public let command: String
    public let args: [String]
    /// The names of the variables set for it. `oxd` keeps their values to itself.
    public let env: [String]
    public let on: Bool
    public var id: String { name }
}

/// An MCP server to save.
public struct McpServerDraft: Sendable, Equatable, Encodable {
    public let name: String
    public let command: String
    public let args: [String]
    /// All its variables by name. One without a value keeps the one it has.
    public let env: [String: String?]
}

/// The user's MCP servers, while the settings show them.
public struct McpServers: Sendable, Equatable {
    /// Those `oxd` has, by name, or `nil` until it says.
    public internal(set) var saved: [McpServer]?
    /// Whether a change is on its way to `oxd`.
    public internal(set) var changing = false
    /// Why `oxd` can't say, or the last one wasn't switched or removed.
    public internal(set) var error: String?
    /// Why the last one to save wasn't.
    public internal(set) var refusal: String?
}

/// An MCP server as the user types it.
public struct McpServerForm: Sendable, Equatable {
    public struct Variable: Sendable, Equatable, Identifiable {
        public let id = UUID()
        public var name = ""
        /// Empty if it `isSaved`, until the user types another.
        public var value = ""
        /// Whether `oxd` has a value for it.
        public let isSaved: Bool
    }

    public var name = ""
    public var command = ""
    /// One argument per line.
    public var args = ""
    public var variables: [Variable] = []

    /// The form to edit `server`, or to add one.
    public init(_ server: McpServer?) {
        guard let server else { return }
        name = server.name
        command = server.command
        args = server.args.joined(separator: "\n")
        variables = server.env.map { Variable(name: $0, isSaved: true) }
    }

    public mutating func addVariable() { variables.append(Variable(isSaved: false)) }

    /// Whether it lacks what every server has.
    public var isBlank: Bool { draft.name.isEmpty || draft.command.isEmpty }

    /// The server to save, without the form's blank lines and variables.
    public var draft: McpServerDraft {
        func trim(_ text: some StringProtocol) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
        var env: [String: String?] = [:]
        for variable in variables where !trim(variable.name).isEmpty {
            let value: String? = variable.isSaved && variable.value.isEmpty ? nil : variable.value
            env.updateValue(value, forKey: trim(variable.name))
        }
        return McpServerDraft(
            name: trim(name), command: trim(command),
            args: args.split(whereSeparator: \.isNewline).map { trim($0) }.filter { !$0.isEmpty }, env: env)
    }
}
