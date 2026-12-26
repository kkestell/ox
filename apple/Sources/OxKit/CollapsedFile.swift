import Foundation
import os

private let logger = Logger(subsystem: "com.kkestell.ox", category: "sidebar")

/// The sidebar's groups the user closed, which this device keeps for one `oxd`.
struct CollapsedFile {
    let url: URL

    /// None before the first save. An unreadable file is logged and reads as none.
    func load() -> Set<SidebarGroup> {
        do {
            return try JSONDecoder().decode(Set<SidebarGroup>.self, from: Data(contentsOf: url))
        } catch CocoaError.fileReadNoSuchFile {
            return []
        } catch {
            logger.error("read \(url.path(percentEncoded: false), privacy: .public): \(error, privacy: .public)")
            return []
        }
    }

    func save(_ groups: Set<SidebarGroup>) {
        do {
            let folder = url.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try JSONEncoder().encode(groups).write(to: url, options: .atomic)
        } catch {
            logger.error("write \(url.path(percentEncoded: false), privacy: .public): \(error, privacy: .public)")
        }
    }
}
