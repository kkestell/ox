import CoreGraphics
import Testing
@testable import OxKit

@Suite struct PanesTests {
    // The panes get the right 1001 points, past the chat and a divider.
    private let room = CGRect(x: 0, y: 0, width: 2003, height: 630)

    // opened is each file kept in a tab after the last.
    private func opened(_ paths: String...) -> Panes {
        var panes = Panes()
        for path in paths {
            panes.open(path)
            panes.keep(path)
        }
        return panes
    }

    private func tabs(_ panes: Panes) -> [[String]] { panes.panes.map(\.tabs) }

    private func ephemerals(_ panes: Panes) -> [String?] { panes.panes.map(\.ephemeral) }

    // sizes are those of the panes, in their order.
    private func sizes(_ panes: Panes) -> [CGSize] {
        let layout = panes.layout(in: room, bar: 30)
        return panes.panes.map { layout.contents[$0.id]!.size }
    }

    @Test func oneFileAtATimeIsEphemeral() {
        var panes = Panes()
        #expect(tabs(panes) == [] && panes.activePane == nil)
        panes.open("a")
        #expect(tabs(panes) == [["a"]] && ephemerals(panes) == ["a"])
        panes.open("b")
        #expect(tabs(panes) == [["b"]] && panes.shows("b"))
        panes.keep("b")
        panes.open("d")
        panes.keep("d")
        panes.show("b")
        panes.open("c")
        #expect(tabs(panes) == [["b", "c", "d"]], "it opens after the tab shown")
        panes.open("b")
        #expect(tabs(panes) == [["b", "c", "d"]] && ephemerals(panes) == ["c"], "an open file is shown")
        panes.close("c")
        #expect(ephemerals(panes) == [nil] && panes.shows("b"))
    }

    @Test func aFileOpensAtItsLinesAnewEachTime() {
        var panes = Panes()
        let lines = Lines(first: 3, last: 5)
        panes.open("a.md", at: lines)
        let first = panes.visits["a.md"]
        #expect(first?.lines == lines && panes.asSource == ["a.md"])
        panes.open("a.md", at: lines)
        #expect(panes.visits["a.md"]?.lines == lines && panes.visits["a.md"] != first)
        panes.open("a.md")
        #expect(panes.visits.isEmpty && panes.asSource == ["a.md"], "it stays as it shows")
        panes.open("a.md", at: lines)
        panes.open("b", at: lines)
        #expect(panes.visits.keys.sorted() == ["b"] && panes.asSource.isEmpty, "another takes its tab")
        panes.close("b")
        #expect(panes.visits.isEmpty)
    }

    @Test func aFileIsInUseUntilTheChatIs() {
        var panes = opened("a", "b")
        #expect(panes.fileInUse == "b")
        panes.use(nil)
        #expect(panes.fileInUse == nil)
        panes.use(panes.active)
        #expect(panes.fileInUse == "b")
        panes.use(nil)
        panes.show("a")
        #expect(panes.fileInUse == "a")
    }

    @Test func aFindIsForTheSourceThatShows() {
        var panes = opened("a.md")
        panes.find(.start, in: "a.md")
        let first = panes.find
        #expect(first?.path == "a.md" && panes.asSource == ["a.md"])
        panes.find(.start, in: "a.md")
        #expect(panes.find != nil && panes.find != first, "each is anew")
        panes.toggleSource("a.md")
        #expect(panes.find == nil, "its next source doesn't do it again")
        panes.find(.next, in: "a.md")
        panes.close("a.md")
        #expect(panes.find == nil)
    }

    @Test func eachPaneHasItsOwnEphemeralTab() {
        var panes = opened("a", "b")
        panes.drop("b", on: .split(pane: 0, .right))
        panes.open("c")
        panes.show("a")
        panes.open("d")
        #expect(tabs(panes) == [["a", "d"], ["b", "c"]], "it opens in the pane last used")
        #expect(panes.activePane?.shown == "d" && ephemerals(panes) == ["d", "c"])
        panes.show("b")
        panes.open("e")
        #expect(tabs(panes) == [["a", "d"], ["b", "e"]])
        panes.drop("e", on: .tabs(pane: 0, index: 0))
        #expect(ephemerals(panes) == ["d", nil], "a dragged tab is kept")
        #expect(tabs(panes) == [["e", "a", "d"], ["b"]])
    }

