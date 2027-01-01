// Window is the run of a transcript's newest rows the view lays out. The view
// lays out every row in it, so its content has its exact height. While the
// view follows its bottom, it keeps a small window that grows to fill the
// viewport and leave room to scroll. Away from the bottom its first row
// holds, so rows that arrive below move nothing. ended(at:of:) extends
// it earlier for each scroll that ends in the upper half of its rows. Once the view lays out those rows, laidOut(from:to:)
// gives the offset that keeps the rows in view in place.
public struct Window: Sendable, Equatable {
    public static let step = 200
    private let minimum: Int
    private enum Following: Sendable, Equatable {
        case sized(Int)
        // Keep the first row while filling, even across a batch of new rows.
        // Capacity is the count at the last fit, used to rebase on release.
        case filling(start: Int, capacity: Int)
    }
    private var following: Following

    // held is the first row laid out while the view rests above its bottom.
    private var held: Int?
    // extending is whether rows have joined the window's top and the view has
    // not laid them out yet.
    public private(set) var extending = false

    public init(minimum: Int) {
        self.minimum = minimum
        following = .sized(minimum)
    }

    // start is the index of the first row laid out, of count rows.
    public func start(of count: Int) -> Int {
        let start: Int
        switch following {
        case .sized(let capacity): start = max(0, count - capacity)
        case .filling(let first, let capacity): start = min(first, max(0, count - capacity))
        }
        return min(held ?? .max, start)
    }

    // fit keeps earlier rows reachable even on a tall display or in a run
    // of short rows. Reserve at least half a viewport above the bottom.
    public mutating func fit(height: Double, viewport: Double, of count: Int) {
        guard held == nil, viewport > 0 else { return }
        let start = start(of: count)
        if height < 1.5 * viewport {
            // Evicting a short row as another arrives can leave the content
            // height unchanged, so there would be no new fit callback.
            let first = max(0, start - minimum)
            following = .filling(start: first, capacity: max(minimum, count - first))
        } else if case .filling = following {
            following = .sized(max(minimum, count - start))
        }
    }

    // hold records the view leaving its bottom with count rows.
    public mutating func hold(of count: Int) {
        if held == nil { held = start(of: count) }
    }

    // reveal records the view leaving its bottom for the row at index, of count
    // rows, and lays that row out with some before it.
    public mutating func reveal(_ index: Int, of count: Int) {
        held = min(start(of: count), max(0, index - minimum))
        extending = false
    }

    // release records the view following its bottom again.
    public mutating func release(of count: Int) {
        if case .filling(_, let capacity) = following {
            following = .filling(start: max(0, count - capacity), capacity: capacity)
        }
        held = nil
        extending = false
    }

    // ended records a scroll ending away from the bottom at place, with count
    // rows. One that ends in the upper half of the window's rows extends it
    // step rows earlier.
    public mutating func ended(at place: Follow.Place, of count: Int) {
        if place.upperHalf { extend(of: count) }
    }

    // prepended records rows joining the transcript above the first, which the
    // view reads as it comes to rest near the top. A window away from the
    // bottom that had laid out every row extends into them, and any other
    // keeps the rows it has.
    public mutating func prepended(_ rows: Int) {
        guard let held, rows > 0 else { return }
        self.held = held > 0 ? held + rows : max(0, rows - Self.step)
        if held == 0 { extending = true }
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
