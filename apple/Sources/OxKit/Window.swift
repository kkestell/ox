// Window is the run of a transcript's newest rows the view lays out. The view
// lays out every row in it, so its content has its exact height. While the
// view follows its bottom, the window is the newest step rows. Away from the
// bottom its first row holds, so rows that arrive below move nothing, and
// each scroll that ends in the upper half of the window's rows extends it
// step rows earlier.
public struct Window: Sendable, Equatable {
    public static let step = 200

    // held is the first row laid out while the view rests above its bottom.
    private var held: Int?
    // extending is whether rows have joined the window's top and the view has
    // not laid them out yet. Once it has, it scrolls by the height they add,
    // so the rows in view stay where they are.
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

    // extend records a scroll ending in the upper half of the window's rows,
    // away from the bottom, with count rows.
    public mutating func extend(of count: Int) {
        let start = start(of: count)
        guard start > 0, !extending else { return }
        held = max(0, start - Self.step)
        extending = true
    }

    // extended records the view laying out the rows extend added.
    public mutating func extended() {
        extending = false
    }
}
