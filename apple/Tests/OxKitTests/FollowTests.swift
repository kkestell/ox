import Testing
@testable import OxKit

private func extent(
    _ visibleMaxY: Double, _ height: Double, inset: Double = 0, top: Double = 0, visible: Double = 300
) -> Follow.Extent {
    Follow.Extent(visibleMaxY: visibleMaxY, visibleHeight: visible, height: height, topInset: top, bottomInset: inset)
}

// away returns a Follow the user has scrolled up from the bottom.
private func away() -> Follow {
    var follow = Follow()
    _ = follow.userScrolled(true, at: extent(1000, 1000))
    _ = follow.userScrolled(false, at: extent(600, 1000))
    return follow
}

@Suite struct FollowTests {
    @Test func growthAtTheBottomScrolls() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(1000, 1000), to: extent(1000, 1200))
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    @Test func shrinkAtTheBottomScrolls() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(5000, 5000), to: extent(5000, 3000))
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    @Test func pastTheEndWhileFollowingScrolls() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(3000, 2000), to: extent(3000, 2000))
        #expect(scrolls)
    }

    @Test func theBottomInsetIsTheBottom() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(2158, 2000, inset: 158), to: extent(2158, 2000, inset: 158))
        #expect(!scrolls)
    }

    // An empty transcript under a navigation bar and the composer rests at
    // its top. Scrolling it to its end would move it off its rest, and the
    // view would scroll back, without end.
    @Test func contentThatFitsHoldsStill() {
        var follow = Follow()
        let rest = extent(758, 40, inset: 170, top: 116, visible: 874)
        let pulled = extent(642, 40, inset: 170, top: 116, visible: 874)
        let still = follow.changed(from: rest, to: rest)
        #expect(!still)
        let back = follow.changed(from: rest, to: pulled)
        #expect(!back)
        let grows = follow.changed(from: rest, to: extent(758, 300, inset: 170, top: 116, visible: 874))
        #expect(!grows)
        #expect(follow.state == .following)
    }

    @Test func contentOutgrowingTheViewScrolls() {
        var follow = Follow()
        let scrolls = follow.changed(
            from: extent(758, 40, inset: 170, top: 116, visible: 874),
            to: extent(758, 900, inset: 170, top: 116, visible: 874))
        #expect(scrolls)
    }

    @Test func openingInContentThatFitsFollows() {
        var follow = Follow()
        follow.opened()
        let scrolls = follow.changed(
            from: extent(758, 40, inset: 170, top: 116, visible: 874),
            to: extent(758, 200, inset: 170, top: 116, visible: 874))
        #expect(!scrolls)
        #expect(follow.state == .following)
    }

    @Test func changesDuringAUserScrollHoldStill() {
        var follow = Follow()
        _ = follow.userScrolled(true, at: extent(1000, 1000))
        let scrolls = follow.changed(from: extent(1000, 1000), to: extent(700, 1200))
        #expect(!scrolls)
    }

    @Test func aUserScrollEndingAboveTheBottomStopsFollowing() {
        let follow = away()
        #expect(follow.state == .away)
    }

    @Test func aUserScrollEndingAtTheBottomFollows() {
        var follow = away()
        _ = follow.userScrolled(true, at: extent(600, 1000))
        let scrolls = follow.userScrolled(false, at: extent(996, 1000))
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    @Test func openingHoldsStillUntilTheBottom() {
        var follow = Follow()
        follow.opened()
        let grows = follow.changed(from: extent(1000, 1000), to: extent(1000, 1600))
        #expect(!grows)
        #expect(follow.state == .away)
        let reaches = follow.changed(from: extent(1000, 1600), to: extent(1600, 1600))
        #expect(!reaches)
        #expect(follow.state == .following)
    }

    @Test func openingWithoutGrowthHoldsTheNextGrowth() {
        var follow = Follow()
        follow.opened()
        #expect(follow.state != .away)
        let scrolls = follow.changed(from: extent(1000, 1000), to: extent(1000, 1100))
        #expect(!scrolls)
        #expect(follow.state == .away)
    }

    @Test func openingWhileAwayStaysAway() {
        var follow = away()
        follow.opened()
        #expect(follow.state == .away)
    }

    @Test func returningFollowsTheNextGrowth() {
        var opening = Follow()
        opening.opened()
        for var follow in [away(), opening] {
            follow.returned()
            #expect(follow.state == .following)
            let scrolls = follow.changed(from: extent(1000, 1000), to: extent(1000, 1200))
            #expect(scrolls)
        }
    }

    @Test func growthBelowWhileAwayHoldsStill() {
        var follow = away()
        let scrolls = follow.changed(from: extent(600, 1000), to: extent(600, 1400))
        #expect(!scrolls)
        #expect(follow.state == .away)
    }

    @Test func shrinkingPastTheViewWhileAwayScrolls() {
        var follow = away()
        let scrolls = follow.changed(from: extent(600, 1000), to: extent(600, 400))
        #expect(scrolls)
        #expect(follow.state == .following)
    }
}
