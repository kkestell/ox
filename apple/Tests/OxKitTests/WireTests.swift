import Foundation
import Testing
import UniformTypeIdentifiers
@testable import OxKit

private func decode(_ line: String, answering request: Request? = nil) throws -> Inbound? {
    let reply = request?.definition.reply
    return try decodeLine(Data(line.utf8), replies: { _ in reply })
}

private func toolUse(_ name: String, _ input: [String: Any]) throws -> Update {
    guard case .update(_, let update)? = try decode(
        OxKitTests.update("s", ["type": "tool_use", "tool_use_id": "t", "tool_name": name, "input": input]))
    else { throw Failure() }
    return update
}

private struct Failure: Error {}

private let creation = Creation(
    workspaceID: "w", harness: "claude", model: "m", effort: "", permissionMode: "manual",
    worktree: false, prompt: Outgoing(id: "m1", text: "Hello.", images: []))

private func encoded(_ request: Request) throws -> (method: String, params: [String: AnyHashable]) {
    let object = try json(String(decoding: request.definition.line(id: RequestID(value: 7)), as: UTF8.self))
    #expect(object["id"] as? Int == 7)
    return (object["method"] as! String, object["params"] as! [String: AnyHashable])
}

@Suite struct WireTests {
    @Test func streamLinesDecode() throws {
        for text in try fixture("stream.jsonl") {
            let object = try json(text)
            let method = object["method"] as! String
            let params = object["params"] as! [String: Any]
            let inbound = try #require(try decode(text), "\(method)")
            switch (method, inbound) {
            case ("session/update", .update(let session, let update)):
                #expect(session == params["session_id"] as? String)
                let type = params["type"] as! String
                switch (type, update) {
                case ("prompt", .prompt(let input)), ("prompt_queued", .promptQueued(let input)):
                    #expect(input.text == params["text"] as? String)
                case ("reasoning_delta", .reasoningDelta(let text)), ("text_delta", .textDelta(let text)):
                    #expect(text == params["text"] as? String)
                case ("tool_use", .toolUse(let id, let tool, let input, let command)):
                    #expect(id == params["tool_use_id"] as? String)
                    #expect(tool == "Read")
                    #expect(input == ["file_path": "red.png"])
                    #expect(command == nil)
                case ("tool_result", .toolResult(let id, let isError, let text, let images)):
                    #expect(id == params["tool_use_id"] as? String)
                    #expect(!isError)
                    #expect(text == "")
                    #expect(images == ["image1"])
                case ("usage", .usage(let windows)):
                    #expect(windows.map(\.intervalSeconds) == [18000, 604800])
                    #expect(windows.map(\.usedPercent) == [9, 10])
                case ("context", .context(let usage)):
                    #expect(usage == ContextUsage(tokens: 50000, window: 200000))
                case ("state", .state), ("result", .result(false, _)), ("parked", .parked):
                    break
                default:
                    Issue.record("\(type) decoded as \(update)")
                }
            case ("session/created", .event(.sessionCreated(let session))):
                #expect(session.id == params["session_id"] as? String)
                #expect(session.workspaceID == params["workspace_id"] as? String)
                #expect(session.harness == params["harness"] as? String)
            case ("session/labeled", .event(.sessionLabeled(_, let label))):
                #expect(label == params["label"] as? String)
            case ("session/unread", .event(.sessionUnread(_, let unread))):
                #expect(unread == params["unread"] as? Int64)
            case ("session/read", .event(.sessionRead)):
                break
            case ("session/pinned", .event(.sessionPinned(_, true))),
                ("session/archived", .event(.sessionArchived(_, true))),
                ("session/destroyed", .event(.sessionDestroyed)):
                break
            default:
                Issue.record("\(method) decoded as \(inbound)")
            }
        }
        for type in ["prompt", "prompt_queued"] {
            let inbound = try decode(update("s", ["type": type, "message_id": "m", "text": "", "images": ["i1", "i2"]]))
            switch inbound {
            case .update(_, .prompt(let input))?, .update(_, .promptQueued(let input))?:
                #expect(input.images == ["i1", "i2"])
            default:
                Issue.record("\(type) decoded as \(String(describing: inbound))")
            }
        }
        let result = try decode(update("s", [
            "type": "tool_result", "tool_use_id": "t", "result": ["text": "", "is_error": false], "images": ["i3"],
        ]))
        guard case .update(_, .toolResult("t", false, "", ["i3"]))? = result else {
            Issue.record("tool_result decoded as \(String(describing: result))")
            return
        }
    }

