import Testing
@testable import OxKit

// away returns a Follow the user has scrolled up from the bottom.
private func away() -> Follow {
    var follow = Follow()
    follow.began()
    _ = follow.ended(gap: 200)
    return follow
}

// displaced returns a Follow moved once toward the top with no scroll phase.
private func displaced() -> Follow {
    var follow = Follow()
    _ = follow.moved(from: at(2000), to: at(1700))
    return follow
}

// at is the place top points below the top of content that extends overflow
// points past a view with room points for it.
private func at(_ top: Double, of overflow: Double = 2000, room: Double = 700) -> Follow.Place {
    Follow.Place(gap: overflow - top, top: top, height: overflow + room)
}

// fitting is the place of content that ends spare points above the bottom of
// a view with 700 points for it.
private func fitting(_ spare: Double) -> Follow.Place { Follow.Place(gap: -spare, top: 0, height: 700 - spare) }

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

    @Test func theKeyboardReturnsAFollowingViewToTheBottom() {
        var following = Follow()
        let fromFollowing = following.keyboardShown()
        #expect(fromFollowing)
        var displaced = displaced()
        let fromDisplaced = displaced.keyboardShown()
        #expect(fromDisplaced)
        #expect(displaced.state == .following)
        var away = away()
        let fromAway = away.keyboardShown()
        #expect(!fromAway)
        #expect(away.state == .away)
    }

    @Test func contentThatOutgrowsTheViewScrollsToTheBottom() {
        var follow = Follow()
        let first = follow.moved(from: fitting(54), to: fitting(24))
        #expect(!first)
        let second = follow.moved(from: fitting(24), to: at(0, of: 7))
        #expect(second)
        #expect(follow.state == .following)
    }

    @Test func contentGrowingBelowTheBottomScrollsToTheBottom() {
        var follow = Follow()
        let first = follow.moved(from: at(2000), to: at(2000, of: 2030))
        #expect(first)
        let second = follow.moved(from: at(2000, of: 2030), to: at(2030, of: 2030))
        #expect(!second)
        #expect(follow.state == .following)
    }

    // The keyboard takes room from the view and leaves its offset.
    @Test func aViewThatShrinksScrollsToTheBottom() {
        var follow = Follow()
        let first = follow.moved(from: at(2000), to: at(2000, of: 2294, room: 406))
        #expect(first)
        #expect(follow.state == .following)
    }

    // The keyboard leaves, or rows reflow shorter in a wider view.
    @Test func aViewLeftPastTheEndScrollsToTheBottom() {
        var follow = Follow()
        let first = follow.moved(from: at(2294, of: 2294, room: 406), to: at(2294, of: 2000))
        #expect(first)
        let second = follow.moved(from: at(2294, of: 2000), to: at(2000))
        #expect(!second)
        #expect(follow.state == .following)
    }

    @Test func contentThatFitsTheViewAgainKeepsFollowing() {
        var follow = Follow()
        let first = follow.moved(from: at(100, of: 100), to: fitting(200))
        #expect(!first)
        #expect(follow.state == .following)
    }

    @Test func aScrollTowardTheBottomThatStopsShortScrollsOn() {
        var follow = Follow()
        let first = follow.moved(from: at(1000), to: at(1500))
        #expect(first)
        #expect(follow.state == .following)
    }

    @Test func aMoveTowardTheTopDisplaces() {
        var follow = Follow()
        let first = follow.moved(from: at(2000), to: at(1700))
        #expect(!first)
        #expect(follow.state == .displaced)
        #expect(!follow.holdsBottom)
    }

    @Test func aCoveredViewMovedTowardTheTopScrollsToTheBottom() {
        var follow = Follow()
        let returns = follow.moved(from: at(2000), to: at(1916), covered: true)
        #expect(returns)
        #expect(follow.state == .following)
    }

    @Test func aMoveTowardTheTopThatKeepsTheBottomInViewKeepsFollowing() {
        var follow = Follow()
        let first = follow.moved(from: at(2000), to: at(1996))
        #expect(!first)
        #expect(follow.state == .following)
    }

    // An animated scroll to the bottom reports its start, then its end.
    @Test func anAnimatedScrollToTheBottomKeepsFollowing() {
        var follow = displaced()
        let first = follow.moved(from: at(1700), to: at(2000))
        #expect(!first)
        #expect(follow.state == .following)
    }

    @Test func anAnimatedScrollThatEndsAboveGrownContentScrollsOn() {
        var follow = displaced()
        let first = follow.moved(from: at(1700), to: at(1700, of: 2030))
        #expect(!first)
        #expect(follow.state == .displaced)
        let second = follow.moved(from: at(1700, of: 2030), to: at(2000, of: 2030))
        #expect(second)
        #expect(follow.state == .following)
    }

    // The iPhone status-bar tap scrolls to the top with no scroll phase,
    // frame by frame.
    @Test func aSecondMoveTowardTheTopGoesAway() {
        var follow = displaced()
        let first = follow.moved(from: at(1700), to: at(1300))
        #expect(!first)
        #expect(follow.state == .away)
    }

    @Test func contentArrivingDuringAScrollToTheTopLeavesItAlone() {
        var follow = displaced()
        let first = follow.moved(from: at(1700), to: at(1700, of: 2030))
        #expect(!first)
        let second = follow.moved(from: at(1700, of: 2030), to: at(1300, of: 2030))
        #expect(!second)
        #expect(follow.state == .away)
    }

    @Test func aJumpToTheTopWhileFollowingGoesAway() {
        var follow = Follow()
        let first = follow.moved(from: at(2000), to: at(0))
        #expect(!first)
        #expect(follow.state == .away)
        #expect(!follow.holdsBottom)
    }

    @Test func aUsersScrollTakesOverADisplacedView() {
        var follow = displaced()
        follow.began()
        #expect(follow.state == .scrolling)
    }

    @Test func movingDuringTheUsersScrollIsLeftToItsEnd() {
        var follow = Follow()
        follow.began()
        let first = follow.moved(from: at(1000), to: at(0))
        #expect(!first)
        let second = follow.moved(from: at(0), to: at(0, of: 2030))
        #expect(!second)
        #expect(follow.state == .scrolling)
    }

    @Test func awayContentGrowingBelowMovesNothing() {
        var follow = away()
        let first = follow.moved(from: at(1000), to: at(1000, of: 2030))
        #expect(!first)
        #expect(follow.state == .away)
    }

    @Test func awayTheBottomComingIntoViewFollows() {
        var follow = away()
        let first = follow.moved(from: at(1000), to: at(1996))
        #expect(!first)
        #expect(follow.state == .following)
    }

    // Away, the composer shrinks, which uncovers the bottom of a view that
    // rests just above it, and the view then settles on it.
    @Test func awayAViewThatGrowsOverTheBottomStaysAway() {
        var follow = away()
        let first = follow.moved(from: at(1974), to: at(1974, of: 1973, room: 727))
        #expect(!first)
        let second = follow.moved(from: at(1974, of: 1973, room: 727), to: at(1973, of: 1973, room: 727))
        #expect(!second)
        #expect(follow.state == .away)
    }

    @Test func awayContentThatShrinksToTheBottomFollows() {
        var follow = away()
        let first = follow.moved(from: at(1974), to: at(1974, of: 1974))
        #expect(!first)
        #expect(follow.state == .following)
    }

    @Test func openingWhileFollowingHolds() {
        for var follow in [Follow(), displaced()] {
            follow.opened()
            #expect(follow.state == .held)
            #expect(follow.rests)
            #expect(!follow.holdsBottom)
        }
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
        let first = follow.moved(from: fitting(450), to: fitting(300))
        #expect(!first)
        #expect(follow.state == .following)
    }

    @Test func anOpeningThatPushesTheBottomOutOfViewHolds() {
        var follow = Follow()
        follow.opened()
        let first = follow.moved(from: at(2000), to: at(2000, of: 2026))
        #expect(!first)
        #expect(follow.state == .held)
    }

    // The disclosure closes, and its height leaves the content.
    @Test func heldTheBottomComingIntoViewFollows() {
        var follow = Follow()
        follow.opened()
        _ = follow.moved(from: at(2000), to: at(2000, of: 2026))
        let first = follow.moved(from: at(2000, of: 2026), to: at(2000))
        #expect(!first)
        #expect(follow.state == .following)
    }

    @Test func aScrollFromAHeldViewEndsAsAnyOther() {
        var follow = Follow()
        follow.opened()
        follow.began()
        #expect(follow.state == .held)
        let scrolls = follow.ended(gap: 200)
        #expect(!scrolls)
        #expect(follow.state == .away)
    }

    @Test func returningFollows() {
        var scrolling = Follow()
        scrolling.began()
        var held = Follow()
        held.opened()
        for var follow in [away(), scrolling, displaced(), held] {
            follow.returned()
            #expect(follow.state == .following)
            #expect(follow.holdsBottom)
        }
    }
}
