// Follow decides whether the transcript keeps to its bottom. While following,
// the view holds its bottom through size changes. A scroll that ends at the
// bottom follows. A scroll that ends above it, a jump to the top, or an opened
// disclosure that pushes the bottom out of view, holds the view still until
// the bottom is in view again.
public struct Follow: Sendable, Equatable {
    // Place is where the view rests: gap points above its bottom, negative
    // past the bottom or for content that fits the view, and whether it is at
    // its top edge.
    public struct Place: Sendable, Equatable {
        public var gap: Double
        public var atTop: Bool

        public init(gap: Double, atTop: Bool) {
            self.gap = gap
            self.atTop = atTop
        }
    }

    public enum State: Sendable, Equatable {
        // following holds the bottom through size changes.
        case following
        // scrolling is the user moving the view.
        case scrolling
        // away rests above the bottom.
        case away
    }

    public private(set) var state = State.following

    public init() {}

    // holdsBottom is whether size changes keep the bottom in place.
    public var holdsBottom: Bool { state == .following }

    // began records the user starting a scroll. Scrolled up, the view stays
    // away, so the way back stays in reach.
    public mutating func began() {
        if state == .following { state = .scrolling }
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
    // size, or its offset changed. While away, the bottom coming into view
    // follows again. Following, the size-change anchor keeps the bottom in
    // view, and a frame taken mid-change is no reason to stop. Arriving at the
    // top with the bottom out of view is a jump there, such as the iPhone
    // status-bar tap, which reaches no scroll phase; none of Ox's own scrolls
    // goes to the top.
    public mutating func moved(from old: Place, to new: Place) {
        switch state {
        case .away where Self.atBottom(new.gap):
            state = .following
        case .following where new.atTop && !old.atTop && !Self.atBottom(new.gap):
            state = .away
        default:
            break
        }
    }

    // opened holds the view still for a disclosure's growth. Growth that
    // leaves the bottom in view follows again through moved.
    public mutating func opened() {
        if state == .following { state = .away }
    }

    // returned follows again, as the view scrolls to the bottom.
    public mutating func returned() {
        state = .following
    }

    private static func atBottom(_ gap: Double) -> Bool { gap <= 8 }
}
