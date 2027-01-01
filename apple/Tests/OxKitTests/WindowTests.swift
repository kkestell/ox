import Testing
@testable import OxKit

// upper and lower are where scrolls end: in the upper and the lower half of
// the content. grown is upper once the view lays out the rows an extension
// adds above it, in a frame whose offset has moved too.
private let upper = Follow.Place(gap: 3000, top: 1000, height: 4700)
private let lower = Follow.Place(gap: 700, top: 3300, height: 4700)
private let grown = Follow.Place(gap: 7800, top: 1200, height: 9700)

@Suite struct WindowTests {
    @Test func followingLaysOutTheNewestRows() {
        let window = Window(minimum: Window.step)
        #expect(window.start(of: 0) == 0)
        #expect(window.start(of: Window.step) == 0)
        #expect(window.start(of: Window.step + 50) == 50)
    }

    @Test func aSmallWindowExpandsUntilItHasRoomToScroll() {
        var window = Window(minimum: 12)
        #expect(window.start(of: 100) == 88)
        window.fit(height: 400, viewport: 600, of: 100)
        #expect(window.start(of: 100) == 76)
        window.fit(height: 1000, viewport: 600, of: 100)
        #expect(window.start(of: 100) == 76)
        window.hold(of: 100)
        window.fit(height: 400, viewport: 600, of: 100)
        #expect(window.start(of: 100) == 76)
        window.ended(at: upper, of: 100)
        #expect(window.start(of: 100) == 0)
        window.release(of: 100)
        #expect(window.start(of: 100) == 76)
    }

    @Test func aRevealedRowIsLaidOutWithSomeBeforeItUntilTheViewFollows() {
        var window = Window(minimum: 12)
        window.reveal(500, of: 1000)
        window.hold(of: 1000)
        #expect(window.start(of: 1001) == 488)
        window.reveal(995, of: 1001)
        #expect(window.start(of: 1001) == 488)
        window.release(of: 1001)
        #expect(window.start(of: 1001) == 989)
    }

    @Test func anUnderfilledWindowKeepsItsFirstRowUntilItHasRoomToScroll() {
        for minimum in [12, Window.step] {
            var window = Window(minimum: minimum)
            window.fit(height: 400, viewport: 600, of: minimum - 1)
            #expect(window.start(of: minimum) == 0)
            // An equal-height replacement would not report new geometry.
            #expect(window.start(of: minimum + 1) == 0)
            // Even a batch that crosses the former capacity keeps the row.
            let count = minimum + 1000
            #expect(window.start(of: count) == 0)
            window.fit(height: 1000, viewport: 600, of: count)
            #expect(window.start(of: count + 1) == 1)
        }
    }

    @Test func anEnlargedUnderfilledWindowKeepsEarlierRowsAsMoreArrive() {
        var window = Window(minimum: 12)
        window.fit(height: 400, viewport: 600, of: 100)
        #expect(window.start(of: 100) == 76)
        #expect(window.start(of: 101) == 76)
        window.fit(height: 800, viewport: 600, of: 101)
        #expect(window.start(of: 101) == 64)
        window.fit(height: 1100, viewport: 600, of: 101)
        #expect(window.start(of: 102) == 65)
    }

    @Test func releasingAnUnderfilledWindowKeepsItsCapacityNotItsHeldHistory() {
        var window = Window(minimum: 12)
        window.fit(height: 400, viewport: 600, of: 1000)
        #expect(window.start(of: 1000) == 976)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        #expect(window.start(of: 1500) == 776)
        window.fit(height: 10000, viewport: 600, of: 1500)
        window.release(of: 1500)
        #expect(window.start(of: 1500) == 1476)
        #expect(!window.extending)
        #expect(window.start(of: 1501) == 1476)
        window.fit(height: 1000, viewport: 600, of: 1501)
        #expect(window.start(of: 1502) == 1477)
    }

    @Test func followingTheWindowMovesWithNewRows() {
        let window = Window(minimum: Window.step)
        #expect(window.start(of: 1000) == 1000 - Window.step)
        #expect(window.start(of: 1001) == 1001 - Window.step)
    }

