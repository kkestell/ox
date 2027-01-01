import Foundation
import Testing
@testable import OxKit

private func show(_ name: String, _ arguments: [String: Any], _ output: [String: Any]? = nil) -> ToolDisplay {
    ToolDisplay(name, decoded(arguments), output.map { decoded($0) }, directory: "/work")
}

private func call(
    _ name: String, _ arguments: [String: Any] = [:], _ status: ToolCall.Status = .done, result: String
) -> ToolDisplay {
    ToolDisplay(
        ToolCall(
            key: CallKey(work: 1, call: "a"), name: name, arguments: decoded(arguments), status: status, result: result),
        directory: "/work")
}

@Suite struct ToolDisplayTests {
    @Test func aPathIsRelativeOnlyInsideTheSessionsDirectory() {
        #expect(show("read", ["path": "/work/src/a.ts"]).subject == "src/a.ts")
        #expect(show("read", ["path": "/workshop/a.ts"]).subject == "/workshop/a.ts")
    }

    @Test func aReadShowsTheLinesItGotByTheirNumbers() {
        let read = show("read", ["path": "/work/a.ts"], ["type": "read", "first": 9, "lines": ["a", ""]])
        #expect(read.bodies == [.code("a\n\n", language: "ts", first: 9)])
        let viewed = show("read", ["path": "/work/a.png"], ["type": "viewed", "image": ["id": "i"]])
        #expect(viewed.bodies == [.image("i", name: "a.png")])
    }

    @Test func aFinishedWriteOrEditNamesTheFileItChanged() {
        let arguments = ["path": "a.ts", "content": "a", "old_string": "a", "new_string": "b"]
        func subjects(_ path: String) -> [String] {
            [
                show("write", arguments, ["type": "written", "path": path]).subject,
                show("edit", arguments, ["type": "edited", "path": path, "line": 1, "before": "a", "after": "b"]).subject,
            ]
        }
        #expect(subjects("/work/a.ts") == ["a.ts", "a.ts"])
        #expect(subjects("/other/a.ts") == ["/other/a.ts", "/other/a.ts"])
    }

