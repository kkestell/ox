import Testing
@testable import OxKit

// away returns a Follow the user has scrolled up from the bottom.
private func away() -> Follow {
    var follow = Follow()
    follow.began()
    _ = follow.ended(gap: 200)
    return follow
}

@Suite struct FollowTests {
    @Test func aScrollEndingNearTheBottomFollows() {
        var follow = Follow()
        follow.began()
        let scrolls = follow.ended(gap: 4)
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    // Content that fits the view, or a view past the end, ends with the
    // bottom above the visible bottom.
    @Test func aScrollEndingPastTheBottomFollows() {
        var follow = away()
        follow.began()
        let scrolls = follow.ended(gap: -300)
        #expect(scrolls)
        #expect(follow.state == .following)
    }

    @Test func aScrollEndingAboveTheBottomGoesAway() {
        var follow = Follow()
        follow.began()
        let scrolls = follow.ended(gap: 200)
        #expect(!scrolls)
        #expect(follow.state == .away)
        #expect(!follow.holdsBottom)
    }

    @Test func aScrollReleasesTheBottom() {
        var follow = Follow()
        #expect(follow.holdsBottom)
        follow.began()
        #expect(!follow.holdsBottom)
    }

    @Test func openingWhileFollowingGoesAway() {
        var follow = Follow()
        follow.opened()
        #expect(follow.state == .away)
    }

    @Test func openingWhileAwayStaysAway() {
        var follow = away()
        follow.opened()
        #expect(follow.state == .away)
    }

    @Test func scrollingWhileAwayStaysAway() {
        var follow = away()
        follow.began()
        #expect(follow.state == .away)
        #expect(!follow.holdsBottom)
    }

    // A disclosure opened in content that fits the view leaves the bottom
    // in view.
    @Test func anOpeningThatLeavesTheBottomInViewFollows() {
        var follow = Follow()
        follow.opened()
        follow.moved(gap: -300)
        #expect(follow.state == .following)
    }

    @Test func anOpeningThatPushesTheBottomOutOfViewStaysAway() {
        var follow = Follow()
        follow.opened()
        follow.moved(gap: 150)
        #expect(follow.state == .away)
    }

    @Test func aFrameOffTheBottomWhileFollowingKeepsFollowing() {
        var follow = Follow()
        follow.moved(gap: 2000)
        #expect(follow.state == .following)
    }

    @Test func movingDuringTheUsersScrollIsLeftToItsEnd() {
        var follow = Follow()
        follow.began()
        follow.moved(gap: 2000)
        #expect(follow.state == .scrolling)
    }

    @Test func returningFollows() {
        var scrolling = Follow()
        scrolling.began()
        for var follow in [away(), scrolling] {
            follow.returned()
            #expect(follow.state == .following)
            #expect(follow.holdsBottom)
        }
    }
}
