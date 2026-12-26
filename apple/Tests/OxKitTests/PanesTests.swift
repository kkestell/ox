import CoreGraphics
import Testing
@testable import OxKit

@Suite struct PanesTests {
    private let room = CGRect(x: 0, y: 0, width: 1001, height: 630)

    // opened is the chat with each file kept in a tab after it.
    private func opened(_ paths: String...) -> Panes {
        var panes = Panes()
        for path in paths {
            panes.open(path)
            panes.keep(path)
        }
        return panes
    }

    private func tabs(_ panes: Panes) -> [[PaneTab]] { panes.panes.map(\.tabs) }

    private func ephemerals(_ panes: Panes) -> [String?] { panes.panes.map(\.ephemeral) }

    // sizes are those of the panes, in their order.
    private func sizes(_ panes: Panes) -> [CGSize] {
        let layout = panes.layout(in: room, bar: 30)
        return panes.panes.map { layout.contents[$0.id]!.size }
    }

    @Test func oneFileAtATimeIsEphemeral() {
        var panes = Panes()
        panes.open("a")
        #expect(tabs(panes) == [[.chat, .file("a")]] && ephemerals(panes) == ["a"] && !panes.shows(.chat))
        panes.show(.chat)
        panes.open("b")
        #expect(tabs(panes) == [[.chat, .file("b")]] && panes.shows(.file("b")))
        panes.keep("b")
        panes.show(.chat)
        panes.open("c")
        #expect(tabs(panes) == [[.chat, .file("c"), .file("b")]], "it opens after the tab shown")
        panes.open("b")
        #expect(tabs(panes) == [[.chat, .file("c"), .file("b")]] && ephemerals(panes) == ["c"], "an open file is shown")
        panes.close("c")
        #expect(ephemerals(panes) == [nil] && panes.shows(.file("b")))
    }

    @Test func eachPaneHasItsOwnEphemeralTab() {
        var panes = opened("a", "b")
        panes.drop(.file("b"), on: .split(pane: 0, .right))
        panes.open("c")
        panes.show(.file("a"))
        panes.open("d")
        #expect(tabs(panes) == [[.chat, .file("a"), .file("d")], [.file("b"), .file("c")]], "it opens in the pane last used")
        #expect(panes.activePane.shown == .file("d") && ephemerals(panes) == ["d", "c"])
        panes.show(.file("b"))
        panes.open("e")
        #expect(tabs(panes) == [[.chat, .file("a"), .file("d")], [.file("b"), .file("e")]])
        panes.drop(.file("e"), on: .tabs(pane: 0, index: 0))
        #expect(ephemerals(panes) == ["d", nil], "a dragged tab is kept")
        #expect(tabs(panes) == [[.file("e"), .chat, .file("a"), .file("d")], [.file("b")]])
    }

    @Test func aClosedTabGivesWayToTheOneThatTakesItsPlace() {
        var panes = opened("a", "b", "c")
        panes.show(.file("b"))
        panes.close("b")
        #expect(panes.activePane.shown == .file("c"))
        panes.close("c")
        #expect(panes.activePane.shown == .file("a"))
        panes.show(.chat)
        panes.close("a")
        #expect(tabs(panes) == [[.chat]] && panes.shows(.chat))
    }

