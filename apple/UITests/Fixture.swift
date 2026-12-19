import Foundation

// Spec describes the oxd a test starts: its workspaces and sessions.
// apple/test_support.py builds that oxd, for both UI test runners.
struct Spec: Encodable {
    var workspaces: [WorkspaceSpec] = []
    var sessions: [SessionSpec] = []
    var claude = false
}

struct WorkspaceSpec: Encodable {
    var name: String
    var files: [String: String] = [:]
}

struct SessionSpec: Encodable {
    var workspace: String
    // prompt is the session's first prompt, and the session waits for its
    // turn and title.
    var prompt: String
}

// Fixture is one disposable oxd, served by test_support.py.
struct Fixture: Decodable {
    struct Workspace: Decodable {
        let id: String
    }

    struct Session: Decodable {
        let id: String
    }

    let id: String
    let socket: String
    // pairing is the code that pairs the iPhone app with the fixture's oxd,
    // which only apple/iOS/test.py serves.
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

    // call sends oxd one JSON-RPC request, as another client would, and
    // returns its result.
    @discardableResult
    func call(_ method: String, _ params: [String: Any] = [:]) throws -> Any {
        let body = try JSONSerialization.data(withJSONObject: ["method": method, "params": params])
        let reply = try JSONSerialization.jsonObject(with: Self.request("POST", "oxd/\(id)/call", body: body))
        return (reply as? [String: Any])?["result"] as Any
    }

    // waitIdle lets the host wait for the daemon, without polling from the
    // simulator while the app is in the background.
    func waitIdle(_ session: String) throws {
        let body = try JSONSerialization.data(withJSONObject: ["session_id": session])
        let reply = try JSONSerialization.jsonObject(with: Self.request("POST", "oxd/\(id)/wait-idle", body: body))
        let state = (reply as? [String: Any])?["state"] as? String
        guard state == "idle" else { throw FixtureError("session \(session) ended in state \(state ?? "unknown")") }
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
