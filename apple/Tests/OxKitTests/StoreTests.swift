import Foundation
import Observation
import Testing
@testable import OxKit

// RecordingNotifier records the notices the store posts and withdraws; it is
// observable so a test can wait on them.
@MainActor
@Observable
private final class RecordingNotifier: Notifier {
    var posted: [Notice] = []
    var withdrawn: [NoticeKey] = []

    func post(_ notice: Notice) { posted.append(notice) }
    func withdraw(_ key: NoticeKey) { withdrawn.append(key) }
}

// Changes records whether anything that read observed while changes
// tracked it has changed since.
private final class Changes: @unchecked Sendable {
    var changed = false
}

@MainActor
private func changes(_ read: () -> Void) -> Changes {
    let result = Changes()
    withObservationTracking(read) { result.changed = true }
    return result
}

// ControlledImageProvider takes a load request at once, as the drop handler
// makes it, and delivers the data or an error when the test tells it.
private final class ControlledImageProvider: NSItemProvider, @unchecked Sendable {
    private var loaded: (@Sendable (Data?, (any Error)?) -> Void)?
    var started: Bool { loaded != nil }

    override init() {
        super.init()
        registerDataRepresentation(forTypeIdentifier: "public.png", visibility: .all) { _ in nil }
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func loadDataRepresentation(
        forTypeIdentifier typeIdentifier: String,
        completionHandler: @escaping @Sendable (Data?, (any Error)?) -> Void
    ) -> Progress {
        loaded = completionHandler
        return Progress(totalUnitCount: 1)
    }

    func finish(_ result: Result<Data, any Error>) {
        let completion = loaded
        loaded = nil
        switch result {
        case .success(let data): completion?(data, nil)
        case .failure(let error): completion?(nil, error)
        }
    }
}

// TemporaryFolder is a folder that goes with it.
final class TemporaryFolder {
    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

    deinit { try? FileManager.default.removeItem(at: url) }
}

// Harness runs a store that dials a Unix socket the test listens on; the
// test drives the other end of each connection as oxd.
@MainActor
private final class Harness {
    var peers: [Peer] = []
    var store: Store!
    let notices = RecordingNotifier()
    let folder: TemporaryFolder
    // watch, repositories and conversation are the IDs of the streams the
    // store reads.
    private(set) var watch = 0
    private(set) var repositories = 0
    private(set) var conversation = 0
    private let listener: UnixPeerListener

    init(folder: TemporaryFolder = TemporaryFolder()) throws {
        listener = try UnixPeerListener()
        self.folder = folder
        store = Store(dial: { [unowned self] in
            let connection = try await dial(path: listener.path)
            peers.append(try await listener.accept())
            return connection
        }, retryDelay: .zero, notifier: notices, folder: folder.url)
    }

    var peer: Peer { peers.last! }

    // connect starts the store and answers what it first asks for.
    func connect(
        _ sessions: [[String: Any]] = [sessionFields(1), sessionFields(2)], workspaces: [String] = [],
        ticked: [[String: Any]] = [], usage: [[String: Any]] = []
    ) async throws {
        store.start()
        try await waitUntil { if case .up = self.store.link { true } else { false } }
        try await list(sessions, workspaces: workspaces, ticked: ticked, usage: usage)
    }

    // list answers with sessions, and with workspaces beside those the user's
    // own sessions started in.
    func list(
        _ sessions: [[String: Any]], workspaces: [String] = [], ticked: [[String: Any]] = [],
        usage: [[String: Any]] = []
    ) async throws {
        let asked = try await peer.requests(4)
        #expect(asked.map(\.type) == ["list_harnesses", "read_chosen_models", "watch_sessions", "git"])
        watch = asked[2].id
        repositories = asked[3].id
        let harnesses = [["id": "ox", "name": "Ox"], ["id": "claude", "name": "Claude Code"]]
        let origins = sessions.filter { $0["parent"] is NSNull }.map { $0["origin"] as! String }
        var lines = [
            answer(asked[0].id, "harnesses", ["harnesses": harnesses]),
            answer(asked[1].id, "harness_models", ["models": ticked]),
        ]
        lines += sessions.map { answer(watch, "session", ["session": $0]) }
        lines.append(workspaceList(workspaces + origins))
        lines += usage.map { answer(watch, "usage", ["usage": $0]) }
        lines.append(answer(watch, "snapshot_end"))
        try await peer.write(lines)
        try await waitUntil { self.store.listing != nil && !self.store.harnesses.isEmpty }
    }

    // open selects a session and answers its conversation.
    func open(_ session: String, _ items: [Any] = [], first: Int = 0) async throws {
        store.select(session)
        try await converse(session, items, first: first)
    }

    func converse(_ session: String, _ items: [Any] = [], first: Int = 0) async throws {
        let request = try await peer.request()
        #expect(request.type == "open_conversation")
        #expect(request.fields["session"] as? Int == Int(session))
        #expect(request.fields["span"] as? [String: Int] == ["newest": 100])
        conversation = request.id
        let lines = items.enumerated().map { answer(conversation, "item", item(first + $0.offset, $0.element)) }
        try await peer.write(lines + [answer(conversation, "snapshot_end")])
        try await waitUntil { self.live != nil }
    }

    // tell has oxd tell of a session's change, and waits until it shows.
    func tell(_ fields: [String: Any]) async throws {
        let session: Session = decoded(fields)
        try await peer.write(answer(watch, "session", ["session": fields]))
        try await waitUntil { self.store.listing?.sessions[session.id] == session }
    }

    private func workspaceList(_ paths: [String], names: [String: String] = [:]) -> String {
        let rows = Set(paths).map { ["path": $0, "name": names[$0] as Any? ?? NSNull()] }
        return answer(watch, "workspaces", ["workspaces": rows])
    }

    // share has oxd tell of a change of the workspaces, and waits until it
    // shows.
    func share(_ paths: [String], names: [String: String] = [:]) async throws {
        try await peer.write(workspaceList(paths, names: names))
        try await waitUntil {
            self.store.listing.map { Set($0.workspaces.map(\.path)) == Set(paths)
                && $0.workspaces.allSatisfy { $0.name == names[$0.path] } } == true
        }
    }

    // change has oxd change the open conversation.
    func change(_ type: String, _ fields: [String: Any]) async throws {
        try await peer.write(answer(conversation, type, fields))
    }

    // look has oxd tell of the repository at /w, and waits until it shows.
    func look(scan: Int) async throws {
        let checkout: [String: Any] = ["path": "/w", "head": "main", "changed": true, "unmerged": 0]
        let repository: [String: Any] = ["id": "/w/.git", "base": "main", "checkouts": [checkout]]
        try await peer.write(answer(repositories, "repository", ["repository": repository, "scan": scan]))
        try await waitUntil { self.store.place(of: "/w")?.scan == scan }
    }

    // reconnect closes oxd's end and waits for the store's next connection.
    func reconnect() async throws {
        guard case .up(let first) = store.link else {
            Issue.record("link is \(store.link)")
            return
        }
        peer.shut()
        try await waitUntil { if case .up(let c) = self.store.link { c !== first } else { false } }
    }

    // next reads the next request, which shows that no other came before it.
    @discardableResult
    func next(_ type: String, sourceLocation: SourceLocation = #_sourceLocation) async throws -> Peer.Request {
        let request = try await peer.request()
        #expect(request.type == type, sourceLocation: sourceLocation)
        return request
    }

    // draft opens a new-session draft whose harnesses have told their models.
    func draft(_ text: String = "", in workspace: String? = nil) async throws -> String {
        store.openNewSession(workspace: workspace)
        for request in try await peer.requests(2) {
            #expect(request.type == "list_models")
            try await peer.write(answer(request.id, "models", ["models": [
                ["id": "m1", "name": "M1", "efforts": [["value": "low", "name": "Low"], ["value": "high", "name": "High"]]],
                ["id": "m2", "name": "M2", "efforts": []],
            ]]))
        }
        let id = try #require(store.shownNewSession).id
        try await waitUntil { self.store.modelGroups.allSatisfy { !$0.models.isEmpty } }
        if !text.isEmpty { store.setDraft(id, text) }
        return id
    }

