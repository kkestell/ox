@testable import OxKit
import Testing

struct PanesTests {
    // A tab splits off into a new group at a group's edge, joins the split
    // along that axis, and an emptied group goes with the split it leaves
    // with one pane.
    @Test func tabsSplitAndCollapse() {
        var panes = Panes()
        panes.open(.file("a"))
        panes.open(.file("b"))
        panes.split(.file("b"), beside: 0, at: .trailing)
        #expect(panes.groups.map(\.tabs) == [[.chat, .file("a")], [.file("b")]])
        #expect(panes.activeTab == .file("b"))

        // A tab opened now joins the active group, after the tab it shows.
        panes.open(.file("c"))
        #expect(panes.groups.map(\.tabs) == [[.chat, .file("a")], [.file("b"), .file("c")]])

        // A leading split joins the row; a group's only tab cannot split it.
        panes.split(.file("a"), beside: 0, at: .leading)
        guard case .split(let row) = panes.root else { Issue.record("root is \(panes.root)"); return }
        #expect(!row.vertical && row.fractions == [0.25, 0.25, 0.5])
        #expect(panes.groups.map(\.tabs) == [[.file("a")], [.chat], [.file("b"), .file("c")]])
        let before = panes
        panes.split(.file("a"), beside: panes.groups[0].id, at: .bottom)
        #expect(panes == before)

        // Moving the only tab out of a group removes the group and rescales
        // the rest.
        panes.move(.file("a"), to: panes.groups[1].id, at: 0)
        #expect(panes.groups.map(\.tabs) == [[.file("a"), .chat], [.file("b"), .file("c")]])
        guard case .split(let pair) = panes.root else { Issue.record("root is \(panes.root)"); return }
        #expect(pair.fractions == [1.0 / 3, 2.0 / 3])

        // Closing the last file of a group leaves the chat's alone.
        panes.close(.file("b"))
        panes.close(.file("c"))
        #expect(panes.groups.map(\.tabs) == [[.file("a"), .chat]])
        #expect(panes.activeTab == .file("a"))
    }

    // A vertical split inside a row that loses its other pane joins the row
    // it was in once the panes between collapse.
    @Test func sameAxisSplitsJoin() {
        var panes = Panes()
        panes.open(.file("a"))
        panes.open(.file("b"))
        panes.split(.file("a"), beside: 0, at: .trailing)
        let right = panes.groups[1].id
        panes.split(.file("b"), beside: right, at: .bottom)
        panes.open(.file("c"))
        panes.split(.file("c"), beside: panes.groups[2].id, at: .trailing)
        // Row [chat | column [a / row [b | c]]]; closing a leaves the inner row.
        panes.close(.file("a"))
        guard case .split(let row) = panes.root else { Issue.record("root is \(panes.root)"); return }
        #expect(!row.vertical && row.children.count == 3)
        #expect(panes.groups.map(\.tabs) == [[.chat], [.file("b")], [.file("c")]])
        #expect(abs(row.fractions.reduce(0, +) - 1) < 1e-9)
    }

    // A tab moved later within its own group lands before the tab it was
    // dropped in front of.
    @Test func reorderWithinAGroup() {
        var panes = Panes()
        panes.open(.file("a"))
        panes.open(.file("b"))
        panes.move(.chat, to: 0, at: 2)
        #expect(panes.groups[0].tabs == [.file("a"), .chat, .file("b")])
        #expect(panes.activeTab == .chat)
    }

    // A drop on a group no longer in the panes changes nothing.
    @Test func aGoneGroupTakesNoTab() {
        var panes = Panes()
        panes.open(.file("a"))
        let before = panes
        panes.move(.chat, to: 7, at: 0)
        panes.split(.chat, beside: 7, at: .leading)
        #expect(panes == before)
    }

    // Moving to the adjacent tab wraps around the active group's ends.
    @Test func adjacentTabsWrap() {
        var panes = Panes()
        panes.open(.file("a"))
        panes.selectAdjacent(1)
        #expect(panes.activeTab == .chat)
        panes.selectAdjacent(-1)
        #expect(panes.activeTab == .file("a"))
    }
}
