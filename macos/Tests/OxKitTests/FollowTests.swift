import Testing
@testable import OxKit

private func extent(_ visibleMaxY: Double, _ height: Double) -> Follow.Extent {
    Follow.Extent(visibleMaxY: visibleMaxY, height: height)
}

@Suite struct FollowTests {
    @Test func growthAtTheBottomScrolls() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(1000, 1000), to: extent(1000, 1200))
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    @Test func growthWithAScrollUpHoldsStill() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(1000, 1000), to: extent(700, 1200))
        #expect(!scrolls)
        #expect(follow.state == .away)
    }

    @Test func shrinkAtTheBottomScrolls() {
        var follow = Follow()
        let scrolls = follow.changed(from: extent(5000, 5000), to: extent(5000, 3000))
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    @Test func openingHoldsStillUntilTheBottom() {
        var follow = Follow()
        follow.opened()
        let grows = follow.changed(from: extent(1000, 1000), to: extent(1000, 1600))
        #expect(!grows)
        #expect(follow.state == .away)
        let jumps = follow.changed(from: extent(1000, 1600), to: extent(1600, 1600))
        #expect(!jumps)
        #expect(follow.state == .following)
    }

    @Test func openingWithoutGrowthHoldsTheNextGrowth() {
        var follow = Follow()
        follow.opened()
        #expect(follow.state != .away)
        let grows = follow.changed(from: extent(1000, 1000), to: extent(1000, 1100))
        #expect(!grows)
        #expect(follow.state == .away)
    }

    @Test func openingWhileAwayStaysAway() {
        var follow = Follow()
        _ = follow.changed(from: extent(1000, 1000), to: extent(600, 1000))
        follow.opened()
        #expect(follow.state == .away)
    }

    @Test func growthBelowWhileAwayHoldsStill() {
        var follow = Follow()
        _ = follow.changed(from: extent(1000, 1000), to: extent(600, 1000))
        let scrolls = follow.changed(from: extent(600, 1000), to: extent(600, 1400))
        #expect(!scrolls)
        #expect(follow.state == .away)
    }
}
