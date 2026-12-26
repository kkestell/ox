import Foundation
import UniformTypeIdentifiers

// Attachment is an image attached to an unsent prompt: bytes that begin with
// a PNG, JPEG, GIF, or WebP signature, the types oxd takes. Attachments
// compare by id, so comparing chats never compares their bytes.
public struct Attachment: Sendable, Equatable, Identifiable {
    public let id: String
    public let data: Data

    // init fails unless data is one of the four image types, as oxd tells
    // them from the bytes with Go's http.DetectContentType.
    public init?(data: Data) {
        self.init(id: UUID().uuidString, data: data)
    }

    // init?(id:data:) keeps a saved attachment's identity.
    init?(id: String, data: Data) {
        guard imageSignatures.contains(where: { $0.matches(data) }) else { return nil }
        self.id = id
        self.data = data
    }

    public static func == (a: Attachment, b: Attachment) -> Bool { a.id == b.id }
}

// maxImageBytes is the most image data one prompt carries, as oxd allows.
let maxImageBytes = 10 << 20

// attach adds data to images, or refuses all of it with the error to show:
// data that is not a PNG, JPEG, GIF, or WebP image, or a total over 10 MiB.
public func attach(_ data: [Data], to images: [Attachment]) -> Result<[Attachment], AttachError> {
    var added: [Attachment] = []
    for item in data {
        guard let image = Attachment(data: item) else { return .failure(.notImages) }
        added.append(image)
    }
    let all = images + added
    return fits(all.map(\.data)) ? .success(all) : .failure(.tooLarge)
}

// fits is whether one prompt can carry images.
func fits(_ images: [Data]) -> Bool { images.reduce(0) { $0 + $1.count } <= maxImageBytes }

public typealias AttachmentCompletion = @MainActor (Result<[Data], AttachError>) -> Void

// AttachError is why images could not be attached, as the user reads it.
public struct AttachError: Error, Sendable, Equatable {
    public let message: String

    public init(_ message: String) {
        self.message = message
    }

    static let tooLarge = AttachError("images are larger than 10 MiB")
    public static let notImages = AttachError("attach PNG, JPEG, GIF, or WebP images")
}

// PasteContent is what a paste or drop of a pasteboard takes: the files it
// names, the images its items carry, as the type to read from each item or
// nil for an item without one, or text, which the text view pastes itself.
public enum PasteContent: Sendable, Equatable {
    case files
    case images([String?])
    case text
}

// pasteImageTypes are the image types a pasteboard item can carry, by type
// identifier, in the order taken. macOS puts TIFF on the pasteboard for a
// copied bitmap, which the app converts to PNG.
public let pasteImageTypes = [UTType.png, .jpeg, .gif, .webP, .tiff].map(\.identifier)

// pasteContent decides a paste or drop from each pasteboard item's type
// identifiers. Files attach as files, though Finder puts their names beside
// them as text. Plain text pastes as text, though spreadsheets and Office put
// a picture of the copied content beside it; a screenshot or a copied image
// carries no text. Otherwise each item's image attaches, and a pasteboard
// with none pastes as text.
public func pasteContent(_ items: [[String]]) -> PasteContent {
    if items.contains(where: { $0.contains(UTType.fileURL.identifier) }) { return .files }
    if items.contains(where: { $0.contains(UTType.utf8PlainText.identifier) }) { return .text }
    let images = items.map { types in pasteImageTypes.first(where: types.contains) }
    return images.allSatisfy { $0 == nil } ? .text : .images(images)
}

// Signature is a byte pattern at the start of a file. A nil byte matches any.
private struct Signature {
    let bytes: [UInt8?]

    init(_ text: String, any: Set<Int> = []) {
        bytes = Array(text.utf8).enumerated().map { any.contains($0.offset) ? nil : $0.element }
    }

    init(_ bytes: [UInt8]) {
        self.bytes = bytes
    }

    func matches(_ data: Data) -> Bool {
        data.count >= bytes.count && zip(bytes, data).allSatisfy { $0 == nil || $0 == $1 }
    }
}

// imageSignatures are http.DetectContentType's PNG, JPEG, GIF, and WebP
// patterns.
private let imageSignatures = [
    Signature([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    Signature([0xFF, 0xD8, 0xFF]),
    Signature("GIF87a"),
    Signature("GIF89a"),
    Signature("RIFF....WEBPVP", any: [4, 5, 6, 7]),
]