    @Test func aClosedTabGivesWayToTheOneThatTakesItsPlace() {
        var panes = opened("a", "b", "c")
        panes.show("b")
        panes.close("b")
        #expect(panes.activePane?.shown == "c")
        panes.close("c")
        #expect(panes.activePane?.shown == "a")
        panes.close("a")
        #expect(tabs(panes) == [] && panes.activePane == nil)
        panes.open("b")
        #expect(tabs(panes) == [["b"]] && panes.activePane?.shown == "b")
    }

    @Test func aFileShowsItsSourceUntilItCloses() {
        var panes = opened("a")
        panes.open("b")
        panes.toggleSource("b")
        #expect(panes.asSource == ["b"])
        panes.open("c")
        #expect(panes.asSource == [], "another file took its place")
        panes.toggleSource("c")
        panes.drop("c", on: .split(pane: 0, .right))
        #expect(panes.asSource == ["c"])
        panes.close("c")
        #expect(panes.asSource == [])
        panes.toggleSource("a")
        panes.toggleSource("a")
        #expect(panes.asSource == [])
    }

    @Test func splitsNestAndGoWithTheirPanes() {
        var panes = opened("a", "b", "c")
        panes.drop("a", on: .split(pane: 0, .right))
        let right = panes.active
        panes.drop("b", on: .split(pane: right, .bottom))
        #expect(tabs(panes) == [["c"], ["a"], ["b"]])
        #expect(sizes(panes) == [
            CGSize(width: 500, height: 600), CGSize(width: 500, height: 284.5), CGSize(width: 500, height: 284.5),
        ])
        // The pane beside the one that goes takes its room.
        panes.close("a")
        #expect(sizes(panes) == [CGSize(width: 500, height: 600), CGSize(width: 500, height: 600)])
        panes.show("b")
        panes.close("b")
        #expect(sizes(panes) == [CGSize(width: 1001, height: 600)])
        #expect(panes.active == 0)
    }

    @Test func aSplitHalvesThePaneAndLeavesOthersBe() {
        var panes = opened("a", "b", "c")
        panes.drop("a", on: .split(pane: 0, .right))
        panes.drop("b", on: .split(pane: 0, .left))
        #expect(tabs(panes) == [["b"], ["c"], ["a"]])
        #expect(sizes(panes).map(\.width) == [249.75, 249.75, 499.5])
    }

    @Test func aTabLandsWhereItIsDropped() {
        var panes = opened("d", "a", "b")
        panes.drop("b", on: .split(pane: 0, .right))
        let layout = panes.layout(in: room, bar: 30)
        // The panes begin right of the chat.
        let left: CGFloat = 1002
        let frames = [
            "d": CGRect(x: left, y: 0, width: 80, height: 30), "a": CGRect(x: left + 80, y: 0, width: 80, height: 30),
            "b": CGRect(x: left + 501, y: 0, width: 80, height: 30),
        ]
        func target(_ tab: String, _ x: CGFloat, _ y: CGFloat) -> TabTarget? {
            panes.target(of: tab, at: CGPoint(x: left + x, y: y), in: layout, tabs: frames)
        }
        let right = panes.panes[1].id
        #expect(target("b", 90, 10) == .tabs(pane: 0, index: 1))
        #expect(target("b", 400, 10) == .tabs(pane: 0, index: 2))
        #expect(target("b", 250, 330) == .pane(0))
        #expect(target("d", 250, 330) == .pane(0), "the end of its own pane")
        #expect(target("a", 20, 330) == .split(pane: 0, .left))
        #expect(target("a", 250, 40) == .split(pane: 0, .top))
        #expect(target("a", 990, 330) == .split(pane: right, .right))
        #expect(target("a", 750, 620) == .split(pane: right, .bottom))
        #expect(layout.area(of: .split(pane: 0, .right)) == CGRect(x: left + 250, y: 30, width: 250, height: 600))
        // These change nothing.
        #expect(target("a", 100, 10) == nil)
        #expect(target("a", 400, 10) == nil)
        #expect(target("a", 250, 330) == nil)
        #expect(target("b", 990, 330) == nil)
        #expect(target("b", 480, 330) == nil, "it is to the right of that pane already")
        #expect(target("b", 250, 700) == nil)
        #expect(target("b", -500, 330) == nil, "the chat takes no tab")
    }

    @Test func aMovedTabLandsBeforeTheOneItWasDroppedOn() {
        var panes = opened("d", "a", "b")
        panes.drop("d", on: .tabs(pane: 0, index: 2))
        #expect(tabs(panes) == [["a", "d", "b"]] && panes.shows("d"))
        panes.drop("b", on: .tabs(pane: 0, index: 0))
        #expect(tabs(panes) == [["b", "a", "d"]])
    }

    @Test func dividersLeaveEachPaneItsLeastRoom() {
        var panes = opened("c", "a", "b")
        panes.drop("a", on: .split(pane: 0, .right))
        panes.drop("b", on: .split(pane: panes.active, .right))
        func drag(_ index: Int, to x: CGFloat) -> [CGFloat] {
            let layout = panes.layout(in: room, bar: 30)
            // The first is the chat's.
            panes.move(layout.dividers[index + 1], to: CGPoint(x: layout.chatWidth + 1 + x, y: 300))
            return sizes(panes).map { $0.width.rounded() }
        }
        #expect(drag(0, to: 300) == [300, 449, 250])
        #expect(drag(0, to: 0) == [200, 549, 250])
        #expect(drag(1, to: 5000) == [200, 599, 200])
        #expect(drag(0, to: 5000) == [599, 200, 200])
    }

    @Test func theChatGivesUpRoomOnlyWhileAFileIsOpen() {
        var panes = Panes()
        func chat() -> CGFloat { panes.layout(in: room, bar: 30).chatWidth.rounded() }
        func drag(to x: CGFloat) -> CGFloat {
            panes.move(panes.layout(in: room, bar: 30).dividers[0], to: CGPoint(x: x, y: 300))
            return chat()
        }
        #expect(chat() == 2003)
        panes.open("a")
        #expect(chat() == 1001)
        #expect(drag(to: 0) == 320)
        #expect(drag(to: 5000) == 1802, "the pane keeps its least room")
        #expect(drag(to: 700) == 700)
        panes.close("a")
        #expect(chat() == 2003)
        panes.open("b")
        #expect(chat() == 700, "it is as wide as it was")
    }

    @Test func theChatStaysUsableAsTheRoomChanges() {
        var panes = opened("a")
        func room(_ width: CGFloat) -> CGRect { CGRect(x: 0, y: 0, width: width, height: 630) }
        func chat(in width: CGFloat) -> CGFloat { panes.layout(in: room(width), bar: 30).chatWidth.rounded() }
        func drag(to x: CGFloat, in width: CGFloat) {
            panes.move(panes.layout(in: room(width), bar: 30).dividers[0], to: CGPoint(x: x, y: 300))
        }
        drag(to: 400, in: 1001)
        #expect(chat(in: 1001) == 400)
        #expect(chat(in: 531) == 320)
        #expect(chat(in: 261) == 160, "with too little room for both, each has its part")
        #expect(chat(in: 1001) == 400, "it is as wide as it was")
        drag(to: 5000, in: 1001)
        #expect(chat(in: 601) == 400, "the pane keeps its least room")
        drag(to: 325, in: 531)
        #expect(chat(in: 531) == 325, "a drag goes on from where it is")
    }

    @Test func theNextTabGoesAroundTheEnds() {
        var panes = opened("a", "b")
        panes.showAdjacent(1)
        #expect(panes.shows("a"))
        panes.showAdjacent(-1)
        #expect(panes.shows("b"))
    }
}