    @Test func aDiffKeepsTheLinesAlikeAndNumbersEachByItsSide() {
        let before = "color=red\nkeep=yes\nport=80\nz\n"
        #expect(diff(before, "color=blue\nsize=2\nkeep=yes\nport=81\nz\n", line: 5) == [
            DiffLine(kind: .removed, number: 5, text: "color=red"),
            DiffLine(kind: .added, number: 5, text: "color=blue"),
            DiffLine(kind: .added, number: 6, text: "size=2"), DiffLine(kind: .same, number: 7, text: "keep=yes"),
            DiffLine(kind: .removed, number: 7, text: "port=80"), DiffLine(kind: .added, number: 8, text: "port=81"),
            DiffLine(kind: .same, number: 9, text: "z"),
        ])
        // The lines that went away come first, even with none kept between them.
        #expect(diff("a\nb", "c\nd", line: nil).map(\.text) == ["a", "b", "c", "d"])
        #expect(diff("a", "a\n", line: 1) == [
            DiffLine(kind: .same, number: 1, text: "a"), DiffLine(kind: .added, number: 2, text: ""),
        ])
        // A line that is alike counts for one end only.
        #expect(diff("a", "a\na", line: nil).map(\.kind) == [.same, .added])
    }

    @Test func matchesAreGroupedByFile() {
        func match(_ path: String, _ line: Int) -> [String: Any] { ["path": path, "line": line, "text": "x"] }
        let found = show("grep", ["pattern": "x", "path": "/work/src", "glob": "*.ts"], [
            "type": "matches", "matches": [match("/work/a", 1), match("/work/a", 3), match("/work/b", 2)],
        ])
        #expect([found.place, found.note] == ["src", "*.ts"])
        #expect(found.bodies == [
            .matches(path: "a", [
                .init(path: "/work/a", line: 1, text: "x"), .init(path: "/work/a", line: 3, text: "x"),
            ]),
            .matches(path: "b", [.init(path: "/work/b", line: 2, text: "x")]),
        ])
    }

    @Test func onlyAFilesPathIsAFile() {
        let found = show("glob", ["pattern": "*.ts"], ["type": "files", "paths": ["/work/a.ts", "/b.ts"]])
        #expect(!found.isFile && found.bodies == [.files(["a.ts", "/b.ts"])])
        #expect(show("glob", ["pattern": "*.ts"], ["type": "files", "paths": [String]()]).bodies.isEmpty)
        for tool in ["read", "write", "edit", "show_image"] { #expect(show(tool, ["path": "/work/a.ts"]).isFile) }
        #expect(!show("set_directory", ["directory": "/work/a"]).isFile)
    }

    @Test func aSearchOfTheWebShowsItsPagesAndAFetchWhereItEndedUp() {
        let url = "https://a.example/"
        let found = show("web_search", ["query": "red", "domains": ["a.example", "b.example"]], [
            "type": "pages", "pages": [["url": url, "title": "", "excerpt": "red"]],
        ])
        #expect(found.note == "on a.example, b.example")
        #expect(found.bodies == [.page(url: url, title: url, text: "red")], "a page without a title goes by its URL")
        #expect(show("web_fetch", ["url": "http://a.example"], ["type": "fetched", "url": url, "text": "red"]).subject == url)
    }

    @Test func aCommandIsNamedByItsDescriptionAndOnlyABadExitIsTold() {
        func ran(_ state: Any) -> ToolDisplay {
            show("shell", ["command": "make", "description": "Build"], [
                "type": "ran", "process": process("p", state), "printed": "done\n",
            ])
        }
        func ended(_ code: Int) -> Any { ["ended": ["exit": ["code": code], "stopped": false, "at": 1]] }
        #expect(ran(ended(0)).verb == "Build" && ran(ended(0)).detail == "")
        #expect(ran(ended(2)).detail == "exit 2")
        #expect(ran("background").detail == "")
        #expect(ran(ended(0)).bodies == [.code("make", language: "sh", first: nil), .text("done\n")])
    }

    @Test func aCallThatDidNothingShowsWhatTheAgentWasTold() {
        let result = "/work/a.ts: No such file\nTry another"
        let failed = call("read", [:], .failed, result: result)
        #expect(failed.detail == "a.ts: No such file")
        #expect(failed.bodies == [.text(result)])
        // The row names the file already.
        func why(_ result: String) -> String { call("edit", ["path": "a.ts"], .failed, result: result).detail }
        #expect(why("/work/a.ts: No such file") == "No such file")
        #expect(why("reading /work/a.ts: No such file") == "No such file")
        #expect(why("/work/a.ts is not a file") == "is not a file")
        #expect(why("old_string is not in the file") == "old_string is not in the file")
        #expect(call("fetch", ["x": 1], result: "ok").verb == "fetch", "a tool Ox doesn't have")
        #expect(call("notify_user", result: "Marked").bodies.isEmpty, "a result that only confirms the call")
        let renamed = call("rename_session", ["title": "Fix the parser"], result: "Done.")
        #expect(renamed.verb == "Rename session" && renamed.subject == "Fix the parser")
        #expect(renamed.bodies.isEmpty, "a result that only confirms the call")
    }

    @Test func aNewlineSentToACommandShows() {
        func bodies(_ text: String) -> [ToolDisplay.Body] {
            show("shell_process", ["action": "write", "process_id": "p", "text": text]).bodies
        }
        #expect(bodies("\n") == [.text("↵\n")])
        #expect(bodies("") == [])
    }

    @Test func aJobShowsWhenItRunsAndWhatItPrinted() {
        let create = show("cron", [
            "action": "create", "schedule": "*/5 * * * *", "command": "check", "description": "Watch the log",
        ])
        #expect([create.verb, create.subject, create.note] == ["Schedule", "Watch the log", "at */5 * * * *"])
        #expect(create.bodies == [.code("check", language: "sh", first: nil)])
        let printed = ToolDisplay(JobMessage(description: "Watch the log", exit: .code(1), text: "red"))
        #expect([printed.verb, printed.detail] == ["Job printed:", "exit 1"])
        #expect(printed.bodies == [.text("red")])
        let deleted = ToolDisplay(JobMessage(description: "Watch the log", exit: nil, text: "It is gone."))
        #expect([deleted.verb, deleted.detail] == ["Deleted job:", ""])
    }

    @Test func aCallOfAnMcpServersToolNamesBoth() {
        let call = show("probe__say_it", ["text": "hello"])
        #expect([call.verb, call.subject, call.note] == ["Call", "say_it", "on probe"])
        #expect(call.bodies.count == 1)
        #expect(show("probe__say_it", [:]).bodies == [])
    }

    @Test func anApprovalNamesEachArgumentItsCardLeavesOut() {
        func others(_ tool: String, _ arguments: [String: Any]) -> [String] {
            Approval(id: "x", call: "a", tool: tool, path: "/work", arguments: decoded(arguments))
                .otherArguments.map { "\($0.name)=\($0.value)" }
        }
        #expect(others("shell", ["command": "cat", "description": "Echo", "stdin": true]) == ["stdin=true"])
        #expect(others("shell_process", ["action": "stop", "process_id": "p", "command": "make", "description": "Build"])
            == ["command=make", "process_id=p"])
        #expect(others("cron", [
            "action": "create", "schedule": "*/5 * * * *", "command": "check", "description": "Watch the log",
        ]) == [])
        #expect(others("cron", ["action": "delete", "job_id": 7]) == ["job_id=7"])
        #expect(others("read", ["path": "a", "offset": 3, "all": false]) == ["offset=3"])
        #expect(others("probe__say_it", ["text": "hello"]) == [])
    }
}