    @Test func splitsNestAndGoWithTheirPanes() {
        var panes = opened("a", "b", "c")
        panes.drop(.file("a"), on: .split(pane: 0, .right))
        let right = panes.active
        panes.drop(.file("b"), on: .split(pane: right, .bottom))
        #expect(tabs(panes) == [[.chat, .file("c")], [.file("a")], [.file("b")]])
        #expect(sizes(panes) == [
            CGSize(width: 500, height: 600), CGSize(width: 500, height: 284.5), CGSize(width: 500, height: 284.5),
        ])
        // The pane beside the one that goes takes its room.
        panes.close("a")
        #expect(sizes(panes) == [CGSize(width: 500, height: 600), CGSize(width: 500, height: 600)])
        panes.show(.file("b"))
        panes.close("b")
        #expect(sizes(panes) == [CGSize(width: 1001, height: 600)])
        #expect(panes.active == 0)
    }

    @Test func aSplitHalvesThePaneAndLeavesOthersBe() {
        var panes = opened("a", "b")
        panes.drop(.file("a"), on: .split(pane: 0, .right))
        panes.drop(.file("b"), on: .split(pane: 0, .left))
        #expect(tabs(panes) == [[.file("b")], [.chat], [.file("a")]])
        #expect(sizes(panes).map(\.width) == [249.75, 249.75, 499.5])
    }

    @Test func aTabLandsWhereItIsDropped() {
        var panes = opened("a", "b")
        panes.drop(.file("b"), on: .split(pane: 0, .right))
        let layout = panes.layout(in: room, bar: 30)
        let frames: [PaneTab: CGRect] = [
            .chat: CGRect(x: 0, y: 0, width: 80, height: 30), .file("a"): CGRect(x: 80, y: 0, width: 80, height: 30),
            .file("b"): CGRect(x: 501, y: 0, width: 80, height: 30),
        ]
        func target(_ tab: PaneTab, _ x: CGFloat, _ y: CGFloat) -> TabTarget? {
            panes.target(of: tab, at: CGPoint(x: x, y: y), in: layout, tabs: frames)
        }
        let right = panes.panes[1].id
        #expect(target(.file("b"), 90, 10) == .tabs(pane: 0, index: 1))
        #expect(target(.file("b"), 400, 10) == .tabs(pane: 0, index: 2))
        #expect(target(.file("b"), 250, 330) == .pane(0))
        #expect(target(.chat, 250, 330) == .pane(0), "the end of its own pane")
        #expect(target(.file("a"), 20, 330) == .split(pane: 0, .left))
        #expect(target(.file("a"), 250, 40) == .split(pane: 0, .top))
        #expect(target(.file("a"), 990, 330) == .split(pane: right, .right))
        #expect(target(.file("a"), 750, 620) == .split(pane: right, .bottom))
        #expect(layout.area(of: .split(pane: 0, .right)) == CGRect(x: 250, y: 30, width: 250, height: 600))
        // These change nothing.
        #expect(target(.file("a"), 100, 10) == nil)
        #expect(target(.file("a"), 400, 10) == nil)
        #expect(target(.file("a"), 250, 330) == nil)
        #expect(target(.file("b"), 990, 330) == nil)
        #expect(target(.file("b"), 480, 330) == nil, "it is to the right of the chat's pane already")
        #expect(target(.file("b"), 250, 700) == nil)
    }

    @Test func aMovedTabLandsBeforeTheOneItWasDroppedOn() {
        var panes = opened("a", "b")
        panes.drop(.chat, on: .tabs(pane: 0, index: 2))
        #expect(tabs(panes) == [[.file("a"), .chat, .file("b")]] && panes.shows(.chat))
        panes.drop(.file("b"), on: .tabs(pane: 0, index: 0))
        #expect(tabs(panes) == [[.file("b"), .file("a"), .chat]])
    }

    @Test func dividersLeaveEachPaneItsLeastRoom() {
        var panes = opened("a", "b")
        panes.drop(.file("a"), on: .split(pane: 0, .right))
        panes.drop(.file("b"), on: .split(pane: panes.active, .right))
        func drag(_ index: Int, to x: CGFloat) -> [CGFloat] {
            panes.move(panes.layout(in: room, bar: 30).dividers[index], to: CGPoint(x: x, y: 300))
            return sizes(panes).map { $0.width.rounded() }
        }
        #expect(drag(0, to: 300) == [300, 449, 250])
        #expect(drag(0, to: 0) == [200, 549, 250])
        #expect(drag(1, to: 5000) == [200, 599, 200])
        #expect(drag(0, to: 5000) == [599, 200, 200])
    }

    @Test func theNextTabGoesAroundTheEnds() {
        var panes = opened("a", "b")
        panes.showAdjacent(1)
        #expect(panes.shows(.chat))
        panes.showAdjacent(-1)
        #expect(panes.shows(.file("b")))
    }
}
