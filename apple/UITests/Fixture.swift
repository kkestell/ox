import Foundation

// Spec describes the oxd a test starts: its workspaces, sessions, and skills.
// apple/macOS/test.py builds it, and apple/iOS/test.py serves it too.
struct Spec: Encodable {
    var workspaces: [WorkspaceSpec] = []
    var sessions: [SessionSpec] = []
    var skills: [SkillSpec] = []
    var claude = false
    // iphone turns on oxd's iPhone connection, on a port of its own.
    var iphone = false
}

struct WorkspaceSpec: Encodable {
    var name: String
    var files: [String: String] = [:]
    // git is "commit" for a repository with one commit, "empty" for one with
    // none, or nil for a plain folder.
    var git: String?
    // unregistered makes the folder without adding it to oxd.
    var unregistered = false
}

struct SessionSpec: Encodable {
    var workspace: String
    // prompt is the session's first prompt, and the session waits for its
    // turn and title.
    var prompt: String
    var pinned = false
    var archived = false
    // worktree creates the session in a worktree of its git workspace, and
    // dirty leaves an untracked file in that worktree.
    var worktree = false
    var dirty = false
    // harness is the harness the session runs: "ur", against the stand-in
    // model, or "fake", internal/fake, whose prompts fake.go documents.
    var harness = "ur"
}

struct SkillSpec: Encodable {
    var name: String
    var description: String
}

// Fixture is one disposable oxd, served by test.py.
struct Fixture: Decodable {
    struct Workspace: Decodable {
        let id: String
        let path: String
    }

    struct Session: Decodable {
        let id: String
        let label: String
    }

    let id: String
    let socket: String
    // endpoint is the host and port the iPhone app connects to, which only
    // apple/iOS/test.py serves.
    let endpoint: String?
    let workspaces: [String: Workspace]
    let sessions: [Session]

    static let server: URL? = ProcessInfo.processInfo.environment["OX_FIXTURES"].flatMap(URL.init(string:))

    static func start(_ spec: Spec) throws -> Fixture {
        let body = try JSONEncoder().encode(spec)
        return try JSONDecoder().decode(Fixture.self, from: request("POST", "oxd", body: body))
    }

    func stop() {
        _ = try? Self.request("DELETE", "oxd/\(id)")
    }

    // stopDaemon and startDaemon stop and restart oxd, keeping its files.
    func stopDaemon() throws { _ = try Self.request("POST", "oxd/\(id)/stop") }
    func startDaemon() throws { _ = try Self.request("POST", "oxd/\(id)/start") }

    // call sends oxd one JSON-RPC request, as another client would, and
    // returns its result.
    @discardableResult
    func call(_ method: String, _ params: [String: Any] = [:]) throws -> Any {
        let body = try JSONSerialization.data(withJSONObject: ["method": method, "params": params])
        let reply = try JSONSerialization.jsonObject(with: Self.request("POST", "oxd/\(id)/call", body: body))
        return (reply as? [String: Any])?["result"] as Any
    }

    // listing is each session's entry in workspace/list, with its
    // workspace's ID as workspace_id, by session ID.
    func listing() throws -> [String: [String: Any]] {
        let result = try call("workspace/list") as? [String: Any]
        let workspaces = result?["workspaces"] as? [[String: Any]] ?? []
        var sessions: [String: [String: Any]] = [:]
        for workspace in workspaces {
            for var session in workspace["sessions"] as? [[String: Any]] ?? [] {
                session["workspace_id"] = workspace["workspace_id"]
                if let id = session["session_id"] as? String { sessions[id] = session }
            }
        }
        return sessions
    }

    // settings is the session's session/get result.
    func settings(_ id: String) throws -> [String: Any] {
        try call("session/get", ["session_id": id]) as? [String: Any] ?? [:]
    }

    // toolResults are the texts of the session's tool results, oldest first.
    func toolResults(_ id: String) throws -> [String] {
        let history = try settings(id)["history"] as? [[String: Any]] ?? []
        return history.filter { $0["type"] as? String == "tool_result" }.compactMap {
            ($0["result"] as? [String: Any])?["text"] as? String
        }
    }

    private static func request(_ method: String, _ path: String, body: Data? = nil) throws -> Data {
        guard let server else { throw FixtureError("run the UI tests with apple/macOS/test.py or apple/iOS/test.py") }
        var request = URLRequest(url: server.appending(path: path), timeoutInterval: 120)
        request.httpMethod = method
        request.httpBody = body
        let box = Box()
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { data, response, error in
            box.result = (data, response as? HTTPURLResponse, error)
            done.signal()
        }.resume()
        done.wait()
        let (data, response, error) = box.result
        if let error { throw error }
        guard let data, let response else { throw FixtureError("no reply from the fixture server") }
        guard response.statusCode == 200 else {
            let reason = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw FixtureError("\(method) \(path): \(reason ?? "status \(response.statusCode)")")
        }
        return data
    }

    private final class Box: @unchecked Sendable {
        var result: (Data?, HTTPURLResponse?, Error?) = (nil, nil, nil)
    }
}

struct FixtureError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}