    @Test func contextDecodes() throws {
        let unknown = try decode(update("s", ["type": "context"]))
        guard case .update(_, .context(nil))? = unknown else {
            Issue.record("a bare context decoded as \(String(describing: unknown))")
            return
        }
        #expect(throws: DecodingError.self) {
            try decode(update("s", ["type": "context", "context": ["tokens": 1, "window": 0]]))
        }
    }

    @Test func listingReplyDecodes() throws {
        let inbound = try decode(fixture("list.jsonl")[0], answering: .workspaceList)
        guard case .reply(let id, .listing(let listing))? = inbound else {
            Issue.record("decoded as \(String(describing: inbound))")
            return
        }
        #expect(id == RequestID(value: 13))
        #expect(listing.workspaces.map(\.path) == ["/tmp/oxfixture"])
        let order = try #require(listing.order[listing.workspaces[0].id])
        #expect(order == ["top", "child", "grandchild", "pinned", "archived"])
        #expect(listing.sessions["child"]?.parentID == "top")
        #expect(listing.sessions["grandchild"]?.parentID == "child")
        #expect(listing.sessions["pinned"]?.pinned == true)
        #expect(listing.sessions["archived"]?.archived == true)
        #expect(listing.sessions["archived"]?.state == .parked)
        #expect(listing.sessions["top"]?.directory != "/tmp/oxfixture")
        let unread = listing.sessions.compactMapValues(\.unread)
        #expect(unread.keys.sorted() == ["archived"])
        let listed = try sessionFields(of: "archived")["unread"] as? Int
        #expect(unread["archived"].map(Int.init) == listed)
        #expect(listing.sessions.mapValues(\.harness) == [
            "top": "claude", "child": "claude", "grandchild": "claude", "pinned": "claude", "archived": "pi",
        ])
    }

    @Test func unreadDecodesInListingsAndEvents() throws {
        var result = try #require(try json(fixture("list.jsonl")[0])["result"] as? [String: Any])
        var workspaces = result["workspaces"] as! [[String: Any]]
        var sessions = workspaces[0]["sessions"] as! [[String: Any]]
        sessions[0]["unread"] = 42
        workspaces[0]["sessions"] = sessions
        result["workspaces"] = workspaces
        guard case .reply(_, .listing(let listing))? = try decode(reply(1, result), answering: .workspaceList) else {
            Issue.record("not a listing")
            return
        }
        #expect(listing.sessions["top"]?.unread == 42)
        #expect(listing.sessions["child"]?.unread == nil)

        let created = try decode(event("session/created", [
            "workspace_id": "w", "session_id": "s", "label": "L", "harness": "claude", "directory": "/d",
            "created_at": "2026-11-30T19:46:26.34283-06:00", "state": "idle", "unread": 7,
        ]))
        guard case .event(.sessionCreated(let session))? = created else {
            Issue.record("session/created decoded as \(String(describing: created))")
            return
        }
        #expect(session.unread == 7)

        guard case .event(.sessionUnread("s", 9))? = try decode(event("session/unread", ["session_id": "s", "unread": 9]))
        else {
            Issue.record("session/unread did not decode")
            return
        }
        guard case .event(.sessionRead("s"))? = try decode(event("session/read", ["session_id": "s"])) else {
            Issue.record("session/read did not decode")
            return
        }
    }

    @Test func snapshotReplyDecodes() throws {
        let inbound = try decode(fixture("get.jsonl")[0], answering: .sessionGet("s"))
        guard case .reply(_, .transcript(let transcript))? = inbound else {
            Issue.record("decoded as \(String(describing: inbound))")
            return
        }
        #expect(transcript.rows.count == 10)
        #expect(transcript.settings == Settings(model: "claude-haiku-5-5", effort: "max", permissionMode: "auto"))
        #expect(transcript.taken == ["message1", "message2", "message3", "message4"])
        #expect(transcript.context == ContextUsage(tokens: 50000, window: 200000))
    }

    @Test func creationReplyDecodes() throws {
        guard case .reply(_, .created(let session, let message))? = try decode(fixture("create.jsonl")[0], answering: .sessionCreate(creation))
        else {
            Issue.record("not a creation reply")
            return
        }
        #expect(session == "pinned")
        #expect(message == "message1")
    }

    @Test func catalogReplyDecodes() throws {
        guard case .reply(_, .catalog(let catalog))? = try decode(fixture("harness.jsonl")[0], answering: .harnessList) else {
            Issue.record("not a catalog")
            return
        }
        #expect(catalog.harnesses["claude"]?.models.map(\.id) == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])
        #expect(catalog.harnesses["claude"]?.models[0].efforts.map(\.id) == ["low", "medium", "high", "xhigh", "max"])
        #expect(catalog.harnesses["ur"]?.models.count == 3)
        #expect(catalog.harnesses["pi"]?.models.map(\.id) == ["claude-haiku-5-5"])
        #expect(catalog.harnesses["claude"]?.skills == true)
        #expect(catalog.harnesses["ur"]?.skills == false)
        #expect(catalog.harnesses["pi"]?.skills == false)
        #expect(catalog.permissionModes == [
            Option(id: "manual", name: "Manual"), Option(id: "auto", name: "Auto"), Option(id: "yolo", name: "YOLO"),
        ])
        #expect(catalog.defaults == Catalog.Defaults(
            harness: "claude", settings: Settings(model: "claude-haiku-5-5", effort: "low", permissionMode: "manual")))
    }

    @Test func decodesSkillList() throws {
        let result: [String: Any] = ["skills": [
            ["name": "echo", "description": "Echo the arguments.", "argument_hint": "<text>"], ["name": "plain"],
        ]]
        guard case .reply(_, .skills(let skills))? = try decode(reply(1, result), answering: .skillList) else {
            Issue.record("not a skill list")
            return
        }
        #expect(skills == [Skill(name: "echo", description: "Echo the arguments.", argumentHint: "<text>"), Skill(name: "plain")])
        let object = try json(String(decoding: Request.skillList.definition.line(id: RequestID(value: 7)), as: UTF8.self))
        #expect(object["method"] as? String == "skill/list")
    }

    @Test func decodesIPhonePairing() throws {
        for (request, method) in [(Request.iphonePairing, "iphone/pairing"), (.iphoneUnpair, "iphone/unpair")] {
            let object = try json(String(decoding: request.definition.line(id: RequestID(value: 7)), as: UTF8.self))
            #expect(object["method"] as? String == method)
            #expect((object["params"] as? [String: Any])?.isEmpty == true)
            for (result, want) in [
                (["code": "ox://mac.local:8765"], IPhonePairing(code: "ox://mac.local:8765")),
                ([:], IPhonePairing(code: nil)),
            ] {
                guard case .reply(_, .iphone(let pairing))? = try decode(reply(1, result), answering: request) else {
                    Issue.record("not an iPhone pairing")
                    return
                }
                #expect(pairing == want)
            }
        }
    }

    @Test func encodesOpenRouterRequestsAndDecodesKeySet() throws {
        #expect(try encoded(.openRouterGet) == ("openrouter/get", [:]))
        #expect(try encoded(.openRouterSet("k")) == ("openrouter/set", ["key": "k"]))
        #expect(try encoded(.openRouterClear) == ("openrouter/clear", [:]))
        for keySet in [true, false] {
            guard case .reply(_, .openRouter(let decoded))? = try decode(reply(1, ["key_set": keySet]), answering: .openRouterGet) else {
                Issue.record("not an openrouter/get reply")
                return
            }
            #expect(decoded == keySet)
        }
    }

    @Test func resultRepliesDecode() throws {
        // expect records an issue naming the request when its reply to result
        // does not match.
        func expect(_ request: Request, _ result: [String: Any], _ matches: (Reply) -> Bool) throws {
            let inbound = try decode(reply(3, result), answering: request)
            guard case .reply(_, let decoded)? = inbound, matches(decoded) else {
                Issue.record("\(request.definition.method) decoded as \(String(describing: inbound))")
                return
            }
        }
        try expect(.sessionSend("s", text: "", images: []), ["message_id": "m"]) {
            if case .sent(messageID: "m") = $0 { true } else { false }
        }
        try expect(.sessionCreate(creation), ["session_id": "s", "message_id": "m"]) {
            if case .created(sessionID: "s", messageID: "m") = $0 { true } else { false }
        }
        for repository in [true, false] {
            try expect(.workspaceGet("w"), ["repository": repository]) {
                if case .repository(repository) = $0 { true } else { false }
            }
        }
        try expect(.sessionImage("s", imageID: "i"), ["mime_type": "image/png", "data": "AQID"]) {
            if case .image(Data([1, 2, 3]), .png) = $0 { true } else { false }
        }
        try expect(
            .sessionListFolder("s", path: ""), ["entries": [["name": "a", "folder": true], ["name": "b.txt", "folder": false]]]
        ) {
            if case .folder([FolderEntry(name: "a", folder: true), FolderEntry(name: "b.txt", folder: false)]) = $0 { true } else { false }
        }
        try expect(.sessionReadFile("s", path: "a"), ["text": "Hello.\n"]) {
            if case .file("Hello.\n") = $0 { true } else { false }
        }
        try expect(
            .sessionListChanges("s"), ["branch": "b", "files": [["path": "a", "status": "modified", "added": 2, "removed": 1]]]
        ) {
            if case .changes(Changes(branch: "b", files: [ChangedFile(path: "a", status: .modified, added: 2, removed: 1)])) = $0 {
                true
            } else {
                false
            }
        }
        try expect(.workspaceCreate(path: "/w"), ["workspace_id": "w"]) {
            if case .workspace("w") = $0 { true } else { false }
        }
    }

    @Test(arguments: ["nonsense", "image/x-undeclared", "text/plain"])
    func anImageOfAnotherTypeFails(mimeType: String) throws {
        guard case .reply(_, .failure)? = try decode(reply(3, ["mime_type": mimeType, "data": "AQID"]), answering: .sessionImage("s", imageID: "i")) else {
            Issue.record("an image of type \(mimeType) decoded")
            return
        }
    }

    @Test func configuredDecodesToAnEvent() throws {
        let lines = try fixture("configured.jsonl")
        #expect(lines.count == 4)
        guard case .event(.sessionConfigured(let id, let settings, let pending, let error))? = try decode(lines[1]) else {
            Issue.record("not a configured event")
            return
        }
        #expect(id == (try json(lines[1])["params"] as! [String: Any])["session_id"] as? String)
        #expect(settings == Settings(model: "claude-haiku-5-5", effort: "max", permissionMode: "auto"))
        #expect(pending == nil && error == nil)
        guard case .event(.sessionConfigured(_, let waiting, let change, _))? = try decode(lines[2]) else {
            Issue.record("not a configured event")
            return
        }
        #expect(waiting.effort == "max")
        #expect(change == ModelEffort(model: "claude-haiku-5-5", effort: "high"))
    }

    @Test func configuredCarriesAFailedChangesError() throws {
        let line = event("session/configured", [
            "session_id": "s", "model": "m", "effort": "low", "permission_mode": "manual", "error": "refused",
        ])
        guard case .event(.sessionConfigured("s", _, nil, let error))? = try decode(line) else {
            Issue.record("not a configured event")
            return
        }
        #expect(error == "refused")
    }

    @Test func requestsEncodeToTheirProtocolLines() throws {
        #expect(try encoded(.harnessList) == ("harness/list", [:]))
        let send = try encoded(.sessionSend("s", text: "Hi.", images: []))
        #expect(send.method == "session/send")
        #expect(send.params == ["session_id": "s", "text": "Hi."], "no images, no images field")
        let withImages = try json(String(
            decoding: Request.sessionSend("s", text: "", images: [Data([1, 2, 3]), Data([4])])
                .definition.line(id: RequestID(value: 7)), as: UTF8.self))
        #expect(withImages["params"] as? [String: AnyHashable] == [
            "session_id": "s", "text": "", "images": ["AQID", "BA=="],
        ])
        #expect(try encoded(.sessionImage("s", imageID: "i")) == ("session/image", ["session_id": "s", "image_id": "i"]))
        #expect(try encoded(.sessionListFolder("s", path: "")) == ("session/list_folder", ["session_id": "s", "path": ""]))
        #expect(try encoded(.sessionReadFile("s", path: "a/b")) == ("session/read_file", ["session_id": "s", "path": "a/b"]))
        #expect(try encoded(.sessionListChanges("s")) == ("session/list_changes", ["session_id": "s"]))
        #expect(try encoded(.sessionConfigure("s", SettingsPatch(.model, "x"))) == ("session/configure", ["session_id": "s", "model": "x"]))
        #expect(try encoded(.sessionConfigure("s", SettingsPatch(.effort, "high"))) == ("session/configure", ["session_id": "s", "effort": "high"]))
        #expect(try encoded(.sessionConfigure("s", SettingsPatch(.permissionMode, "auto")))
            == ("session/configure", ["session_id": "s", "permission_mode": "auto"]))
        #expect(try encoded(.sessionInterrupt("s")) == ("session/interrupt", ["session_id": "s"]))
        #expect(try encoded(.workspaceCreate(path: "/w")) == ("workspace/create", ["path": "/w"]))
        #expect(try encoded(.workspaceRemove("w")) == ("workspace/remove", ["workspace_id": "w"]))
        #expect(try encoded(.workspaceGet("w")) == ("workspace/get", ["workspace_id": "w"]))
        #expect(try encoded(.sessionArchive("s", discardChanges: false)) == ("session/archive", ["session_id": "s"]))
        #expect(
            try encoded(.sessionArchive("s", discardChanges: true))
                == ("session/archive", ["session_id": "s", "discard_changes": true]))
        #expect(try encoded(.sessionUnarchive("s")) == ("session/unarchive", ["session_id": "s"]))
        #expect(try encoded(.sessionPin("s")) == ("session/pin", ["session_id": "s"]))
        #expect(try encoded(.sessionUnpin("s")) == ("session/unpin", ["session_id": "s"]))
        #expect(try encoded(.sessionRename("s", title: "T")) == ("session/rename", ["session_id": "s", "title": "T"]))
        #expect(try encoded(.sessionDestroy("s")) == ("session/destroy", ["session_id": "s"]))
        #expect(
            try encoded(.sessionMarkRead("s", through: 4_000_000_001))
                == ("session/mark_read", ["session_id": "s", "through": 4_000_000_001]))
        #expect(try encoded(.sessionCreate(creation)) == ("session/create", [
            "workspace_id": "w", "harness": "claude", "model": "m", "permission_mode": "manual",
            "text": "Hello.",
        ]))
        let attached = image()
        let worktree = Creation(
            workspaceID: "w", harness: "claude", model: "m", effort: "low", permissionMode: "auto",
            worktree: true, prompt: Outgoing(id: "m2", text: "", images: [attached]))
        #expect(try encoded(.sessionCreate(worktree)) == ("session/create", [
            "workspace_id": "w", "harness": "claude", "model": "m", "effort": "low",
            "permission_mode": "auto", "worktree": true, "text": "",
            "images": [attached.data.base64EncodedString()] as [AnyHashable],
        ]))
    }

    @Test func approvalsDecode() throws {
        let lines = try fixture("approvals.jsonl")
        guard case .update(let session, .approval(let approval))? = try decode(lines[0]) else {
            Issue.record("not an approval")
            return
        }
        #expect(session == "asker")
        #expect(approval.id == "request1")
        #expect(approval.tool == "Bash")
        #expect(approval.input["command"] == .string("echo hi"))
        #expect(approval.input["big"] == .number(Decimal(string: "12345678901234567890")!))
        #expect(approval.toolUseID == "tool2")
        let bare = update("s", [
            "type": "approval", "request_id": "r",
            "request": ["subtype": "can_use_tool", "tool_name": "Bash", "input": [String: Any]()],
        ])
        guard case .update(_, .approval(let untied))? = try decode(bare) else {
            Issue.record("not an approval without a tool_use_id")
            return
        }
        #expect(untied.toolUseID == nil)
        guard case .update(_, .approvalEnded(let ended))? = try decode(lines[1]) else {
            Issue.record("not an answered approval")
            return
        }
        #expect(ended == approval.id)
        let cancelled = update("s", ["type": "approval_cancelled", "request_id": "r"])
        guard case .update(_, .approvalEnded("r"))? = try decode(cancelled) else {
            Issue.record("not a cancelled approval")
            return
        }
    }

    @Test func snapshotApprovalsDecode() throws {
        guard case .reply(_, .transcript(let transcript))? = try decode(fixture("approvals.jsonl")[3], answering: .sessionGet("s"))
        else {
            Issue.record("not a transcript")
            return
        }
        #expect(transcript.approvals.map(\.tool) == ["AskUserQuestion"])
        #expect(transcript.approvals[0].questions?.count == 2)
    }

    @Test func sessionApproveEncodesItsResponse() throws {
        func encoded(_ response: ApprovalResponse) throws -> [String: Any] {
            let line = String(decoding: Request.sessionApprove("s", requestID: "r", response).definition.line(id: RequestID(value: 7)), as: UTF8.self)
            let object = try json(line)
            #expect(object["method"] as? String == "session/approve")
            let params = object["params"] as! [String: Any]
            #expect(params["session_id"] as? String == "s")
            #expect(params["request_id"] as? String == "r")
            return params["response"] as! [String: Any]
        }
        let input: [String: JSONValue] = ["command": .string("echo hi"), "big": .number(Decimal(string: "12345678901234567890")!)]
        let allow = Request.sessionApprove("s", requestID: "r", .allow(updatedInput: .object(input)))
        #expect(String(decoding: allow.definition.line(id: RequestID(value: 7)), as: UTF8.self).contains("12345678901234567890"))
        let response = try encoded(.allow(updatedInput: .object(input)))
        #expect(response["behavior"] as? String == "allow")
        #expect((response["updatedInput"] as! [String: Any])["command"] as? String == "echo hi")
        let deny = try encoded(.deny(message: "No."))
        #expect(deny["behavior"] as? String == "deny")
        #expect(deny["message"] as? String == "No.")
        #expect(deny.count == 2)
    }

    @Test func jsonValueRoundTrips() throws {
        let text = #"{"a":[1,2.5,true,null,"x",{"b":[]}],"c":{"d":12345678901234567890}}"#
        let value = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
        let again = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
        #expect(again == value)
        #expect(String(decoding: try JSONEncoder().encode(value), as: UTF8.self).contains("12345678901234567890"))
    }

    @Test(arguments: [("1e200", 1e200), ("1.5e-300", 1.5e-300)])
    func numbersOutsideDecimalsRangeRoundTrip(text: String, number: Double) throws {
        let value = try JSONDecoder().decode(JSONValue.self, from: Data("[\(text)]".utf8))
        #expect(value == .array([.double(number)]))
        #expect(try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value)) == value)
    }

    @Test func emptyResultDecodesAsDone() throws {
        guard case .reply(_, .done)? = try decode(reply(3, [String: Any]()), answering: .sessionInterrupt("s")) else {
            Issue.record("not done")
            return
        }
    }

    @Test func errorsFailEveryRequest() throws {
        for request in [Request.sessionInterrupt("s"), .harnessList, .workspaceList, .sessionGet("s"), .sessionImage("s", imageID: "i")] {
            let inbound = try decode(
                line(["jsonrpc": "2.0", "id": 4, "error": ["code": -32602, "message": "refused"]]), answering: request)
            guard case .reply(_, .failure("refused"))? = inbound else {
                Issue.record("\(request.definition.method) decoded as \(String(describing: inbound))")
                return
            }
        }
    }

    @Test func replyToNoRecordedRequestIsSkipped() throws {
        #expect(try decode(fixture("list.jsonl")[0], answering: nil) == nil)
    }

    @Test func unsavedWorkErrorDecodesAsUnsavedWork() throws {
        let inbound = try decode(
            line(["jsonrpc": "2.0", "id": 4, "error": ["code": -32004, "message": "worktree has uncommitted changes"]]),
            answering: .sessionInterrupt("s"))
        guard case .reply(_, .unsavedWork(let reason))? = inbound else {
            Issue.record("decoded as \(String(describing: inbound))")
            return
        }
        #expect(reason == "worktree has uncommitted changes")
    }

    @Test func unknownMethodIsSkipped() throws {
        #expect(try decode(event("something/new", [:])) == nil)
    }

    @Test func malformedLineThrows() {
        #expect(throws: (any Error).self) { try decode("not json") }
        #expect(throws: (any Error).self) { try decode(#"{"jsonrpc":"2.0"}"#) }
        #expect(throws: (any Error).self) {
            try decode(update("s", ["type": "state", "state": "sleeping"]))
        }
    }

    @Test func largeToolInputYieldsACompactInputWithItsLabelAndSummary() throws {
        let content = "\n" + String(repeating: "x", count: 1 << 20)
        let update = try toolUse("Write", ["content": content, "file_path": "/tmp/a.txt", "nested": ["deep": [1, 2]]])
        #expect(update == .toolUse(
            id: "t", tool: "Write", input: ["content": String(repeating: "x", count: 120), "file_path": "/tmp/a.txt"]))
        let tool = try row(update)
        let ox = try decodedCatalog().oxTools
        #expect(tool.label(ox) == "Write")
        #expect(tool.summary(ox) == "/tmp/a.txt")
    }

    // Only a call that may be send_message keeps its to and text whole.
    @Test func largeTextOfAnotherToolIsCompacted() throws {
        let text = "\n" + String(repeating: "x", count: 1 << 20)
        let update = try toolUse("mcp__other__post", ["to": "a\nb", "text": text])
        #expect(update == .toolUse(id: "t", tool: "mcp__other__post", input: ["to": "a", "text": String(repeating: "x", count: 120)]))
        let send = try toolUse("mcp__other__send_message", ["to": "a\nb", "text": text])
        #expect(send == .toolUse(id: "t", tool: "mcp__other__send_message", input: ["to": "a\nb", "text": text]))
    }

    // A row's summary is the same line its compact input keeps.
    @Test func summaryOfALineIndentedPastTheCutIsItsText() throws {
        let tool = try row("Odd", "{\"note\":\"\(String(repeating: " ", count: 120))text\"}")
        #expect(tool.input == ["note": "text"])
        #expect(tool.summary(try decodedCatalog().oxTools) == "text")
    }

    @Test(arguments: [
        ("mcp__ox__create_session", #"{"name":"n","title":"Plan it","brief":"b"}"#, "CreateSession", "Plan it"),
        ("create_top_level_session", #"{"title":"Top"}"#, "CreateTopLevelSession", "Top"),
        ("mcp__ox__list_sessions", "{}", "ListSessions", ""),
        ("mcp__ox__archive_session", #"{"session_id":"abc"}"#, "ArchiveSession", "abc"),
        ("view_image", #"{"path":"/tmp/a.png"}"#, "View", "/tmp/a.png"),
        ("mcp__other__tool", #"{"zeta":"z","alpha":1,"beta":"b"}"#, "mcp__other__tool", "b"),
        ("Grep", "{\"pattern\":\"\(String(repeating: "p", count: 200))\"}", "Grep", String(repeating: "p", count: 120)),
    ])
    func toolNames(name: String, input: String, label: String, summary: String) throws {
        let tool = try row(name, input)
        let ox = try decodedCatalog().oxTools
        #expect(tool.label(ox) == label)
        #expect(tool.summary(ox) == summary)
        #expect(tool.detail(ox) == .none)
    }

    // A tool's symbol follows its label, so Ur's and Pi's tools take Claude
    // Code's, and a tool without one takes the generic symbol.
    @Test(arguments: [
        ("Read", "doc.text"), ("read", "doc.text"), ("mcp__ox__send_message", "paperplane"),
        ("mcp__other__tool", "wrench.and.screwdriver"),
    ])
    func toolSymbols(name: String, symbol: String) throws {
        #expect(try row(name, "{}").symbol(try decodedCatalog().oxTools) == symbol)
    }

    @Test(arguments: [
        ("Bash", #"{"description":"List","command":"ls"}"#, "List"),
        ("Bash", #"{"description":" \n","command":"ls"}"#, "ls"),
        ("Bash", #"{"command":"ls"}"#, "ls"),
        ("Bash", #"{"command":"cd x\nmake"}"#, "cd x"),
        ("shell", #"{"command":"go test ./..."}"#, "go test ./..."),
    ])
    func shellCallsCarryTheirCommand(name: String, input: String, summary: String) throws {
        let command = try #require(JSONSerialization.jsonObject(with: Data(input.utf8)) as? [String: Any])["command"]
        let tool = try row(name, input)
        let ox = try decodedCatalog().oxTools
        #expect(tool.label(ox) == "Bash")
        #expect(tool.symbol(ox) == "terminal")
        #expect(tool.summary(ox) == summary)
        #expect(tool.detail(ox) == .shell(Tool.Shell(command: try #require(command as? String))))
    }

    @Test(arguments: [
        ("mcp__ox__send_message", #"{"to":"abc","text":"\n  \nhello\nworld"}"#, "hello", "\n  \nhello\nworld"),
        ("send_message", #"{"text":"hi","to":"abc"}"#, "hi", "hi"),
    ])
    func sentMessagesCarryTheirRecipientAndText(name: String, input: String, summary: String, text: String) throws {
        let tool = try row(name, input)
        let ox = try decodedCatalog().oxTools
        #expect(tool.label(ox) == "SendMessage")
        #expect(tool.summary(ox) == summary)
        #expect(tool.detail(ox) == .message(Tool.Message(to: "abc", text: text)))
    }
}

// row is the tool row a tool_use update of the tool name with input, JSON,
// builds.
private func row(_ name: String, _ input: String) throws -> Tool {
    try row(try toolUse(name, try json(input)))
}

// row is the tool row a tool_use update builds.
private func row(_ update: Update) throws -> Tool {
    var transcript = Transcript()
    transcript.apply(update)
    guard case .tool(let tool)? = transcript.rows.last?.kind else { throw Failure() }
    return tool
}

// sessionFields is the session's fields in list.jsonl's listing.
private func sessionFields(of session: String) throws -> [String: Any] {
    let result = try #require(try json(fixture("list.jsonl")[0])["result"] as? [String: Any])
    let workspaces = try #require(result["workspaces"] as? [[String: Any]])
    let sessions = try #require(workspaces.first?["sessions"] as? [[String: Any]])
    return try #require(sessions.first { $0["session_id"] as? String == session })
}
