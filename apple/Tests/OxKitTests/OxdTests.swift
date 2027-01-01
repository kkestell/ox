import Foundation
import Observation
import Testing
@testable import OxKit

// Daemon is a real oxd in a folder of its own, whose sessions run
// scripts/apple/agent.py. make test-apple gives its path as OXD.
private final class Daemon {
    private static let repo = URL(filePath: #filePath).appending(path: "../../../..").standardizedFileURL
    let root: URL
    private let process = Process()

    var socket: String { root.appending(path: "state/oxd.sock").path }
    var work: String { root.appending(path: "work").path }

    init(turns: [String: [Any]] = [:]) throws {
        let files = FileManager.default
        // Short, since a socket's path is, and resolved, as oxd names directories.
        root = URL(filePath: "/private/tmp/ox-kit.\(UUID().uuidString.prefix(8))")
        try files.createDirectory(at: root.appending(path: "work"), withIntermediateDirectories: true)
        let built = ProcessInfo.processInfo.environment["OXD"] ?? Self.repo.appending(path: "target/debug/oxd").path
        try files.copyItem(atPath: built, toPath: root.appending(path: "oxd").path)
        // oxd runs the ox-agent beside it.
        try files.copyItem(at: Self.repo.appending(path: "scripts/apple/agent.py"), to: root.appending(path: "ox-agent"))
        try JSONSerialization.data(withJSONObject: turns).write(to: root.appending(path: "turns.json"))
        process.executableURL = root.appending(path: "oxd")
        process.arguments = ["--remote-port", "0"]
        process.environment = [
            "HOME": root.path, "PATH": "\(root.path):/usr/bin:/bin",
            "OX_STATE_DIR": root.appending(path: "state").path, "OX_DATA_DIR": root.appending(path: "data").path,
        ]
        process.standardInput = FileHandle.nullDevice
        let log = root.appending(path: "oxd.log")
        try Data().write(to: log)
        process.standardError = try FileHandle(forWritingTo: log)
        try process.run()
    }

    deinit {
        process.terminate()
        process.waitUntilExit()
        try? FileManager.default.removeItem(at: root)
    }
}

// Shown is what the app shows of a checkout and its files.
@MainActor
@Observable
private final class Shown {
    var folder: Loaded<[FolderEntry]>?
    var file: Loaded<FileContents>?
    var image: Loaded<FileContents>?
    var files: Loaded<[ChangedFile]>?
    var diff: Loaded<FileDiff>?
}

// git runs Git in directory as its user does.
private func git(_ arguments: [String], in directory: String) throws {
    let git = Process()
    git.executableURL = URL(filePath: "/usr/bin/git")
    git.arguments = ["-c", "user.name=a", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false"] + arguments
    git.currentDirectoryURL = URL(filePath: directory)
    try git.run()
    git.waitUntilExit()
    try #require(git.terminationStatus == 0)
}

@MainActor
private final class App {
    let daemon: Daemon
    let store: Store

    init(turns: [String: [Any]] = [:]) async throws {
        daemon = try Daemon(turns: turns)
        let socket = daemon.socket
        store = Store(
            dial: { try await dial(path: socket) }, retryDelay: .milliseconds(20),
            folder: daemon.root.appending(path: "app"))
        store.start()
        try await waitUntil { [store] in store.listing != nil && !store.harnesses.isEmpty }
        store.addWorkspace(path: daemon.work)
        try await waitUntil { [store] in store.shownNewSession != nil }
    }

    var live: LiveTranscript? {
        if case .live(_, let live) = store.transcript { live } else { nil }
    }

    var shown: Session? { store.selectedSession.flatMap { store.listing?.sessions[$0] } }

    var replies: [String] {
        (live?.rows ?? []).compactMap {
            guard case .reply(let chunk) = $0.kind else { return nil }
            return chunk.compactMap { if case .paragraph(let text) = $0 { String(text.characters) } else { nil } }.joined()
        }
    }

    var calls: [ToolCall] {
        (live?.rows ?? []).compactMap { if case .tool(let call) = $0.kind { call } else { nil } }
    }

    // begin starts a session with prompt and waits for its transcript.
    func begin(_ prompt: String, mode: ApprovalMode = .yolo) async throws -> String {
        store.openNewSession()
        let draft = try #require(store.shownNewSession)
        try await waitUntil { [store] in store.newSession(draft.id)?.form.picks.model != nil }
        var form = try #require(store.newSession(draft.id)).form
        form.mode = mode
        store.editNewSession(draft.id, form)
        store.setDraft(draft.id, prompt)
        store.submit(draft.id, .send)
        try await waitUntil { self.live != nil && self.shown != nil }
        return try #require(store.selectedSession)
    }

    func idle() async throws {
        try await waitUntil { self.shown?.state == .ready && self.live?.waiting.isEmpty == true }
    }
}

// The app against a real oxd, which says whether the two agree on the
// protocol.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct OxdTests {
    @Test func aSessionRunsAndSettles() async throws {
        let app = try await App()
        #expect(app.store.harnesses.first?.id == "ox")
        let id = try await app.begin("Hello")
        try await app.idle()
        #expect(app.replies == ["You said: Hello"])
        #expect(app.shown?.title == "Hello")
        #expect(app.store.sessionGroups.workspaces.map(\.id) == [app.daemon.work])
        #expect(app.store.settingMenus(id).map(\.current) == ["stand-in/test-model", "", "yolo"])
        #expect(app.store.limits(id).map(\.name) == ["5h", "7d"])

        app.store.configure(id, SettingChange(.model, "stand-in/deep-model"))
        try await waitUntil {
            app.store.canConfigure(id) && app.store.settingMenus(id)[1].choices.map(\.value) == ["low", "high"]
        }
        app.store.configure(id, SettingChange(.mode, "manual"))
        try await waitUntil { app.shown?.mode == .manual && app.store.canArchive(id) }
        // oxd tells of each change before it confirms it, and the next waits until it has.
        app.store.archive(id)
        try await waitUntil { app.store.canUnarchive(id) }
        app.store.unarchive(id)
        try await waitUntil { app.store.canArchive(id) }
        app.store.askToDelete(id)
        app.store.delete()
        try await waitUntil { app.store.listing?.sessions[id] == nil && app.store.selection == nil }
        #expect(app.store.failure == nil)
    }

    // Each tool's output reads, and its row has something to open.
    @Test func eachCallShowsWhatItDid() async throws {
        func call(_ name: String, _ arguments: [String: Any]) -> [Any] { ["call", name, arguments] }
        let app = try await App(turns: ["tools": [
            call("write", ["path": "a.txt", "content": "one\ntwo\n"]),
            call("read", ["path": "a.txt"]),
            call("edit", ["path": "a.txt", "old_string": "two", "new_string": "three"]),
            call("grep", ["pattern": "three"]),
            call("glob", ["pattern": "*.txt"]),
            call("shell", ["command": "echo hi", "description": "Greet"]),
            call("shell_process", ["action": "list"]),
            call("cron", ["action": "create", "schedule": "0 0 1 1 *", "command": "true", "description": "Greet"]),
            call("cron", ["action": "list"]),
            call("create_session", ["name": "child", "message": "Hello"]),
            call("list_models", [:]),
            call("list_sessions", [:]),
            call("read", ["path": "missing.txt"]),
        ]])
        _ = try await app.begin("tools")
        try await app.idle()
        let calls = app.calls
        #expect(calls.map(\.status) == Array(repeating: .done, count: 12) + [.failed])
        let shown = calls.map { ToolDisplay($0, directory: app.daemon.work) }
        #expect(!shown.map(\.bodies.isEmpty).contains(true))
        #expect(shown[1].bodies == [.code("one\ntwo\n", language: "txt", first: 1)])
        guard case .diff(let lines)? = shown[2].bodies.first else {
            Issue.record("the edit shows \(shown[2].bodies)")
            return
        }
        #expect(lines.filter { $0.kind != .same }.map(\.text) == ["two", "three"])
        #expect(shown[3].bodies == [.matches(path: "a.txt", [
            .init(path: "a.txt", line: 2, text: "three"),
        ])])
        #expect(shown[4].bodies == [.files(["a.txt"])])
        #expect(shown[5].bodies == [.code("echo hi", language: "sh", first: nil), .text("hi\n")])
        #expect(shown[8].bodies == [.text("Greet (0 0 1 1 *)")])
        guard case .session(let child)? = shown[9].bodies.last else {
            Issue.record("the start of a session shows \(shown[9].bodies)")
            return
        }
        try await waitUntil { app.store.listing?.sessions[child]?.name == "child" }
    }

    // What an agent writes shows among its checkout's changes, and opens to its
    // diff.
    @Test func changesShowAsAnAgentWorks() async throws {
        let app = try await App(turns: ["edit": [
            ["call", "write", ["path": "a.txt", "content": "one\nthree\n"]],
            ["call", "write", ["path": "b.txt", "content": "new\n"]],
        ]])
        let work = app.daemon.work
        try "one\ntwo\n".write(toFile: work + "/a.txt", atomically: true, encoding: .utf8)
        try git(["init", "--quiet", "--initial-branch=main"], in: work)
        try git(["add", "a.txt"], in: work)
        try git(["commit", "--quiet", "--message=a"], in: work)
        app.store.frontmost = true
        let surveying = Task { await app.store.survey([work]) {} }
        defer { surveying.cancel() }
        try await waitUntil { app.store.place(of: work)?.checkout == Checkout(path: work, head: "main", changed: false, unmerged: 0) }

        let shown = Shown()
        let following = [
            Task { await app.store.followChanges(in: work, .uncommitted) { shown.files = $0 } },
            Task { await app.store.followDiff(in: work, .uncommitted, path: "a.txt", from: nil) { shown.diff = $0 } },
        ]
        defer { following.forEach { $0.cancel() } }
        try await waitUntil { shown.files == .value([]) && shown.diff == .value(FileDiff(hunks: [], cut: false)) }

        _ = try await app.begin("edit")
        try await waitUntil {
            shown.files == .value([
                ChangedFile(path: "a.txt", from: nil, change: .modified, lines: .init(added: 1, removed: 1)),
                ChangedFile(path: "b.txt", from: nil, change: .added, lines: .init(added: 1, removed: 0)),
            ]) && shown.diff == .value(FileDiff(hunks: [.init(old: 1, new: 1, lines: [" one", "-two", "+three"])], cut: false))
        }
        #expect(app.store.place(of: work)?.checkout.changed == true)
    }

    // Folders and files show what they have, outside a repository too, and
    // again as an agent changes them in one.
    @Test func filesShowAsAnAgentWorks() async throws {
        let app = try await App(turns: ["edit": [["call", "write", ["path": "src/b.txt", "content": "new\n"]]]])
        let work = app.daemon.work
        try FileManager.default.createDirectory(atPath: work + "/src", withIntermediateDirectories: true)
        try "old\n".write(toFile: work + "/src/b.txt", atomically: true, encoding: .utf8)
        try png.write(to: URL(filePath: work + "/a.png"))
        let shown = Shown()
        let following = [
            Task { await app.store.followFolder(work) { shown.folder = $0 } },
            Task { await app.store.followFile(work + "/src/b.txt") { shown.file = $0 } },
            Task { await app.store.followFile(work + "/a.png") { shown.image = $0 } },
        ]
        defer { following.forEach { $0.cancel() } }
        let entries = [FolderEntry(name: "src", folder: true), FolderEntry(name: "a.png", folder: false)]
        try await waitUntil {
            shown.folder == .value(entries) && shown.file == .value(.text("old\n")) && shown.image == .value(.image(png))
        }
        try git(["init", "--quiet", "--initial-branch=main"], in: work)
        try git(["add", "src"], in: work)
        try git(["commit", "--quiet", "--message=a"], in: work)
        _ = try await app.begin("edit")
        try await waitUntil { shown.file == .value(.text("new\n")) && shown.folder == .value(entries) }

        for path in [work + "/missing", work + "/src"] {
            let failed = Shown()
            let reading = Task { await app.store.followFile(path) { failed.file = $0 } }
            defer { reading.cancel() }
            try await waitUntil { if case .failed? = failed.file { true } else { false } }
        }
    }

    // ToolDisplay knows how to show every tool agents have, and no other.
    @Test func everyToolHasADisplay() async throws {
        let app = try await App()
        _ = try await app.begin("tools")
        try await app.idle()
        #expect(Set(try #require(app.replies.first).split(separator: " ").map(String.init)) == toolNames)
    }

    @Test func approvalsWaitForTheUser() async throws {
        let app = try await App()
        let id = try await app.begin("shell Greet: echo hi", mode: .manual)
        try await waitUntil { app.store.front(id) != nil && app.shown?.asking == true }
        let approval = try #require(app.store.front(id))
        #expect(approval.display(directory: app.daemon.work).verb == "Greet")
        app.store.allow(id, approval)
        try await app.idle()
        #expect(app.calls.map(\.status) == [.done])

        app.store.setDraft(id, "shell Greet: echo hi")
        app.store.submit(id, .send)
        try await waitUntil { app.store.front(id) != nil }
        let second = try #require(app.store.front(id))
        var draft = ApprovalDraft()
        draft.reply = "Not now."
        app.store.setDraft(id, second, draft)
        app.store.deny(id, second)
        try await app.idle()
        #expect(app.calls.last?.status == .failed)
        #expect(app.calls.last?.result?.contains("Not now.") == true)
    }

    @Test func promptsWaitSteerAndStopATurn() async throws {
        let app = try await App()
        let id = try await app.begin("quiet")
        try await waitUntil { app.replies.first == "Working 0." && app.store.canSteer(id) }
        func submit(_ text: String, _ submit: Submit) async throws {
            try await waitUntil { app.store.chat(id).request == nil }
            app.store.setDraft(id, text)
            app.store.submit(id, submit)
        }
        try await submit("First", .queue)
        try await submit("Second", .queue)
        try await waitUntil { app.store.followUps(id).map(\.text) == ["First", "Second"] }
        app.store.removeFollowUp(id, app.store.followUps(id)[0])
        try await waitUntil { app.store.canOpenFollowUp(id) && app.store.followUps(id).count == 1 }
        #expect(app.store.openLastFollowUp(id))
        app.store.editFollowUpText(id, "Third")
        app.store.saveFollowUp(id)
        // oxd tells of the edit before it confirms the save, and nothing sends until it has.
        try await waitUntil {
            app.store.followUps(id).map(\.text) == ["Third"] && app.store.chat(id).followUpWork == nil
        }
        try await submit("Now", .stopAndSend)
        try await waitUntil { app.replies.contains("You said: Now") }
        try await app.idle()
        #expect(app.live?.rows.contains { $0.kind == .notice("Interrupted") } == true)
        #expect(app.store.followUps(id).isEmpty)
        #expect(!app.replies.contains("You said: Third"), "stopping drops the queue")
    }

    @Test func aCommandLeftRunningStops() async throws {
        let app = try await App()
        let id = try await app.begin("shell Serve: sleep 600")
        try await waitUntil { app.shown?.processes.first?.state == .background }
        app.store.stopProcess(id, try #require(app.shown?.processes.first))
        try await waitUntil { app.shown?.processes.first?.finished == true }
        #expect(app.shown?.processes.first?.status == .cancelled)
        #expect(app.store.failure == nil)
    }

    @Test func aRefusedSessionKeepsItsPrompt() async throws {
        let app = try await App()
        let folder = app.daemon.root.appending(path: "missing")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        app.store.addWorkspace(path: folder.path())
        try await waitUntil { app.store.sessionGroups.workspaces.count == 2 }
        try FileManager.default.removeItem(at: folder)
        let draft = try #require(app.store.shownNewSession).id
        app.store.setDraft(draft, "Hello")
        try await waitUntil { app.store.canCreate(draft) }
        app.store.create(draft)
        try await waitUntil { app.store.chat(draft).error != nil }
        #expect(app.store.draft(draft) == "Hello")
    }

    @Test func theSettingsSayWhetherOxdHasASearchKey() async throws {
        let app = try await App()
        app.store.loadSearchKey()
        try await waitUntil { app.store.searchKey == SearchKey(saved: false) }
        app.store.removeSearchKey()
        try await waitUntil { app.store.searchKey == SearchKey(saved: false) }
    }

    @Test func anMcpServerIsSavedOnceItWorks() async throws {
        let app = try await App()
        app.store.loadMcpServers()
        try await waitUntil { app.store.mcpServers.saved == [] }
        let fixture = URL(filePath: #filePath).appending(path: "../../../../crates/oxd/tests/fixtures/mcp/server")
        let server = McpServerDraft(
            name: "probe", command: "sh", args: [fixture.standardizedFileURL.path], env: ["TOKEN": "red"])
        app.store.saveMcpServer(server, replacing: nil)
        try await waitUntil { !app.store.mcpServers.changing }
        #expect(app.store.mcpServers.refusal == nil)
        #expect(app.store.mcpServers.saved?.first?.env == ["TOKEN"])
        app.store.removeMcpServer("probe")
        try await waitUntil { app.store.mcpServers == McpServers(saved: []) }
    }

    // An iPhone that scanned the code reaches oxd's port for devices.
    @Test func aPairedDeviceConnects() async throws {
        let app = try await App()
        app.store.loadPairing()
        try await waitUntil { app.store.pairing != nil }
        guard case .value(let pairing)? = app.store.pairing, let code = pairing.code else {
            Issue.record("no code: \(String(describing: app.store.pairing))")
            return
        }
        let scanned = try #require(Pairing(code: code))
        let near = try #require(scanned.moved(host: "127.0.0.1", port: String(scanned.port)))
        let phone = Store(pairing: near, retryDelay: .milliseconds(20), folder: app.daemon.root.appending(path: "phone"))
        phone.start()
        try await waitUntil { phone.listing != nil }
        app.store.unpairDevices()
        try await waitUntil { if case .down(let error?) = phone.link { error.contains("not paired") } else { false } }
        #expect(phone.listing == nil, "the error shows in place of the sessions")
        phone.suspend()
    }
}
