import Foundation
import os

private let logger = Logger(subsystem: "com.kkestell.ox", category: "drafts")

// SavedDraft is an unsent prompt as Ox.app keeps it across launches: its text
// and images, with the ID and settings of its new-session draft, or the ID
// alone of the session it is for. Drafts compare by their images' IDs, so
// comparing never compares image bytes.
struct SavedDraft: Sendable, Equatable {
    let id: String
    let form: NewSessionForm?
    let text: String
    let images: [Attachment]
}

// DraftFolder keeps the drafts of one oxd in a folder: drafts.json lists
// them in order, and images/ holds each image in a file named by its ID, so
// saving after a keystroke rewrites only the list.
public struct DraftFolder: Sendable {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    // Entry is a draft in drafts.json, its images by ID.
    private struct Entry: Codable {
        let id: String
        let form: NewSessionForm?
        let text: String
        let images: [String]
    }

    private var list: URL { url.appending(path: "drafts.json") }
    private var images: URL { url.appending(path: "images") }

    // load reads the saved drafts: none before the first save. An unreadable
    // list is logged and reads as none; an unreadable image is left out.
    func load() -> [SavedDraft] {
        let data: Data
        do {
            data = try Data(contentsOf: list)
        } catch CocoaError.fileReadNoSuchFile {
            return []
        } catch {
            logger.error("read \(list.path(percentEncoded: false), privacy: .public): \(error, privacy: .public)")
            return []
        }
        let entries: [Entry]
        do {
            entries = try JSONDecoder().decode([Entry].self, from: data)
        } catch {
            logger.error("decode \(list.path(percentEncoded: false), privacy: .public): \(error, privacy: .public)")
            return []
        }
        return entries.map { entry in
            SavedDraft(id: entry.id, form: entry.form, text: entry.text, images: entry.images.compactMap { id in
                (try? Data(contentsOf: images.appending(path: id))).flatMap { Attachment(id: id, data: $0) }
            })
        }
    }

    // save writes drafts as the whole saved set: each image not yet written,
    // then the list, then the removal of images no draft holds.
    func save(_ drafts: [SavedDraft]) throws {
        let files = FileManager.default
        try files.createDirectory(at: images, withIntermediateDirectories: true)
        let kept = drafts.flatMap(\.images)
        for image in kept where !files.fileExists(atPath: images.appending(path: image.id).path(percentEncoded: false)) {
            try image.data.write(to: images.appending(path: image.id), options: .atomic)
        }
        let entries = drafts.map { Entry(id: $0.id, form: $0.form, text: $0.text, images: $0.images.map(\.id)) }
        try JSONEncoder().encode(entries).write(to: list, options: .atomic)
        let ids = Set(kept.map(\.id))
        for name in try files.contentsOfDirectory(atPath: images.path(percentEncoded: false)) where !ids.contains(name) {
            try files.removeItem(at: images.appending(path: name))
        }
    }
}