    var live: LiveTranscript? {
        if case .live(_, let transcript) = store.transcript { transcript } else { nil }
    }
}

private func approval(_ id: String, call: String = "a") -> [String: Any] {
    ["id": id, "call": call, "tool": "shell", "path": "/w", "arguments": ["command": "ls", "description": "List"]]
}

private func prompt(_ id: Int, _ text: String, queued: Bool = true, images: [String] = []) -> [String: Any] {
    ["id": id, "message": message(text, images: images), "queued": queued]
}

@MainActor
@Observable
private final class ShownFiles {
    var paths: [[String]] = []
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct StoreTests {
    // MARK: Git changes

    // The files are asked for once at a time. Looks meanwhile are answered
    // together, and a new connection asks again.
    @Test func changedFilesFollowEachLook() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.look(scan: 1)
        let shown = ShownFiles()
        let following = Task {
            await h.store.followChanges(in: "/w", .uncommitted) {
                if case .value(let files) = $0 { shown.paths.append(files.map(\.path)) }
            }
        }
        func reply(_ request: Peer.Request, _ path: String) async throws {
            #expect(request.fields["request"] as? String == "list_changes")
            let file: [String: Any] = ["path": path, "from": NSNull(), "change": "added", "lines": NSNull()]
            let count = shown.paths.count
            try await h.peer.write(answer(request.id, "changes", ["files": [file]]))
            try await waitUntil { shown.paths.count == count + 1 }
        }
        let first = try await h.next("git")
        try await h.look(scan: 2)
        try await h.look(scan: 3)
        try await reply(first, "a")
        try await reply(h.next("git"), "b")

        try await h.reconnect()
        try await h.list([])
        try await reply(h.next("git"), "c")
        #expect(shown.paths == [["a"], ["b"], ["c"]])
        following.cancel()
        await following.value
    }

    // oxd looks once the link is up, and again when the user returns.
    @Test func aSurveyLooksAgainWhenTheUserReturns() async throws {
        let h = try Harness()
        h.store.frontmost = true
        let shown = ShownFiles()
        let surveying = Task { await h.store.survey(["/w"]) { shown.paths.append([]) } }
        try await h.connect()
        func look() async throws {
            let look = try await h.next("git")
            #expect(look.fields["request"] as? String == "refresh")
            #expect(look.fields["directories"] as? [String] == ["/w"])
            let count = shown.paths.count
            try await h.peer.write(answer(look.id, "accepted"))
            try await waitUntil { shown.paths.count == count + 1 }
        }
        try await look()
        h.store.frontmost = false
        h.store.frontmost = true
        try await h.next("read_chosen_models")
        try await look()
        surveying.cancel()
        await surveying.value
    }

    // MARK: Files

    // Outside a repository a file is read once, and again on a new connection.
    // In one, it is read at each look.
    @Test func aFileIsReadAsItsRepositoryIsLookedAt() async throws {
        let h = try Harness()
        try await h.connect()
        let shown = ShownFiles()
        let following = Task {
            await h.store.followFile("/w/a") { if case .value(.text(let text)) = $0 { shown.paths.append([text]) } }
        }
        func reply(_ text: String) async throws {
            let request = try await h.next("files")
            #expect(request.fields["request"] as? String == "read" && request.fields["path"] as? String == "/w/a")
            let count = shown.paths.count
            try await h.peer.write(answer(request.id, "text", ["text": text]))
            try await waitUntil { shown.paths.count == count + 1 }
        }
        try await reply("one")
        try await h.reconnect()
        try await h.list([])
        try await reply("two")
        try await h.look(scan: 1)
        try await reply("three")
        try await h.look(scan: 2)
        try await reply("four")
        following.cancel()
        await following.value
    }

    // What is asked for at once goes in one request, and only what is yet to be
    // found is asked for again.
    @Test func theFilesAgentsNameAreFoundTogetherAndOnce() async throws {
        let h = try Harness()
        try await h.connect()
        func answerFind(_ paths: [String], _ files: [Any]) async throws {
            let request = try await h.next("files")
            #expect(request.fields["request"] as? String == "find" && request.fields["directory"] as? String == "/w")
            #expect(request.fields["paths"] as? [String] == paths)
            try await h.peer.write(answer(request.id, "found_files", ["files": files]))
        }
        h.store.findFiles(["b", "a"], in: "/w")
        h.store.findFiles(["a", "c"], in: "/w")
        try await answerFind(["a", "b", "c"], ["/w/a", NSNull(), NSNull()])
        try await waitUntil { h.store.files == ["/w": ["a": "/w/a"]] }
        h.store.findFiles(["a"], in: "/w")
        h.store.findFiles(["a", "b"], in: "/w")
        try await answerFind(["b"], ["/w/src/b"])
        try await waitUntil { h.store.files == ["/w": ["a": "/w/a", "b": "/w/src/b"]] }
    }

    @Test func aSessionKeepsItsTabsAndFoldersUntilItIsDeleted() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1")
        h.store.arrange { $0.open("/w/a") }
        h.store.toggleFolder("/w/src")
        try await h.open("2")
        #expect(h.store.panes == Panes() && h.store.openFolders.isEmpty)
        h.store.arrange { $0.open("/w/b") }
        try await h.open("1")
        #expect(h.store.panes.files == ["/w/a"] && h.store.openFolders == ["/w/src"])
        h.store.toggleFolder("/w/src")
        #expect(h.store.openFolders.isEmpty)
        try await h.peer.write(answer(h.watch, "sessions_deleted", ["sessions": [1, 2]]))
        try await waitUntil { h.store.selection == nil }
        try await h.tell(sessionFields(2))
        try await h.open("2")
        #expect(h.store.panes == Panes())
    }

    // MARK: Connection

