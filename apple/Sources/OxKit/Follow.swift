// Follow decides whether the transcript keeps to its bottom. While following,
// the view holds its bottom through size changes. A scroll that ends at the
// bottom follows. A scroll that ends above it, or an opened disclosure that
// pushes the bottom out of view, holds the view still until the bottom is in
// view again.
public struct Follow: Sendable, Equatable {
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

    // moved records the view resting gap points above the bottom after its
    // content, its size, or its offset changed. While away, the bottom coming
    // into view follows again. Following, the size-change anchor keeps the
    // bottom in view, and a frame taken mid-change is no reason to stop.
    public mutating func moved(gap: Double) {
        if state == .away && Self.atBottom(gap) { state = .following }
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
