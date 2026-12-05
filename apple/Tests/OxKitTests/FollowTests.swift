import Testing
@testable import OxKit

// away returns a Follow the user has scrolled up from the bottom.
private func away() -> Follow {
    var follow = Follow()
    follow.began()
    _ = follow.ended(gap: 200)
    return follow
}

// resting is a place gap points above the bottom, away from the top.
private func resting(_ gap: Double) -> Follow.Place { Follow.Place(gap: gap, atTop: false) }

// top is the top edge, gap points above the bottom.
private func top(_ gap: Double) -> Follow.Place { Follow.Place(gap: gap, atTop: true) }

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
        follow.moved(from: resting(150), to: resting(-300))
        #expect(follow.state == .following)
    }

    @Test func anOpeningThatPushesTheBottomOutOfViewStaysAway() {
        var follow = Follow()
        follow.opened()
        follow.moved(from: resting(-300), to: resting(150))
        #expect(follow.state == .away)
    }

    @Test func aFrameOffTheBottomWhileFollowingKeepsFollowing() {
        var follow = Follow()
        follow.moved(from: resting(0), to: resting(2000))
        #expect(follow.state == .following)
    }

    // The iPhone status-bar tap scrolls to the top with no scroll phase.
    @Test func aJumpToTheTopWhileFollowingGoesAway() {
        var follow = Follow()
        follow.moved(from: resting(0), to: top(2000))
        #expect(follow.state == .away)
        #expect(!follow.holdsBottom)
    }

    // Ox's own scroll back to the bottom starts from the top.
    @Test func leavingTheTopWhileFollowingKeepsFollowing() {
        var follow = away()
        follow.returned()
        follow.moved(from: top(2000), to: top(2000))
        follow.moved(from: top(2000), to: resting(1000))
        #expect(follow.state == .following)
    }

    @Test func reachingTheTopOfContentThatFitsKeepsFollowing() {
        var follow = Follow()
        follow.moved(from: resting(0), to: top(-300))
        #expect(follow.state == .following)
    }

    @Test func movingDuringTheUsersScrollIsLeftToItsEnd() {
        var follow = Follow()
        follow.began()
        follow.moved(from: resting(1000), to: top(2000))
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
