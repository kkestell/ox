import Foundation
import ImageIO
import UniformTypeIdentifiers

// Keep the original bytes of formats oxd accepts. Camera photos commonly
// arrive as HEIC and need re-encoding. Decode and encode away from the UI.
public func importedImages(_ sources: [Data]) async -> Result<[Data], AttachError> {
    await Task.detached(priority: .userInitiated) {
        var images: [Data] = []
        for data in sources {
            guard let image = importedImage(data) else { return .failure(AttachError.notImages) }
            images.append(image)
        }
        return .success(images)
    }.value
}

private func importedImage(_ data: Data) -> Data? {
    if Attachment(data: data) != nil { return data }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { return nil }

    let type: UTType
    switch image.alphaInfo {
    case .premultipliedLast, .premultipliedFirst, .last, .first, .alphaOnly:
        type = .png
    default:
        type = .jpeg
    }
    let bytes = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil)
    else { return nil }

    // Preserve portrait orientation without copying the rest of the metadata.
    var properties: [CFString: Any] = [:]
    if let metadata = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] {
        properties[kCGImagePropertyOrientation] = metadata[kCGImagePropertyOrientation]
    }
    if type == .jpeg { properties[kCGImageDestinationLossyCompressionQuality] = 0.8 }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return bytes as Data
}
