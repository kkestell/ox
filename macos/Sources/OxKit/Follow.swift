// Follow decides whether the transcript keeps to its bottom. It follows from
// load, and stops when the user scrolls up from the bottom or opens a
// disclosure. It follows again once the view is at its bottom.
public struct Follow: Sendable, Equatable {
    // Extent is the part of a scroll geometry the rule reads.
    public struct Extent: Sendable, Equatable {
        public var visibleMaxY: Double
        public var height: Double

        public init(visibleMaxY: Double, height: Double) {
            self.visibleMaxY = visibleMaxY
            self.height = height
        }
    }

    public enum State: Sendable, Equatable {
        // following keeps the view at its bottom as the content changes.
        case following
        // opening is at the bottom with a disclosure just opened. The next
        // change holds still and takes the state from the geometry.
        case opening
        // away is scrolled up from the bottom.
        case away
    }

    public private(set) var state = State.following

    public init() {}

    // changed returns whether the view scrolls to its bottom. Content that
    // grows or is measured below a view that still shows the old bottom keeps
    // the view there. A scroll up in the same update moves the visible rect
    // off the old bottom, and the view stays where the user put it.
    public mutating func changed(from old: Extent, to new: Extent) -> Bool {
        if state == .following, new.height != old.height, new.visibleMaxY >= old.height - 8 {
            return true
        }
        state = new.visibleMaxY >= new.height - 8 ? .following : .away
        return false
    }

    // opened holds the view still for the disclosure's growth.
    public mutating func opened() {
        if state == .following { state = .opening }
    }
}