    @Test func aLostConnectionIsDialedAgainAndKeepsWhatShows() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1", [called("a", "Running")])
        let row = try #require(h.live?.rows.first)
        h.store.setDraft("1", "Unsent.")
        h.store.loadImage("i")
        try await h.next("read_image")
        try await h.reconnect()
        #expect(h.store.transcript.shown?.transcript.rows.first === row, "the transcript stays while it loads")
        #expect(!h.store.canSubmit("1", .send))
        let asked = try await h.peer.requests(6)
        #expect(asked.map(\.type)
            == ["list_harnesses", "read_chosen_models", "watch_sessions", "git", "read_image", "open_conversation"])
        try await h.peer.write([
            answer(asked[2].id, "session", ["session": sessionFields(1)]),
            answer(asked[2].id, "session", ["session": sessionFields(3)]), answer(asked[2].id, "snapshot_end"),
            answer(asked[4].id, "image", ["data": png.base64EncodedString()]),
            answer(asked[5].id, "item", item(0, called("a"))), answer(asked[5].id, "snapshot_end"),
        ])
        try await waitUntil { h.live != nil }
        #expect(h.live?.rows.first === row, "a row keeps its identity")
        #expect(h.live?.toolRunning == false)
        #expect(h.store.listing?.sessions.keys.sorted() == ["1", "3"], "the listing is replaced whole")
        #expect(h.store.image("i").load != .loading)
        #expect(h.store.draft("1") == "Unsent.")
    }

    @Test func anOxdNotListeningYetIsNoError() async throws {
        let path = try UnixPeerListener().path
        let folder = TemporaryFolder()
        var dials = 0
        let store = Store(dial: {
            dials += 1
            return try await dial(path: path)
        }, retryDelay: .milliseconds(1), folder: folder.url)
        store.start()
        while dials < 3 { try await Task.sleep(for: .milliseconds(1)) }
        guard case .down(nil) = store.link else {
            Issue.record("link is \(store.link)")
            return
        }
        store.suspend()
    }

    // A Mac that no longer pairs with the iPhone refuses every later dial.
    @Test func anUnpairedMacIsNotDialedAgain() async throws {
        let folder = TemporaryFolder()
        var dials = 0
        let store = Store(dial: {
            dials += 1
            throw Unpaired()
        }, retryDelay: .zero, folder: folder.url)
        store.start()
        try await waitUntil { if case .down(let error?) = store.link { error.contains("not paired") } else { false } }
        try await Task.sleep(for: .milliseconds(20))
        #expect(dials == 1)
    }

    // MARK: Transcript

    @Test func scrollingUpReadsTheEarlierPageOnce() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1", [said("C.")], first: 2)
        h.store.readEarlier()
        h.store.readEarlier()
        let page = try await h.next("open_conversation")
        #expect(page.fields["span"] as? [String: [String: Int]] == ["earlier": ["before": 2, "count": 100]])
        try await h.peer.write([
            answer(page.id, "item", item(0, said("A."))), answer(page.id, "item", item(1, said("B."))),
            answer(page.id, "snapshot_end"),
        ])
        try await waitUntil { h.live?.rows.count == 3 }
        h.store.readEarlier()
        h.store.loadPairing()
        try await h.next("read_pairing")
    }

    @Test func aSearchAsksForTheLatestTextOnceTheLastIsAnswered() async throws {
        let h = try Harness()
        try await h.connect()
        for text in ["f", "fo", "found "] { h.store.searchFor(text) }
        let first = try await h.next("search")
        #expect(first.fields["text"] as? String == "f")
        try await h.peer.write(answer(first.id, "passages", ["passages": [Any]()]))
        let second = try await h.next("search")
        #expect(second.fields["text"] as? String == "found")
        #expect(!h.store.search!.isAnswered)
        try await h.peer.write(refuse(second.id, "No."))
        try await waitUntil { h.store.search?.failure == "No." }
        h.store.endSearch()
        #expect(h.store.search == nil)
    }

    @Test func returnOpensAConversationOnceTheAnswerIsForTheLatestText() async throws {
        let h = try Harness()
        try await h.connect()
        func found(_ session: Int) -> [String: Any] {
            ["passages": [["session": session, "position": 0, "user": false, "excerpt": "Found."]]]
        }
        h.store.searchFor("f")
        let first = try await h.next("search")
        h.store.searchFor("found")
        h.store.openFirst()
        try await h.peer.write(answer(first.id, "passages", found(1)))
        let second = try await h.next("search")
        #expect(h.store.selectedSession == nil)
        try await h.peer.write(answer(second.id, "passages", found(2)))
        try await waitUntil { h.store.selectedSession == "2" }
    }

    @Test func aPassageReadsItsSessionBackToTheEntryUntilTheUserLeavesIt() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.searchFor("found")
        let passage: [String: Any] = ["session": 1, "position": 40, "user": false, "excerpt": "Found."]
        try await h.peer.write(answer(try await h.next("search").id, "passages", ["passages": [passage]]))
        try await waitUntil { h.store.search?.isAnswered == true }
        let result = try #require(h.store.searchResults.conversations.first)
        h.store.open(result: result.id)
        #expect(h.store.openResult == result.id)
        try await h.converse("1", [said("End.")], first: 300)
        let page = try await h.next("open_conversation")
        #expect(page.fields["span"] as? [String: [String: Int]] == ["earlier": ["before": 300, "count": 360]])
        let items = (0..<300).map { answer(page.id, "item", item($0, said($0 == 40 ? "Found." : "Other."))) }
        try await h.peer.write(items + [answer(page.id, "snapshot_end")])
        let found = Found(position: 40, words: ["found"])
        try await waitUntil { h.live?.row(of: found) == Row.ID(position: 40, part: 0) }
        #expect(h.store.found == found)
        h.store.select("2")
        #expect(h.store.found == nil)
        #expect(h.store.search != nil)
    }

    @Test func aFindAsksForTheLatestTextOnceTheLastIsAnsweredAndAgainAsMoreIsSaid() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1", [said("A fox.")], first: 300)
        h.store.find(.start)
        for text in ["f", "fo", "fox"] { h.store.findFor(text) }
        func answerFind(_ text: String, _ positions: Int...) async throws {
            let request = try await h.next("find")
            #expect(request.fields["text"] as? String == text && request.fields["session"] as? Int == 1)
            let items = positions.map { ["position": $0, "count": 1] }
            try await h.peer.write(answer(request.id, "found", ["items": items]))
        }
        try await answerFind("f", 300, 299)
        try await answerFind("fox", 300, 40)
        try await waitUntil { h.store.find?.count == "1 of 2" }
        let current = h.store.find?.current
        try await h.peer.write(answer(h.conversation, "item", item(301, said("Another fox."))))
        try await answerFind("fox", 301, 300, 40)
        try await waitUntil { h.store.find?.count == "2 of 3" }
        #expect(h.store.find?.current == current)
        // The next is further back than the transcript goes.
        h.store.find(.next)
        let page = try await h.next("open_conversation")
        #expect(page.fields["span"] as? [String: [String: Int]] == ["earlier": ["before": 300, "count": 360]])
        h.store.endFind()
        h.store.find(.next)
        #expect(h.store.find?.text == "fox", "it has the last text")
        h.store.select("2")
        #expect(h.store.find == nil)
    }

    @Test func aFindIsInTheFileLastUsedUntilTheChatIs() async throws {
        let h = try Harness()
        try await h.connect()
        #expect(!h.store.canFind(.start))
        try await h.open("1", [said("A fox.")])
        #expect(h.store.canFind(.start) && !h.store.canFind(.useSelection))
        h.store.arrange { $0.open("/a.md") }
        h.store.find(.useSelection)
        #expect(h.store.panes.find?.path == "/a.md" && h.store.panes.asSource == ["/a.md"])
        h.store.arrange { $0.use(nil) }
        h.store.find(.start)
        #expect(h.store.find != nil)
        h.store.arrange { $0.open("/a.png") }
        #expect(!h.store.canFind(.start))
    }

    @Test func leavingASessionDropsItsPage() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.select("1")
        let late = try await h.next("open_conversation")
        h.store.select("2")
        try await h.peer.write([answer(late.id, "item", item(0, said("Late."))), answer(late.id, "snapshot_end")])
        try await h.converse("2", [said("Shown.")])
        #expect(h.live?.rows.count == 1)
        #expect(h.store.transcript.shown?.id == "2")
    }

    @Test func workingShowsUnlessACallRuns() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, working)])
        try await h.open("1")
        #expect(h.store.showsWorking("1"))
        try await h.change("item", item(0, called("a", "Running")))
        try await waitUntil { !h.store.showsWorking("1") }
    }

    // MARK: Sending

    @Test func aSendTakesTheDraftAndARefusalReturnsIt() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.setDraft("1", "Go.")
        #expect(!h.store.canSubmit("1", .send), "the transcript has yet to load")
        try await h.open("1")
        h.store.setDraft("1", " \n")
        #expect(!h.store.canSubmit("1", .send), "blank")
        h.store.setDraft("1", "Go.")
        h.store.attach("1", .success([png]))
        #expect(h.store.canSubmit("1", .send))
        #expect(!h.store.canSubmit("1", .queue), "nothing to wait for")
        h.store.submit("1", .send)
        let request = try await h.next("send")
        #expect(request.fields["text"] as? String == "Go.")
        #expect(request.fields["images"] as? [String] == [png.base64EncodedString()])
        #expect(request.fields["queued"] as? Bool == false)
        #expect(h.store.draft("1") == "" && h.store.chat("1").images.isEmpty)
        #expect(!h.store.canConfigure("1"), "one request at a time")
        h.store.setDraft("1", "More.")
        try await h.peer.write(refuse(request.id, "The session is archived."))
        try await waitUntil { h.store.error("1") == "The session is archived." }
        #expect(h.store.draft("1") == "Go.\nMore.")
        #expect(h.store.chat("1").images.count == 1)
        h.store.submit("1", .send)
        try await h.peer.write(answer(try await h.next("send").id, "accepted"))
        try await waitUntil { h.store.chat("1").request == nil }
        #expect(h.store.error("1") == nil && h.store.draft("1") == "")
    }

    // A prompt leaves its text view as it is sent, not when SwiftUI next
    // updates the view, so a key pressed meanwhile doesn't bring it back.
    @Test func aSendFinishesAndClearsItsTextView() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1), sessionFields(2)])
        try await h.open("1")
        let editor = Editor(h.store, "1")
        editor.type("Caf")
        editor.composing = "é"
        h.store.submit("1", .send)
        editor.type(".")
        let request = try await h.next("send")
        #expect(request.fields["text"] as? String == "Café")
        #expect(h.store.draft("1") == ".")
        try await h.peer.write(answer(request.id, "accepted"))
        try await waitUntil { h.store.chat("1").request == nil }

        let other = Editor(h.store, "2")
        other.type("Later.")
        h.store.submit("1", .send)
        #expect(try await h.next("send").fields["text"] as? String == ".")
        #expect(other.text == "Later.", "another session's text view keeps its text")
    }

    @Test func aLostSendReturnsThePrompt() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1")
        h.store.setDraft("1", "Go.")
        h.store.submit("1", .send)
        try await h.reconnect()
        #expect(h.store.draft("1") == "Go.")
        #expect(h.store.error("1") == "The connection to oxd closed.")
    }

    @Test func aWorkingSessionTakesAPromptThreeWays() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, ["Working": ["work": 7]])])
        try await h.open("1")
        for (submit, types, queued) in [
            (Submit.send, ["send"], false), (.queue, ["send"], true), (.stopAndSend, ["interrupt", "send"], false),
        ] {
            h.store.setDraft("1", "Go.")
            h.store.submit("1", submit)
            let requests = try await h.peer.requests(types.count)
            #expect(requests.map(\.type) == types)
            #expect(requests.last?.fields["queued"] as? Bool == queued)
            if submit == .stopAndSend { #expect(requests[0].fields["work"] as? Int == 7) }
            try await h.peer.write(requests.map { answer($0.id, "accepted") })
            try await waitUntil { h.store.chat("1").request == nil }
        }
        h.store.interrupt("1")
        #expect(try await h.next("interrupt").fields["work"] as? Int == 7)
    }

    // MARK: Settings

    @Test func aModelComesWithAnEffortTickedForIt() async throws {
        let h = try Harness()
        let high = ["value": "high", "name": "High"]
        try await h.connect(ticked: [
            ["harness": "ox", "id": "m1", "name": "M1", "efforts": [high]],
            ["harness": "ox", "id": "m2", "name": "M2", "efforts": [high]],
        ])
        try await h.open("1")
        h.store.pickModel("1", harness: "ox", model: "m1")
        #expect(h.store.chat("1").request == nil, "it is on that one already")
        h.store.pickModel("1", harness: "ox", model: "m2")
        #expect(h.store.picking("1")?.model == "m2" && h.store.picking("1")?.enabled == true)
        let asked = try await h.peer.requests(3)
        #expect(asked.map(\.type) == ["configure", "list_models", "configure"])
        #expect(asked[0].fields["value"] as? String == "m2")
        #expect(asked[2].fields["setting"] as? String == "effort" && asked[2].fields["value"] as? String == "high")
        try await h.peer.write([answer(asked[0].id, "accepted"), refuse(asked[2].id, "No such effort.")])
        try await waitUntil { h.store.failure == "Can’t Change Effort: No such effort." }
        try await waitUntil { h.store.canConfigure("1") }
        h.store.setApprovals("1", .yolo)
        #expect(try await h.next("set_approval_mode").fields["mode"] as? String == "yolo")
    }

    // The user ticks models on another device, then returns to this one.
    @Test func theModelsTickedAreReadAgainInFront() async throws {
        let h = try Harness()
        try await h.connect()
        _ = try await h.draft()
        #expect(h.store.modelGroups[0].models.map(\.id) == ["m1", "m2"])
        h.store.frontmost = true
        try await h.peer.write(answer(try await h.next("read_chosen_models").id, "harness_models", ["models": [
            ["harness": "ox", "id": "m2", "name": "M2", "efforts": []],
        ]]))
        try await waitUntil { h.store.modelGroups.map { $0.models.map(\.id) } == [["m2"]] }
        #expect(h.store.shownNewSession?.form.picks.model == "m2")
    }

    @Test func theContextUsedIsHiddenWhileAnotherModelIsChosen() async throws {
        let h = try Harness()
        try await h.connect([
            sessionFields(1, context: 42), sessionFields(2, pending: ["effort": "high"], context: 42),
            sessionFields(3, pending: ["model": "m2"], context: 42), sessionFields(4),
        ])
        #expect(["1", "2", "3", "4"].map(h.store.contextUsed) == [42, 42, nil, nil])
        #expect(h.store.contextUsed(try await h.draft()) == nil)
    }

    @Test func limitsAreThoseOfTheSessionsModel() async throws {
        let h = try Harness()
        func usage(_ models: String, _ seconds: Int) -> [String: Any] {
            ["harness": "ox", "models": models, "limits": [["seconds": seconds, "used": 5, "resets": 0]]]
        }
        try await h.connect(usage: [usage("x", 60), usage("m", 3600)])
        #expect(h.store.limits("1").map(\.seconds) == [3600])
        let draft = try await h.draft()
        #expect(h.store.limits(draft).map(\.seconds) == [3600])
        try await h.peer.write(answer(h.watch, "usage", ["usage": usage("m", 7200)]))
        try await waitUntil { h.store.limits("1").map(\.seconds) == [7200] }
    }

    // MARK: Approvals

    @Test func anAnswerHidesItsApprovalUnlessOxdRefuses() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, working, asking: true)])
        try await h.open("1", [called("a", "Pending")])
        try await h.change("approvals", ["approvals": [approval("x"), approval("y", call: "b")]])
        try await waitUntil { h.store.waiting("1").count == 2 }
        #expect(h.store.awaiting("1") == ["a", "b"])
        let front = try #require(h.store.front("1"))
        var draft = ApprovalDraft()
        draft.reply = " Use rg. "
        h.store.setDraft("1", front, draft)
        #expect(!h.store.canAllow("1", front), "a reply is a reason to deny")
        h.store.deny("1", front)
        #expect(h.store.waiting("1").map(\.id) == ["y"])
        let request = try await h.next("answer_approval")
        #expect(request.fields["approval"] as? String == "x")
        #expect(request.fields["decision"] as? [String: [String: String]] == ["deny": ["reason": "Use rg."]])
        try await h.peer.write(refuse(request.id, "Try again."))
        try await waitUntil { h.store.waiting("1").count == 2 }
        #expect(h.store.error("1") == "Try again." && h.store.draft("1", front).replied)

        h.store.setDraft("1", front, ApprovalDraft())
        h.store.allow("1", front)
        let allowed = try await h.next("answer_approval")
        #expect(allowed.fields["decision"] as? String == "allow")
        try await h.peer.write(answer(allowed.id, "accepted"))
        try await h.change("approvals", ["approvals": [approval("y", call: "b")]])
        try await waitUntil { h.live?.approvals.count == 1 }
        #expect(h.store.front("1")?.id == "y")
        #expect(h.store.chat("1").answering.isEmpty)
    }

    // MARK: Notices and unread

    @Test func noticesTellOfWhatTheUserIsNotLookingAt() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1), sessionFields(2, unread: "old")])
        #expect(h.notices.posted.isEmpty, "what was so before the app connected is no news")
        h.store.frontmost = true
        try await h.next("read_chosen_models")
        try await h.open("1")
        try await h.tell(sessionFields(1, working, asking: true))
        #expect(h.notices.posted.isEmpty, "the user is looking at it")
        try await h.tell(sessionFields(2, working, asking: true))
        #expect(h.notices.posted == [
            Notice(key: .approval("2"), title: "Session 2", body: "Waiting for approval"),
        ])
        try await h.tell(sessionFields(2, unread: "u1"))
        #expect(h.notices.withdrawn == [.approval("2")])
        #expect(h.notices.posted.count == 1, "the sidebar tells of a turn while the app is in front")
        h.store.frontmost = false
        try await h.tell(sessionFields(2, unread: "u2"))
        try await h.tell(sessionFields(1, ["Stopped": ["Failed": "No model."]], unread: "u3"))
        #expect(h.notices.posted.dropFirst().map(\.body) == ["Turn ended", "No model."])
        try await h.tell(sessionFields(2))
        #expect(h.notices.withdrawn == [.approval("2"), .turn("2")], "read on another device")
    }

    @Test func aSessionTheUserSeesIsMarkedRead() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, unread: "u"), sessionFields(2, unread: "v")])
        try await h.open("1")
        #expect(h.store.isUnread("1"), "the app is behind")
        h.store.frontmost = true
        try await h.next("read_chosen_models")
        let mark = try await h.next("mark_read")
        #expect(mark.fields["session"] as? Int == 1 && mark.fields["unread"] as? String == "u")
        #expect(!h.store.isUnread("1") && h.store.isUnread("2"))
        // Something newer is its own mark.
        try await h.tell(sessionFields(1, unread: "w"))
        #expect(try await h.next("mark_read").fields["unread"] as? String == "w")
        try await h.peer.write(answer(mark.id, "accepted"))
        try await h.tell(sessionFields(1))
        #expect(!h.store.isUnread("1"))
    }

    // The iPhone's page of files leaves the session unread and lets its notices
    // through until the chat shows.
    @Test func aCoveredChatIsNotViewed() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.frontmost = true
        try await h.next("read_chosen_models")
        try await h.open("1")
        h.store.chatCovered = true
        try await h.tell(sessionFields(1, working, asking: true))
        #expect(h.notices.posted.map(\.key) == [.approval("1")])
        try await h.tell(sessionFields(1, unread: "u"))
        #expect(h.store.isUnread("1"))
        h.store.chatCovered = false
        // Nothing before asked to mark it.
        #expect(try await h.next("mark_read").fields["unread"] as? String == "u")
    }

    // MARK: Follow-ups

    @Test func followUpsAreEditedWithTheImagesTheyKeep() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, working)])
        try await h.open("1")
        try await h.change("waiting", ["prompts": [
            prompt(4, "Steer.", queued: false), prompt(5, "Then.", images: ["i", "j"]),
        ]])
        try await waitUntil { h.store.followUps("1").map(\.id) == [5] }
        #expect(h.store.openLastFollowUp("1"))
        let loads = try await h.peer.requests(2)
        #expect(loads.map { $0.fields["image"] as? String } == ["i", "j"])
        h.store.editFollowUpText("1", "Later.")
        #expect(!h.store.canSaveFollowUp("1"), "its images have yet to load")
        let one = Data(base64Encoded: onePixel)!
        try await h.peer.write(loads.map { answer($0.id, "image", ["data": onePixel]) })
        try await waitUntil { h.store.canSaveFollowUp("1") }
        h.store.removeFollowUpImage("1", "i")
        h.store.beginAttachment("1")(.success([gif]))
        h.store.saveFollowUp("1")
        #expect(h.store.followUpEditor("1")?.editable == false)
        let save = try await h.next("edit_prompt")
        #expect(save.fields["prompt"] as? Int == 5 && save.fields["text"] as? String == "Later.")
        #expect(save.fields["images"] as? [String] == [one, gif].map { $0.base64EncodedString() })
        try await h.peer.write(refuse(save.id, "Too large."))
        try await waitUntil { h.store.error("1") == "Too large." }
        #expect(h.store.followUpEditor("1")?.text == "Later.", "the editor opens again with its changes")
        // The agent takes it meanwhile.
        h.store.setDraft("1", "Unfinished")
        try await h.change("waiting", ["prompts": []])
        try await waitUntil { h.store.chat("1").followUpWork == nil }
        #expect(h.store.draft("1") == "Later.\nUnfinished", "the changes return to the composer")
        #expect(h.store.chat("1").images.map(\.data) == [gif])
        #expect(h.store.error("1")?.hasPrefix("That prompt is no longer queued.") == true)
    }

    @Test func anEditOutlastsALookAtAnotherSession() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, working), sessionFields(2)])
        try await h.open("1")
        try await h.change("waiting", ["prompts": [prompt(5, "Then.")]])
        try await waitUntil { h.store.openLastFollowUp("1") }
        h.store.editFollowUpText("1", "Later.")
        try await h.open("2")
        #expect(h.store.chat("1").followUpWork?.editor?.text == "Later.")
    }

    @Test func aFollowUpTooLargeWithTheImagesItKeepsIsNotSent() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, working)])
        try await h.open("1")
        try await h.change("waiting", ["prompts": [prompt(5, "Then.", images: ["i"])]])
        try await waitUntil { h.store.openLastFollowUp("1") }
        let large = png + Data(count: 6 << 20)
        try await h.peer.write(answer(try await h.next("read_image").id, "image", ["data": large.base64EncodedString()]))
        h.store.beginAttachment("1")(.success([large]))
        try await waitUntil { h.store.canSaveFollowUp("1") }
        h.store.saveFollowUp("1")
        #expect(h.store.error("1") == "images are larger than 10 MiB")
        #expect(h.store.followUpEditor("1")?.editable == true)
        h.store.removeFollowUpImage("1", "i")
        h.store.saveFollowUp("1")
        #expect(try await h.next("edit_prompt").fields["images"] as? [String] == [large.base64EncodedString()])
    }

    @Test func aFailedTurnHoldsTheQueue() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1", [["Outcome": ["Failed": "Rate limit reached"]]])
        #expect(!h.store.queueHeld("1"))
        try await h.change("waiting", ["prompts": [prompt(5, "Then.")]])
        try await waitUntil { h.store.queueHeld("1") }
        h.store.removeFollowUp("1", h.store.followUps("1")[0])
        #expect(try await h.next("remove_prompt").fields["prompt"] as? Int == 5)
    }

    // MARK: New sessions

    @Test func aDraftStartsItsSessionWithWhatItShows() async throws {
        let h = try Harness()
        // The user last picked m1 on high. A child's settings are its parent's choice.
        try await h.connect([
            sessionFields(1), sessionFields(2, effort: "high"), sessionFields(3, parent: 1, model: "m2"),
        ])
        let id = try await h.draft()
        #expect(h.store.shownNewSession?.form.workspaceID == "/w")
        #expect(h.store.shownNewSession?.form.picks == Picks(model: "m1", effort: "high"))
        #expect(!h.store.canCreate(id))
        h.store.chooseModel(id, harness: "claude", model: "m2")
        h.store.setDraft(id, "Go.")
        h.store.attach(id, .success([gif, png]))
        h.store.detach(id, h.store.chat(id).images[0].id)
        h.store.submit(id, .send)
        #expect(h.store.creating(id) && !h.store.canDiscard(id))
        #expect(h.store.chat(id).pendingPrompt?.text == "Go.")
        let request = try await h.next("start_session")
        #expect(request.fields["directory"] as? String == "/w")
        #expect(request.fields["harness"] as? String == "claude")
        #expect(request.fields["settings"] as? [String: String] == ["model": "m2"])
        #expect(request.fields["mode"] as? String == "yolo")
        #expect(request.fields["text"] as? String == "Go.")
        #expect(request.fields["images"] as? [String] == [png.base64EncodedString()])
        // An image still loading goes with the draft to its session.
        let finish = h.store.beginAttachment(id)
        try await h.peer.write([
            answer(h.watch, "session", ["session": sessionFields(4, "Starting")]),
            answer(request.id, "session_started", ["session": 4]),
        ])
        try await h.converse("4")
        #expect(h.store.selectedSession == "4" && h.store.newSessions.isEmpty)
        finish(.success([png]))
        #expect(h.store.chat("4").images.map(\.data) == [png])
    }

    @Test func aRefusedOrLostCreationReturnsThePrompt() async throws {
        let h = try Harness()
        try await h.connect()
        let id = try await h.draft("Go.")
        h.store.create(id)
        try await h.peer.write(refuse(try await h.next("start_session").id, "No such directory."))
        try await waitUntil { h.store.error(id) == "No such directory." }
        #expect(h.store.draft(id) == "Go." && h.store.shownNewSession?.id == id)
        h.store.create(id)
        try await h.next("start_session")
        try await h.reconnect()
        #expect(h.store.error(id) == "The connection to oxd closed.")
        #expect(h.store.draft(id) == "Go.")
    }

    @Test func aCreationKeepsASelectionMadeMeanwhile() async throws {
        let h = try Harness()
        try await h.connect()
        let id = try await h.draft("Go.")
        h.store.create(id)
        let request = try await h.next("start_session")
        try await h.open("1")
        try await h.peer.write(answer(request.id, "session_started", ["session": 4]))
        try await waitUntil { h.store.newSessions.isEmpty }
        #expect(h.store.selectedSession == "1")
    }

    @Test func aDraftIsListedWhileItHoldsAPrompt() async throws {
        let h = try Harness()
        try await h.connect()
        let id = try await h.draft()
        func listed() -> [String] { h.store.sessionGroups.workspaces[0].drafts }
        h.store.setDraft(id, "  \n")
        #expect(listed().isEmpty)
        h.store.setDraft(id, "\n  Fix the build  \nthen test")
        #expect(listed() == [id] && h.store.draftLabels[id] == "Fix the build")
        h.store.openNewSession()
        let empty = try #require(h.store.shownNewSession).id
        #expect(empty != id, "a listed draft stays and another starts")
        try await h.peer.requests(2).forEach { #expect($0.type == "list_models") }
        try await h.open("1")
        #expect(h.store.newSessions.map(\.id) == [id], "leaving an empty draft ends it")
        h.store.setDraft(id, "")
        h.store.attach(id, .success([png]))
        #expect(h.store.draftLabels[id] == "New Session")
        h.store.discard(id)
        #expect(h.store.newSessions.isEmpty && listed().isEmpty && h.store.chats[id] == nil)
    }

    @Test func draftsPersistAcrossLaunches() async throws {
        let folder = TemporaryFolder()
        let h = try Harness(folder: folder)
        try await h.connect()
        let first = try await h.draft("First")
        h.store.attach(first, .success([png]))
        h.store.openNewSession()
        let second = try #require(h.store.shownNewSession).id
        h.store.setDraft(second, "Second")
        let forms = h.store.newSessions.map(\.form)

        let next = try Harness(folder: folder)
        #expect(next.store.newSessions.map(\.id) == [first, second])
        #expect(next.store.newSessions.map(\.form) == forms)
        #expect(next.store.draft(first) == "First")
        #expect(next.store.chat(first).images.map(\.data) == [png])
        h.store.detach(first, h.store.chat(first).images[0].id)
        h.store.setDraft(first, "")
        let images = folder.url.appending(path: "drafts/images").path()
        #expect(try FileManager.default.contentsOfDirectory(atPath: images).isEmpty)
        #expect(try Harness(folder: folder).store.newSessions.map(\.id) == [second], "an emptied draft is not kept")
        // Its workspace is gone when the app connects again.
        let last = try Harness(folder: folder)
        try await last.connect([])
        #expect(last.store.newSessions.isEmpty)
    }

    @Test func whatIsComposedForASessionPersistsUntilSent() async throws {
        let folder = TemporaryFolder()
        let h = try Harness(folder: folder)
        try await h.connect()
        h.store.setDraft("1", "Half a thought")
        h.store.attach("1", .success([png]))

        let next = try Harness(folder: folder)
        #expect(next.store.draft("1") == "Half a thought" && next.store.chat("1").images.map(\.data) == [png])
        #expect(next.store.newSessions.isEmpty)
        try await next.connect()
        try await next.open("1")
        func kept() throws -> String { try Harness(folder: folder).store.draft("1") }
        next.store.submit("1", .send)
        #expect(try kept() == "", "it is on its way")
        try await next.peer.write(refuse(try await next.next("send").id, "Try again."))
        try await waitUntil { next.store.error("1") == "Try again." }
        #expect(try kept() == "Half a thought", "a refused one is unsent again")
    }

    @Test func aDraftWhoseModelIsGoneWaitsForAnother() async throws {
        let folder = TemporaryFolder()
        let h = try Harness(folder: folder)
        try await h.connect()
        let id = try await h.draft("Go.")
        h.store.chooseModel(id, harness: "ox", model: "m2")

        let next = try Harness(folder: folder)
        try await next.connect()
        next.store.select(row: SidebarRow(group: .workspace("/w"), item: .newSession(id)))
        for request in try await next.peer.requests(2) {
            try await next.peer.write(answer(request.id, "models", ["models": [
                ["id": "m1", "name": "M1", "efforts": []],
            ]]))
        }
        try await waitUntil { next.store.missingModel(id) == "m2" }
        #expect(!next.store.canCreate(id) && next.store.shownNewSession?.form.picks.model == "m2")
        next.store.chooseModel(id, harness: "ox", model: "m1")
        #expect(next.store.canCreate(id) && next.store.missingModel(id) == nil)
    }

    @Test func aHarnessThatCantListItsModelsIsAskedAgain() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openNewSession()
        let id = try #require(h.store.shownNewSession).id
        h.store.setDraft(id, "Go.")
        // The harnesses are asked in no order.
        func answerAll(_ count: Int, _ reply: (Peer.Request) -> String) async throws {
            for request in try await h.peer.requests(count) { try await h.peer.write(reply(request)) }
        }
        try await answerAll(2) { refuse($0.id, "Not signed in.") }
        try await waitUntil { h.store.modelsFailure(id) == "Not signed in." }
        #expect(!h.store.canCreate(id))
        try await waitUntil { h.store.modelGroups.allSatisfy { $0.note == "Not signed in." } }
        h.store.retryModels()
        try await answerAll(2) {
            answer($0.id, "models", ["models": [["id": "m1", "name": "M1", "efforts": []]]])
        }
        try await waitUntil { h.store.canCreate(id) && h.store.modelGroups.allSatisfy { $0.note == nil } }

        // A new draft asks again, and a refusal leaves what is known.
        h.store.openNewSession()
        let another = try #require(h.store.shownNewSession).id
        h.store.setDraft(another, "Go on.")
        try await answerAll(2) { refuse($0.id, "Not signed in.") }
        h.store.create(another)
        try await h.peer.write(refuse(try await h.next("start_session").id, "Try again."))
        try await waitUntil { h.store.error(another) == "Try again." }
        #expect(h.store.modelsFailure(another) == nil && h.store.canCreate(another))
    }

    @Test func aSavedDraftAsksForItsModelsWhenOpened() async throws {
        let folder = TemporaryFolder()
        let h = try Harness(folder: folder)
        try await h.connect()
        h.store.openNewSession()
        let id = try #require(h.store.shownNewSession).id
        h.store.setDraft(id, "Go.")

        let next = try Harness(folder: folder)
        try await next.connect()
        next.store.select(row: SidebarRow(group: .workspace("/w"), item: .newSession(id)))
        #expect(!next.store.canCreate(id), "its models are unknown")
        for request in try await next.peer.requests(2) {
            #expect(request.type == "list_models")
            try await next.peer.write(answer(request.id, "models", ["models": [
                ["id": "m1", "name": "M1", "efforts": []],
            ]]))
        }
        try await waitUntil { next.store.canCreate(id) }
        #expect(next.store.shownNewSession?.form.picks.model == "m1")
    }

    @Test func imagesAttachInTheOrderTheyWereDropped() async throws {
        let h = try Harness()
        try await h.connect()
        try await h.open("1")
        let providers = [ControlledImageProvider(), ControlledImageProvider()]
        loadImageProviders(providers, completion: h.store.beginAttachment("1"))
        try #require(providers[0].started && providers[1].started, "every load starts before the drop returns")
        #expect(h.store.chat("1").isLoadingImages)
        providers[1].finish(.success(gif))
        providers[0].finish(.success(png))
        try await waitUntil { h.store.chat("1").images.map(\.data) == [png, gif] }
        let failing = ControlledImageProvider()
        loadImageProviders([failing], completion: h.store.beginAttachment("1"))
        failing.finish(.failure(CocoaError(.fileReadUnknown)))
        try await waitUntil { h.store.error("1") == CocoaError(.fileReadUnknown).localizedDescription }
    }

    // MARK: Workspaces and the sidebar

    @Test func workspacesAreOxdsToChange() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1)])
        h.store.askToRenameWorkspace("/w")
        h.store.editRenaming(" Work ")
        h.store.rename()
        let rename = try await h.next("workspace")
        #expect(rename.fields["request"] as? String == "rename")
        #expect(rename.fields["path"] as? String == "/w" && rename.fields["name"] as? String == "Work")
        try await h.share(["/w", "/src/app"], names: ["/w": "Work"])
        #expect(h.store.sessionGroups.workspaces.map(\.label) == ["app", "Work"])
        h.store.askToRenameWorkspace("/w")
        h.store.editRenaming("w")
        h.store.rename()
        #expect(try await h.next("workspace").fields["name"] is NSNull, "it goes by its folder's name again")

        #expect(!h.store.canRemoveWorkspace("/w"), "it has a session")
        let draft = try await h.draft("Go.", in: "/src/app")
        #expect(!h.store.canRemoveWorkspace("/src/app"), "it has a draft")
        h.store.setDraft(draft, "")
        h.store.askToRemoveWorkspace("/src/app")
        #expect(h.store.removing?.path == "/src/app")
        h.store.removeWorkspace()
        let remove = try await h.next("workspace")
        #expect(remove.fields["request"] as? String == "remove")
        try await h.peer.write(refuse(remove.id, "A session started there."))
        try await waitUntil { h.store.failure == "Can’t Remove Workspace: A session started there." }
        try await h.share(["/w"])
        #expect(h.store.newSessions.isEmpty && h.store.selection == nil, "its drafts end")
    }

    @Test func aSessionTakesTheTitleTheUserGivesItUnlessThatIsBlank() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1), sessionFields(2, parent: 1)])
        #expect(!h.store.canRename("2"), "a child goes by its name")
        h.store.askToRename("1")
        #expect(h.store.renaming?.text == "Session 1")
        h.store.editRenaming(" ")
        h.store.rename()
        h.store.askToRename("1")
        h.store.editRenaming(" Parser ")
        h.store.rename()
        #expect(h.store.renaming == nil)
        let rename = try await h.next("set_title")
        #expect(rename.fields["session"] as? Int == 1 && rename.fields["title"] as? String == "Parser")
        try await h.peer.write(refuse(rename.id, "No."))
        try await waitUntil { h.store.failure == "Can’t Rename Session: No." }
    }

    @Test func aWorkspaceAddedOpensADraftOrMovesTheOneThatAsked() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1)])
        let draft = try await h.draft("Go.")
        h.store.addWorkspace(path: "/link", for: draft)
        let moving = try await h.next("workspace")
        #expect(moving.fields["request"] as? String == "add")
        #expect(moving.fields["path"] as? String == "/link")
        try await h.peer.write(answer(moving.id, "workspace", ["path": "/real"]))
        try await waitUntil { h.store.newSession(draft)?.form.workspaceID == "/real" }

        h.store.addWorkspace(path: "/other")
        try await h.peer.write(answer(try await h.next("workspace").id, "workspace", ["path": "/other"]))
        try await waitUntil { h.store.shownNewSession?.form.workspaceID == "/other" }
        #expect(h.store.newSessions.count == 2, "a draft with a prompt stays where it is")
        try await h.peer.requests(2).forEach { #expect($0.type == "list_models") }

        h.store.addWorkspace(path: "/missing")
        try await h.peer.write(refuse(try await h.next("workspace").id, "/missing is not a directory"))
        try await waitUntil { h.store.failure == "Can’t Add Workspace: /missing is not a directory" }
        h.store.addWorkspace(path: "/late")
        let late = try await h.next("workspace")
        try await h.open("1")
        try await h.peer.write(answer(late.id, "workspace", ["path": "/late"]))
        try await h.share(["/w", "/real", "/other", "/late"])
        #expect(h.store.selectedSession == "1", "the user has moved on")
    }

    @Test func closedWorkspacesStayClosedAcrossLaunches() async throws {
        let folder = TemporaryFolder()
        let h = try Harness(folder: folder)
        h.store.toggleCollapsed(.workspace("/w"))
        h.store.toggleCollapsed(.archivedWorkspace("/v"))
        h.store.toggleCollapsed(.workspace("/v"))
        h.store.toggleCollapsed(.workspace("/v"))
        #expect(try Harness(folder: folder).store.collapsed == [.workspace("/w"), .archivedWorkspace("/v")])
    }

    @Test func modelsAreChosenOneChangeAtATimeAndARefusedOneIsUndone() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.openModelSettings()
        let asked = try await h.peer.requests(4)
        #expect(asked.map(\.type) == ["read_chosen_models", "read_chosen_models", "list_models", "list_models"])
        #expect(asked.prefix(2).map { $0.fields["purpose"] as? String } == ["sessions", "children"])
        let (low, high) = (["value": "low", "name": "Low"], ["value": "high", "name": "High"])
        func model(_ id: String, _ efforts: [[String: String]] = []) -> [String: Any] {
            ["harness": "ox", "id": id, "name": id.uppercased(), "efforts": efforts]
        }
        try await h.peer.write([
            answer(asked[1].id, "harness_models", ["models": [model("old"), model("b")]]),
            answer(asked[2].id, "models", ["models": [model("a", [low, high]), model("b")]]),
        ])
        try await waitUntil { h.store.chosenModels[.children] != nil && h.store.offer("ox")?.models.isEmpty == false }
        func rows(_ filter: String = "") -> [ChosenModels.Row] {
            h.store.chosenModels[.children]!.rows("ox", offer: h.store.offer("ox"), matching: filter)
        }
        #expect(rows().map(\.id) == ["old", "b", "a"] && rows().map(\.gone) == [true, false, false])
        #expect(rows(" A ").map(\.id) == ["a"])
        #expect(rows("no such").isEmpty)

        let a = rows()[2].model
        h.store.toggleModel(.children, a)
        h.store.toggleModel(.children, rows()[0].model)
        let choose = try await h.next("choose_models")
        #expect((choose.fields["models"] as? [[String: Any]])?.map { $0["id"] as? String } == ["old", "b", "a"])
        try await h.peer.write(answer(choose.id, "accepted"))
        func toggleOnceSettled(_ change: () -> Void) async throws -> Peer.Request {
            try await waitUntil { h.store.chosenModels[.children]?.saving == false }
            change()
            return try await h.next("choose_models")
        }
        let effort = try await toggleOnceSettled { h.store.toggleEffort(.children, a, a.efforts[0]) }
        #expect(h.store.chosenModels[.children]?.has(a.efforts[0], of: a) == false)
        try await h.peer.write(refuse(effort.id, "The disk is full."))
        try await waitUntil { h.store.chosenModels[.children]?.error == "The disk is full." }
        #expect(h.store.chosenModels[.children]?.has(a.efforts[0], of: a) == true)
        for effort in a.efforts {
            let request = try await toggleOnceSettled { h.store.toggleEffort(.children, a, effort) }
            try await h.peer.write(answer(request.id, "accepted"))
        }
        #expect(h.store.chosenModels[.children]?.has(a) == false, "a model without an effort is not chosen")
    }

    @Test func archivingNeedsAQuietFamily() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1), sessionFields(2, working, parent: 1), sessionFields(3)])
        #expect(!h.store.canArchive("1") && h.store.canArchive("3"))
        try await h.tell(sessionFields(2, parent: 1))
        h.store.archive("1")
        #expect(!h.store.canArchive("1"), "one action at a time")
        let request = try await h.next("archive_session")
        #expect(request.fields["archived"] as? Bool == true)
        try await h.peer.write(refuse(request.id, "It is working."))
        try await waitUntil { h.store.failure == "It is working." }
        try await h.tell(sessionFields(1, archived: true))
        try await h.tell(sessionFields(2, parent: 1, archived: true))
        #expect(!h.store.canUnarchive("2"), "its parent is archived")
        h.store.unarchive("1")
        #expect(try await h.next("archive_session").fields["archived"] as? Bool == false)
    }

    @Test func aDeletedFamilyTakesItsUnsentPromptsAndTheSelection() async throws {
        let folder = TemporaryFolder()
        let h = try Harness(folder: folder)
        try await h.connect([
            sessionFields(1, archived: true), sessionFields(2, working, parent: 1), sessionFields(3),
        ])
        #expect(!h.store.canDelete("1"), "its child works")
        try await h.tell(sessionFields(2, parent: 1))
        h.store.askToDelete("1")
        #expect(h.store.deleting?.title == "Session 1" && h.store.deleting?.children == 1)
        h.store.dismissDeletion()
        for id in ["1", "2", "3"] { h.store.setDraft(id, "For \(id)") }
        try await h.open("2")
        h.store.submit("2", .send)
        let send = try await h.next("send")

        h.store.askToDelete("1")
        h.store.delete()
        #expect(h.store.deleting == nil)
        let request = try await h.next("delete_session")
        #expect(request.fields["session"] as? Int == 1)
        try await h.peer.write(refuse(request.id, "s2 is busy or has a message waiting"))
        try await waitUntil { h.store.failure == "Can’t Delete Session: s2 is busy or has a message waiting" }
        try await h.peer.write([
            answer(h.watch, "sessions_deleted", ["sessions": [1, 2]]), refuse(send.id, "no session 2"),
        ])
        try await waitUntil { h.store.listing?.sessions.keys.sorted() == ["3"] }
        #expect(h.store.selection == nil)
        #expect(try Harness(folder: folder).store.draft("1") == "")
        #expect(try Harness(folder: folder).store.draft("3") == "For 3")
    }

    @Test func archivingLeavesNoRowForUnfinishedWork() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1)])
        try await h.look(scan: 1)
        try await h.tell(sessionFields(1, archived: true))
        let workspace = try #require(h.store.shownGroups.first)
        #expect(workspace.isEmpty)
        #expect(h.store.sidebarNeighbors.next == nil)
    }

    @Test func nextAndPreviousStepThroughTheShownRows() async throws {
        let h = try Harness()
        try await h.connect([
            sessionFields(1), sessionFields(2), sessionFields(3, parent: 2), sessionFields(4, archived: true),
        ])
        let rows = ["2", "3", "1"].map { SidebarRow(group: .workspace("/w"), session: $0) }
        h.store.selectNext()
        #expect(h.store.selectedRow == rows[0], "no selection starts at the top")
        #expect(h.store.sidebarNeighbors.previous == nil)
        h.store.selectNext()
        #expect(h.store.selectedRow == rows[1])
        h.store.select(row: rows[2])
        #expect(h.store.sidebarNeighbors.next == nil, "next stops at the end")
        h.store.section = .archived
        #expect(h.store.selectedRow == rows[2], "a chosen row stays selected where it does not show")
        h.store.selectNext()
        #expect(h.store.selectedSession == "4")
    }

    // MARK: Skills, pairing and processes

    @Test func aSlashAsksForTheSkillsWhereTheSessionWorks() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.setDraft("1", "/")
        let request = try await h.next("list_skills")
        #expect(request.fields["directory"] as? String == "/w")
        let skills = ["echo", "review"].map { ["name": $0, "description": "", "hint": ""] }
        try await h.peer.write(answer(request.id, "skills", ["skills": skills]))
        try await waitUntil { h.store.offeredSkills("1").count == 2 }
        h.store.setDraft("1", "/ec")
        #expect(h.store.offeredSkills("1").map(\.name) == ["echo"])
        h.store.chooseSkill("1", h.store.offeredSkills("1")[0])
        #expect(h.store.draft("1") == "/echo ")
        h.store.setDraft("1", "")
        h.store.setDraft("1", "/")
        let again = try await h.next("list_skills")
        #expect(h.store.offeredSkills("1").isEmpty, "one listed before may be gone")
        try await h.peer.write(refuse(again.id, "No such folder."))
        try await waitUntil { h.store.skillsFailure("1") == "No such folder." }
        h.store.setDraft("1", "/ no name")
        #expect(h.store.skillsFailure("1") == nil)
    }

    @Test func theSkillsFollowTheSelectionAndTheDraftsWorkspace() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1), sessionFields(2, in: "/x")])
        h.store.setDraft("1", "/")
        try await h.next("list_skills")
        h.store.setDraft("2", "/")
        let elsewhere = try await h.next("list_skills")
        try await h.peer.write(answer(elsewhere.id, "skills", ["skills": [["name": "echo", "description": "", "hint": ""]]]))
        try await waitUntil { h.store.offeredSkills("2").count == 1 }
        try await h.open("1")
        #expect(h.store.offeredSkills("1").isEmpty, "these are of the other's directory")
        #expect(try await h.next("list_skills").fields["directory"] as? String == "/w")

        let id = try await h.draft("/", in: "/w")
        #expect(try await h.next("list_skills").fields["directory"] as? String == "/w")
        var form = try #require(h.store.shownNewSession).form
        form.workspaceID = "/x"
        h.store.editNewSession(id, form)
        #expect(try await h.next("list_skills").fields["directory"] as? String == "/x")
    }

    @Test func pairingIsAskedForOnceAtATime() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.loadPairing()
        h.store.unpairDevices()
        try await h.peer.write(answer(try await h.next("read_pairing").id, "pairing", ["code": "ox://mac"]))
        try await waitUntil { h.store.pairing == .value(DevicePairing(code: "ox://mac")) }
        h.store.unpairDevices()
        try await h.peer.write(refuse(try await h.next("unpair_devices").id, "No port."))
        try await waitUntil { h.store.pairing == .failed("No port.") }
    }

    @Test func aSearchKeyIsSavedOnceItWorksAndOneRefusedLeavesTheOld() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.loadSearchKey()
        try await h.peer.write(answer(try await h.next("read_search_key").id, "search_key", ["saved": false]))
        try await waitUntil { h.store.searchKey.saved == false }
        h.store.saveSearchKey("good")
        #expect(h.store.searchKey.saving)
        let save = try await h.next("save_search_key")
        #expect(save.fields["key"] as? String == "good")
        try await h.peer.write(answer(save.id, "search_key", ["saved": true]))
        try await waitUntil { h.store.searchKey == SearchKey(saved: true) }
        h.store.saveSearchKey("bad")
        try await h.peer.write(refuse(try await h.next("save_search_key").id, "Invalid."))
        try await waitUntil { h.store.searchKey == SearchKey(saved: true, error: "Invalid.") }
        h.store.removeSearchKey()
        try await h.peer.write(answer(try await h.next("remove_search_key").id, "search_key", ["saved": false]))
        try await waitUntil { h.store.searchKey == SearchKey(saved: false) }
    }

    @Test func anMcpServerThatFailsIsNotSavedAndTheFormSaysWhy() async throws {
        let h = try Harness()
        try await h.connect()
        h.store.loadMcpServers()
        try await h.peer.write(answer(try await h.next("mcp_servers").id, "mcp_servers", ["servers": [Any]()]))
        try await waitUntil { h.store.mcpServers == McpServers(saved: []) }

        let old: McpServer = decoded(["name": "old", "command": "run", "args": ["a", "b"], "env": ["KEPT", "NEW"], "on": true])
        var form = McpServerForm(old)
        #expect(form.args == "a\nb")
        form.name = " probe "
        form.args = "-y\n\n some package\n"
        form.variables[1].value = "red"
        form.addVariable()
        h.store.saveMcpServer(form.draft, replacing: "old")
        #expect(h.store.mcpServers.changing)
        let save = try await h.next("mcp_servers")
        #expect(save.fields["replaces"] as? String == "old")
        let server = try #require(save.fields["server"] as? [String: Any])
        #expect(server["name"] as? String == "probe")
        #expect(server["args"] as? [String] == ["-y", "some package"])
        let env = try #require(server["env"] as? [String: Any])
        #expect(env["KEPT"] is NSNull && env["NEW"] as? String == "red" && env.count == 2)
        try await h.peer.write(refuse(save.id, "No luck."))
        try await waitUntil { h.store.mcpServers == McpServers(saved: [], refusal: "No luck.") }

        h.store.switchMcpServer("old", on: false)
        try await h.peer.write(refuse(try await h.next("mcp_servers").id, "Disk full."))
        try await waitUntil { h.store.mcpServers == McpServers(saved: [], error: "Disk full.") }
    }

    @Test func aProcessThatWontStopRaisesAnAlert() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, processes: [process("p")])])
        let running = try #require(h.store.listing?.sessions["1"]?.processes.first)
        h.store.stopProcess("1", running)
        let request = try await h.next("stop_process")
        #expect(request.fields["process"] as? String == "p")
        try await h.peer.write(refuse(request.id, "It ended."))
        try await waitUntil { h.store.failure == "Can’t Stop Process: It ended." }
        #expect(!h.store.canStopProcess("1", decoded(process("p", "stopping"))))
    }

    @Test func aJobTellsItsTimesAndCanBeDeleted() async throws {
        let h = try Harness()
        let ran: [String: Any] = ["at": 0, "exit": ["code": 1]]
        try await h.connect([
            sessionFields(1, jobs: [job(7), job(8, last: ran), job(9, running: true, last: ran)]),
            sessionFields(2, jobs: [job(10)], paused: true), sessionFields(3, archived: true, jobs: [job(11)]),
        ])
        func jobs(_ id: String) -> [Job] { h.store.listing?.sessions[id]?.jobs ?? [] }
        func time(_ seconds: Double) -> String {
            Date(timeIntervalSince1970: seconds).formatted(date: .abbreviated, time: .shortened)
        }
        let next = "Next run \(time(300))"
        #expect(jobs("1").map { $0.details(h.store.jobHold("1")) } == [
            ["*/5 * * * *", next, "No run yet"],
            ["*/5 * * * *", next, "Last run \(time(0)) · Exit 1"],
            ["*/5 * * * *", next, "Running now"],
        ])
        #expect(h.store.jobHold("2") == .stopped)
        #expect(h.store.jobHold("3") == .archived)

        h.store.deleteJob("1", try #require(jobs("1").first))
        let request = try await h.next("delete_job")
        #expect(request.fields["job"] as? Int == 7)
        try await h.peer.write(refuse(request.id, "no job 7"))
        try await waitUntil { h.store.failure == "Can’t Delete Job: no job 7" }
    }

    // MARK: What redraws

    // A keystroke changes only what reads the draft.
    @Test func typingChangesOnlyTheDraft() async throws {
        let h = try Harness()
        try await h.connect()
        let store: Store = h.store
        store.attach("1", .success([png]))
        let others = changes {
            _ = store.chat("1")
            _ = store.canStop("1")
            _ = store.sessionGroups
        }
        let draft = changes { _ = store.draft("1") }
        store.setDraft("1", "Typed.")
        #expect(!others.changed && draft.changed)
    }

    // A streamed word changes only its own row.
    @Test func aStreamedWordChangesOnlyItsRow() async throws {
        let h = try Harness()
        try await h.connect([sessionFields(1, working)])
        try await h.open("1", [said("One."), said("Two", complete: false)])
        let live = try #require(h.live)
        let list = changes { _ = live.rows }
        let first = changes { _ = live.rows[0].value }
        let second = changes { _ = live.rows[1].value }
        try await h.change("append", ["position": 1, "text": " more", "complete": false])
        try await waitUntil { live.rows[1].kind == .replyTail("Two more") }
        #expect(!list.changed && !first.changed && second.changed)
    }
}

// onePixel is a PNG of one pixel, in Base64.
private let onePixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

// Editor is a text view as SwiftUI leaves it between updates: it tells the store
// of what is typed, and shows none of the store's own changes.
@MainActor
private final class Editor: PromptEditing {
    let chat: String
    private let store: Store
    private(set) var text = ""
    // composing is the character being composed, which the store hasn't heard of.
    var composing = ""

    init(_ store: Store, _ chat: String) {
        self.store = store
        self.chat = chat
        store.editor = self
    }

    func type(_ more: String) {
        text += more
        store.setDraft(chat, text)
    }

    func commit() {
        type(composing)
        composing = ""
    }

    func clear() { text = "" }
}
