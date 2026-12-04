// Follow decides whether the transcript keeps to its bottom. It follows from
// load, and stops when the user scrolls away from the bottom or opens a
// disclosure. It follows again once the view is at its bottom, and when the
// user sends a prompt or answers an approval, which returns the view there.
//
// The lazy stack estimates the height of rows it has not measured, so the
// content's end moves as rows are measured, and the view can be left past it.
// While following, every change that leaves the view off its bottom, on
// either side, scrolls it back. Content that fits the view rests at its top,
// which is its bottom too, so it never scrolls.
public struct Follow: Sendable, Equatable {
    // Extent is the part of a scroll geometry the rule reads.
    public struct Extent: Sendable, Equatable {
        public var visibleMaxY: Double
        public var visibleHeight: Double
        public var height: Double
        // topInset and bottomInset are the content insets above and below
        // the content, such as the navigation bar's and the composer's. The
        // visible rect reaches into them.
        public var topInset: Double
        public var bottomInset: Double

        public init(visibleMaxY: Double, visibleHeight: Double, height: Double, topInset: Double, bottomInset: Double) {
            self.visibleMaxY = visibleMaxY
            self.visibleHeight = visibleHeight
            self.height = height
            self.topInset = topInset
            self.bottomInset = bottomInset
        }

        // fits is whether the content and its insets fit in the view, which
        // then rests at its top and has nowhere to scroll.
        var fits: Bool { topInset + height + bottomInset <= visibleHeight }

        // gap is how far the bottom lies below the visible bottom: the
        // content's end, or the view's bottom at rest when the content fits.
        // It is negative when the view is past the bottom.
        var gap: Double { max(height + bottomInset, visibleHeight - topInset) - visibleMaxY }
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
            if new.fits { return false }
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

    // returned follows again, as the view scrolls back to its bottom.
    public mutating func returned() {
        state = .following
    }
}
