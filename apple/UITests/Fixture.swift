import Foundation

// Spec describes the oxd a test starts: its workspaces and sessions.
// scripts/apple/fixtures.py builds that oxd, for both UI test runners.
struct Spec: Encodable {
    var workspaces: [WorkspaceSpec] = []
    var sessions: [SessionSpec] = []
}

struct WorkspaceSpec: Encodable {
    var name: String
    var files: [String: String] = [:]
    // committed are files in the first commit of its Git repository. It is in
    // none without them.
    var committed: [String: String] = [:]
}

struct SessionSpec: Encodable {
    var workspace: String
    // prompt is the session's first, whose turn ends or asks for approval
    // before the test starts.
    var prompt: String
}

// Fixture is one disposable oxd, served by scripts/apple/fixtures.py.
struct Fixture: Decodable {
    struct Workspace: Decodable {
        let id: String
    }

    struct Session: Decodable {
        let id: String
        // workspace is the name of the workspace it works in.
        let workspace: String
    }

    let id: String
    let socket: String
    // pairing is the code that pairs the iPhone app with the fixture's oxd,
    // which only make test-ios serves.
    let pairing: String?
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

    // send sends session a prompt, as another client would.
    func send(_ text: String, to session: String) throws {
        try call("call", ["type": "send", "session": Int(session)!, "text": text, "images": [], "queued": false])
    }

    // commit commits workspace's changes on a new branch, as from a terminal.
    func commit(_ workspace: String) throws { try call("commit", ["workspace": workspace]) }

    // waitIdle lets the host wait for the daemon, without polling from the
    // simulator while the app is in the background.
    func waitIdle(_ session: String) throws {
        let state = try call("wait-idle", ["session": Int(session)!])["state"] as? String
        guard state == "idle" else { throw FixtureError("session \(session) ended in state \(state ?? "unknown")") }
    }

    // unread is whether the session has something the user has yet to see.
    func unread(_ session: String) throws -> Bool {
        try call("unread", ["session": Int(session)!])["unread"] as? Bool == true
    }

    @discardableResult
    private func call(_ path: String, _ body: [String: Any]) throws -> [String: Any] {
        let body = try JSONSerialization.data(withJSONObject: body)
        let reply = try JSONSerialization.jsonObject(with: Self.request("POST", "oxd/\(id)/\(path)", body: body))
        return reply as? [String: Any] ?? [:]
    }

    private static func request(_ method: String, _ path: String, body: Data? = nil) throws -> Data {
        guard let server else { throw FixtureError("run the UI tests with make test-mac or make test-ios") }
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
