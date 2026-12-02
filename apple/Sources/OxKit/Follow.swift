// Follow decides whether the transcript keeps to its bottom. It follows from
// load, and stops when the user scrolls away from the bottom or opens a
// disclosure. It follows again once the view is at its bottom.
//
// The lazy stack estimates the height of rows it has not measured, so the
// content's end moves as rows are measured, and the view can be left past it.
// While following, every change that leaves the view off its bottom, on
// either side, scrolls it back.
public struct Follow: Sendable, Equatable {
    // Extent is the part of a scroll geometry the rule reads.
    public struct Extent: Sendable, Equatable {
        public var visibleMaxY: Double
        public var height: Double
        // bottomInset is the content inset below the content, such as the
        // composer's. The visible rect reaches into it at the bottom.
        public var bottomInset: Double

        public init(visibleMaxY: Double, height: Double, bottomInset: Double) {
            self.visibleMaxY = visibleMaxY
            self.height = height
            self.bottomInset = bottomInset
        }

        // gap is how far the content's end lies below the visible bottom. It
        // is negative when the view is past the end.
        var gap: Double { height + bottomInset - visibleMaxY }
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
    // scrolling is whether the user is scrolling. The view moves only under
    // the user's hand until the scroll ends.
    private var scrolling = false

    public init() {}

    // changed returns whether the view scrolls to its bottom after a change
    // the user did not make.
    public mutating func changed(from old: Extent, to new: Extent) -> Bool {
        if scrolling { return false }
        switch state {
        case .following:
            return new.height != old.height || abs(new.gap) > 1
        case .opening:
            state = abs(new.gap) <= 1 ? .following : .away
            return false
        case .away:
            // Content that shrinks under the view brings the bottom to it.
            guard new.gap <= 1 else { return false }
            state = .following
            return new.gap < -1
        }
    }

    // userScrolled records the user starting or ending a scroll, and returns
    // whether the view scrolls to its bottom. A scroll that ends at the bottom
    // follows, and one that ends above it holds still.
    public mutating func userScrolled(_ active: Bool, at extent: Extent) -> Bool {
        scrolling = active
        if active { return false }
        if extent.gap > 8 {
            state = .away
            return false
        }
        state = .following
        return true
    }

    // opened holds the view still for the disclosure's growth.
    public mutating func opened() {
        if state == .following { state = .opening }
    }
}
