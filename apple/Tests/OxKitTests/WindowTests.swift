import Testing
@testable import OxKit

@Suite struct WindowTests {
    @Test func followingLaysOutTheNewestRows() {
        let window = Window()
        #expect(window.start(of: 0) == 0)
        #expect(window.start(of: Window.step) == 0)
        #expect(window.start(of: Window.step + 50) == 50)
    }

    @Test func followingTheWindowMovesWithNewRows() {
        let window = Window()
        #expect(window.start(of: 1000) == 1000 - Window.step)
        #expect(window.start(of: 1001) == 1001 - Window.step)
    }

    @Test func awayTheFirstRowHoldsAsRowsArrive() {
        var window = Window()
        window.hold(of: 1000)
        #expect(window.start(of: 1000) == 800)
        #expect(window.start(of: 1500) == 800)
    }

    @Test func holdingAgainKeepsTheFirstRow() {
        var window = Window()
        window.hold(of: 1000)
        window.hold(of: 1500)
        #expect(window.start(of: 1500) == 800)
    }

    @Test func extendingAddsEarlierRows() {
        var window = Window()
        window.hold(of: 1000)
        window.extend(of: 1000)
        #expect(window.start(of: 1000) == 600)
        #expect(window.extending)
    }

    // A scroll can end before the view has recorded leaving its bottom.
    @Test func extendingHoldsAWindowThatFollowed() {
        var window = Window()
        window.extend(of: 1000)
        #expect(window.start(of: 1000) == 600)
        #expect(window.start(of: 1500) == 600)
    }

    @Test func theWindowExtendsOnceUntilItsRowsAreLaidOut() {
        var window = Window()
        window.hold(of: 1000)
        window.extend(of: 1000)
        window.extend(of: 1000)
        #expect(window.start(of: 1000) == 600)
        window.extended()
        #expect(!window.extending)
        window.extend(of: 1000)
        #expect(window.start(of: 1000) == 400)
    }

    @Test func theWindowStopsAtTheFirstRow() {
        var window = Window()
        window.hold(of: 250)
        window.extend(of: 250)
        #expect(window.start(of: 250) == 0)
        window.extended()
        window.extend(of: 250)
        #expect(window.start(of: 250) == 0)
        #expect(!window.extending)
    }

    @Test func aTranscriptThatFitsTheWindowNeverExtends() {
        var window = Window()
        window.extend(of: 80)
        #expect(window.start(of: 80) == 0)
        #expect(!window.extending)
    }

    @Test func followingAgainReturnsToTheNewestRows() {
        var window = Window()
        window.hold(of: 1000)
        window.extend(of: 1000)
        window.release()
        #expect(window.start(of: 1200) == 1000)
        #expect(!window.extending)
    }

    @Test func theStartStaysWithinTheRows() {
        var window = Window()
        window.hold(of: 1000)
        #expect(window.start(of: 300) == 100)
        #expect(window.start(of: 100) == 0)
    }
}
