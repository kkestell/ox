// Window is the run of a transcript's newest rows the view lays out. The view
// lays out every row in it, so its content has its exact height. While the
// view follows its bottom, the window is the newest step rows. Away from the
// bottom its first row holds, so rows that arrive below move nothing, and
// ended(at:of:) extends it step rows earlier for each scroll that ends in the
// upper half of its rows. Once the view lays out those rows, laidOut(from:to:)
// gives the offset that keeps the rows in view in place.
public struct Window: Sendable, Equatable {
    public static let step = 200

    // held is the first row laid out while the view rests above its bottom.
    private var held: Int?
    // extending is whether rows have joined the window's top and the view has
    // not laid them out yet.
    public private(set) var extending = false

    public init() {}

    // start is the index of the first row laid out, of count rows.
    public func start(of count: Int) -> Int {
        min(held ?? .max, max(0, count - Self.step))
    }

    // hold records the view leaving its bottom with count rows.
    public mutating func hold(of count: Int) {
        if held == nil { held = start(of: count) }
    }

    // release records the view following its bottom again.
    public mutating func release() {
        held = nil
        extending = false
    }

    // ended records a scroll ending away from the bottom at place, with count
    // rows. One that ends in the upper half of the window's rows extends it
    // step rows earlier.
    public mutating func ended(at place: Follow.Place, of count: Int) {
        if place.upperHalf { extend(of: count) }
    }

    // laidOut records the view's content moving from old to new, and returns
    // the offset to scroll to when the change lays out the rows extend added:
    // the new offset moved down by the height they add, so the rows in view
    // stay in place.
    public mutating func laidOut(from old: Follow.Place, to new: Follow.Place) -> Double? {
        guard extending, new.height != old.height else { return nil }
        extending = false
        return new.top + new.height - old.height
    }

    private mutating func extend(of count: Int) {
        let start = start(of: count)
        guard start > 0, !extending else { return }
        held = max(0, start - Self.step)
        extending = true
    }
}