    @Test func awayTheFirstRowHoldsAsRowsArrive() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        #expect(window.start(of: 1000) == 800)
        #expect(window.start(of: 1500) == 800)
    }

    @Test func holdingAgainKeepsTheFirstRow() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.hold(of: 1500)
        #expect(window.start(of: 1500) == 800)
    }

    @Test func extendingAddsEarlierRows() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        #expect(window.start(of: 1000) == 600)
        #expect(window.extending)
    }

    // A scroll can end before the view has recorded leaving its bottom.
    @Test func extendingHoldsAWindowThatFollowed() {
        var window = Window(minimum: Window.step)
        window.ended(at: upper, of: 1000)
        #expect(window.start(of: 1000) == 600)
        #expect(window.start(of: 1500) == 600)
    }

    @Test func theWindowExtendsOnceUntilItsRowsAreLaidOut() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        window.ended(at: upper, of: 1000)
        #expect(window.start(of: 1000) == 600)
        _ = window.laidOut(from: upper, to: grown)
        #expect(!window.extending)
        window.ended(at: upper, of: 1000)
        #expect(window.start(of: 1000) == 400)
    }

    @Test func theWindowStopsAtTheFirstRow() {
        var window = Window(minimum: Window.step)
        window.hold(of: 250)
        window.ended(at: upper, of: 250)
        #expect(window.start(of: 250) == 0)
        _ = window.laidOut(from: upper, to: grown)
        window.ended(at: upper, of: 250)
        #expect(window.start(of: 250) == 0)
        #expect(!window.extending)
    }

    @Test func aTranscriptThatFitsTheWindowNeverExtends() {
        var window = Window(minimum: Window.step)
        window.ended(at: upper, of: 80)
        #expect(window.start(of: 80) == 0)
        #expect(!window.extending)
    }

    @Test func followingAgainReturnsToTheNewestRows() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        window.release(of: 1200)
        #expect(window.start(of: 1200) == 1000)
        #expect(!window.extending)
    }

    @Test func theStartStaysWithinTheRows() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        #expect(window.start(of: 300) == 100)
        #expect(window.start(of: 100) == 0)
    }

    @Test func aScrollEndingInTheLowerHalfLoadsNothing() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: lower, of: 1000)
        #expect(window.start(of: 1000) == 800)
        #expect(!window.extending)
    }

    @Test func layingOutEarlierRowsKeepsTheRowsInViewInPlace() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        #expect(window.laidOut(from: upper, to: grown) == 6200)
        #expect(!window.extending)
    }

    @Test func rowsPutBeforeTheFirstLeaveTheRowsLaidOutAlone() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.prepended(100)
        #expect(window.start(of: 1100) == 900)
        #expect(!window.extending)
    }

    @Test func aWindowAtTheFirstRowExtendsIntoRowsPutBeforeIt() {
        for (rows, start) in [(80, 0), (300, 100)] {
            var window = Window(minimum: Window.step)
            window.hold(of: 150)
            window.prepended(rows)
            #expect(window.start(of: 150 + rows) == start)
            #expect(window.laidOut(from: upper, to: grown) == 6200)
        }
    }

    @Test func aFollowingWindowKeepsTheNewestRowsAsRowsArePutBeforeThem() {
        var window = Window(minimum: Window.step)
        window.prepended(100)
        #expect(window.start(of: 400) == 200)
    }

    @Test func growthAfterTheEarlierRowsAreLaidOutMovesNothing() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        _ = window.laidOut(from: upper, to: grown)
        let more = Follow.Place(gap: 8200, top: 6200, height: 9900)
        #expect(window.laidOut(from: grown, to: more) == nil)
    }

    @Test func aLayoutWithTheSameHeightWaitsForTheEarlierRows() {
        var window = Window(minimum: Window.step)
        window.hold(of: 1000)
        window.ended(at: upper, of: 1000)
        let moved = Follow.Place(gap: 3100, top: 900, height: 4700)
        #expect(window.laidOut(from: upper, to: moved) == nil)
        #expect(window.extending)
    }

    @Test func aHeightChangeWhileNotExtendingMovesNothing() {
        var window = Window(minimum: Window.step)
        #expect(window.laidOut(from: upper, to: grown) == nil)
        #expect(!window.extending)
    }
}
