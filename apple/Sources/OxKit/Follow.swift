// Follow decides whether the transcript keeps to its bottom. While following,
// the view scrolls to its bottom whenever a change leaves it off it. A scroll
// that ends at the bottom follows. A scroll that ends above it, or a scroll
// toward the top that reaches no scroll phase, takes the view away, and an
// opened disclosure that pushes the bottom out of view holds it; either way
// the view stays still until the bottom is in view again.
public struct Follow: Sendable, Equatable {
    // Place is where the view rests: gap points above its bottom, negative
    // past the bottom or for content that fits the view, and top points below
    // its top, over content height points tall.
    public struct Place: Sendable, Equatable {
        public var gap: Double
        public var top: Double
        public var height: Double

        public init(gap: Double, top: Double, height: Double) {
            self.gap = gap
            self.top = top
            self.height = height
        }

        // overflow is how far the content extends past the view. A scroll
        // leaves it as it is.
        var overflow: Double { gap + top }

        // upperHalf is whether the view shows the upper half of its content.
        public var upperHalf: Bool { top < height / 2 }

        // off is whether the view rests off its bottom: above it, or past
        // the end of content that extends past the view.
        var off: Bool { gap > 0.5 || (gap < -0.5 && top > 0.5) }
    }

    public enum State: Sendable, Equatable {
        // following keeps the view at its bottom.
        case following
        // displaced is following after one move toward the top that no
        // scroll phase explains. It is the first frame of an animated scroll
        // to the bottom, which reports where the scroll starts, or of a
        // scroll to the top such as the iPhone status-bar tap. The next move
        // tells which.
        case displaced
        // scrolling is the user moving the view.
        case scrolling
        // held rests where a disclosure opened, with the bottom out of view.
        case held
        // away rests above the bottom, where a scroll left the view.
        case away
    }

    public private(set) var state = State.following

    public init() {}

    // holdsBottom is whether the view keeps to its bottom.
    public var holdsBottom: Bool { state == .following }

    // rests is whether the view stays still above its bottom, and offers the
    // way back.
    public var rests: Bool { state == .held || state == .away }

    // began records the user starting a scroll. Scrolled up, the view stays
    // away, so the way back stays in reach.
    public mutating func began() {
        if state == .following || state == .displaced { state = .scrolling }
    }

    // ended records a scroll ending gap points above the bottom, and returns
    // whether the view scrolls to the bottom. A negative gap is past the
    // bottom, or content that fits the view.
    public mutating func ended(gap: Double) -> Bool {
        if Self.atBottom(gap) {
            state = .following
            return true
        }
        state = .away
        return false
    }

    // moved records the view moving from old to new as its content, its
    // size, or its offset changed, and returns whether the view scrolls to
    // its bottom. Following, any move that leaves the view off its bottom
    // scrolls it there, except a scroll toward the top, which displaces it,
    // or takes it away on arriving at the top. Displaced, a second scroll
    // toward the top takes the view away, and the bottom coming into view or
    // a scroll toward it follows again; a change of the content or of the
    // view's size waits for the scroll in progress. Held, the bottom coming
    // into view follows again. Away, a scroll toward the bottom or a change
    // of the content that brings the bottom into view follows again; a change
    // of the view's size does not. None of Ox's own scrolls goes toward the top.
    // A covered view moves toward the top as its insets change, and no scroll
    // of the user's does that.
    public mutating func moved(from old: Place, to new: Place, covered: Bool = false) -> Bool {
        let scrolled = !covered && abs(new.overflow - old.overflow) < 0.5
        let up = scrolled && new.top < old.top
        switch state {
        case .following:
            guard up else { return new.off }
            if !Self.atBottom(new.gap) { state = new.top <= 1 ? .away : .displaced }
            return false
        case .displaced:
            if up && !Self.atBottom(new.gap) {
                state = .away
                return false
            }
            guard Self.atBottom(new.gap) || (scrolled && new.top > old.top) else { return false }
            state = .following
            return new.off
        case .held:
            if Self.atBottom(new.gap) { state = .following }
            return false
        case .away:
            if Self.atBottom(new.gap) && (new.top > old.top || new.height != old.height) { state = .following }
            return false
        case .scrolling:
            return false
        }
    }

    // opened holds the view still for a disclosure's growth. Growth that
    // leaves the bottom in view follows again through moved.
    public mutating func opened() {
        if state == .following || state == .displaced { state = .held }
    }

    // sought records a scroll to a row above the bottom, which the view rests
    // at.
    public mutating func sought() {
        state = .away
    }

    // keyboardShown records the iPhone keyboard rising, and returns whether
    // the view scrolls to its bottom. As the keyboard rises, the view moves
    // back toward the top by the keyboard's height, which displaces it with
    // no second move to follow, so a view that followed follows again.
    public mutating func keyboardShown() -> Bool {
        guard state == .following || state == .displaced else { return false }
        state = .following
        return true
    }

    // returned follows again, as the view scrolls to the bottom.
    public mutating func returned() {
        state = .following
    }

    private static func atBottom(_ gap: Double) -> Bool { gap <= 8 }
}
