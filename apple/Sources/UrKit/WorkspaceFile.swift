import Foundation
import os

private let logger = Logger(subsystem: "com.kkestell.ur", category: "workspaces")

/// The workspaces this device keeps for one `urd`, which keeps no list of its own.
struct WorkspaceFile {
    let url: URL

    /// None before the first save. An unreadable file is logged and reads as none.
    func load() -> [Workspace] {
        do {
            return try JSONDecoder().decode([Workspace].self, from: Data(contentsOf: url))
        } catch CocoaError.fileReadNoSuchFile {
            return []
        } catch {
            logger.error("read \(url.path(percentEncoded: false), privacy: .public): \(error, privacy: .public)")
            return []
        }
    }

    func save(_ workspaces: [Workspace]) {
        do {
            let folder = url.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try JSONEncoder().encode(workspaces).write(to: url, options: .atomic)
        } catch {
            logger.error("write \(url.path(percentEncoded: false), privacy: .public): \(error, privacy: .public)")
        }
    }
}
