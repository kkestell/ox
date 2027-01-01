/// Where each line of a file's text starts. The end of the last line starts no other.
public struct SourceLines: Sendable, Equatable {
    /// In UTF-16 units.
    public let starts: [Int]

    public init(_ text: String) {
        var (starts, offset) = ([0], 0)
        for unit in text.utf16 {
            offset += 1
            if unit == 0x0A { starts.append(offset) }
        }
        if starts.count > 1, starts.last == offset { starts.removeLast() }
        self.starts = starts
    }

    public var count: Int { starts.count }

    /// The line with the character at `offset`, from 0.
    public func line(at offset: Int) -> Int {
        var (low, high) = (0, starts.count)
        while high - low > 1 {
            let middle = (low + high) / 2
            if starts[middle] <= offset { low = middle } else { high = middle }
        }
        return low
    }
}
