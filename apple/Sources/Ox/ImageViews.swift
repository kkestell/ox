import ImageIO
import OxKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// AttachmentsView is the images attached to an unsent prompt, each with a
// button that removes it.
struct AttachmentsView: View {
    let images: [Attachment]
    let remove: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(images.enumerated()), id: \.element.id) { index, image in
                    Thumbnail(attachment: image)
                        .equatable()
                        .accessibilityLabel("Image \(index + 1) of \(images.count)")
                        .overlay(alignment: .topTrailing) {
                            Button {
                                remove(image.id)
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .symbolRenderingMode(.palette)
                                    .foregroundStyle(.white, .black.opacity(0.6))
                            }
                            .buttonStyle(.plain)
                            .padding(3)
                            .help("Remove")
                            .accessibilityLabel("Remove Image \(index + 1)")
                        }
                }
            }
            .padding(.vertical, 2)
        }
        .scrollIndicators(.hidden)
    }
}

// Thumbnail is an attached image, cropped to a square that follows the text
// size. It decodes in the background and shows a plain square until the
// image is ready, or in its place when the data is not an image. It compares
// by the attachment's id, so a change elsewhere in the composer leaves it be.
struct Thumbnail: View, Equatable {
    let attachment: Attachment
    @ScaledMetric private var side: CGFloat = 56
    @Environment(\.displayScale) private var scale
    @State private var decode = ImageDecode.loading

    nonisolated static func == (a: Thumbnail, b: Thumbnail) -> Bool { a.attachment == b.attachment }

    var body: some View {
        Group {
            switch decode.state(for: key) {
            case .loaded(let shown, _):
                shown.image.resizable().scaledToFill()
            case .loading, .failed:
                Color.secondary
            }
        }
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .task(id: key) {
            // The shorter side fills the square, so it decodes at the
            // square's size.
            let pixels = side * scale
            let result = await displayImage(attachment.data, key: key) {
                pixels * $0.longer / max(1, min($0.width, $0.height))
            }
            // A decode runs to the end, so a key change can finish it after
            // the new key's task.
            if !Task.isCancelled { decode = result }
        }
    }

    private var key: String { "\(attachment.id) fill \(side)@\(scale)" }
}

// StoredImagesView is a row of images oxd stores, by image ID. Given
// remove, each has a button that removes it.
struct StoredImagesView: View {
    let ids: [String]
    var remove: ((String) -> Void)? = nil

    // Images that fit take only their own width, so their row can place them;
    // more scroll sideways.
    var body: some View {
        ViewThatFits(in: .horizontal) {
            images
            ScrollView(.horizontal) { images }
                .scrollIndicators(.hidden)
        }
    }

    private var images: some View {
        HStack(alignment: .top, spacing: 8) {
            ForEach(Array(ids.enumerated()), id: \.element) { index, id in
                StoredImageView(id: id, label: "Image \(index + 1) of \(ids.count)")
                    .overlay(alignment: .topTrailing) {
                        if let remove {
                            Button {
                                remove(id)
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .symbolRenderingMode(.palette)
                                    .foregroundStyle(.white, .black.opacity(0.6))
                            }
                            .buttonStyle(.plain)
                            .padding(3)
                            .help("Remove")
                            .accessibilityLabel("Remove Image \(index + 1)")
                        }
                    }
            }
        }
    }
}

// StoredImageView is one image oxd stores, loaded when it first scrolls into
// view. A click opens it whole.
struct StoredImageView: View {
    @Environment(Store.self) private var store
    let id: String
    // label names the image, such as by its place in its row.
    let label: String
    // whole shows the image as large as its size and the space allow, rather
    // than as a thumbnail.
    var whole = false

    var body: some View {
        Group {
            switch store.image(id).load {
            case .loaded(let data, _)?:
                Button {
                    store.showImage(id)
                } label: {
                    LoadedImage(id: id, data: data, whole: whole).equatable()
                }
                .buttonStyle(.plain)
                .help("Open Image")
                .accessibilityLabel(label)
            case .failed(let message)?:
                Label(message, systemImage: "exclamationmark.triangle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            case .loading?, nil:
                ProgressView().controlSize(.small).frame(width: 56, height: 56)
                    .accessibilityLabel("Loading \(label)")
            }
        }
        .onScrollVisibilityChange(threshold: 0.01) { visible in
            if visible { store.loadImage(id) }
        }
    }
}

// ShownImageView is an image a session shows the user, whole and fitted to
// the transcript's width, over its caption.
struct ShownImageView: View {
    let id: String
    let caption: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            StoredImageView(id: id, label: caption, whole: true)
            Text(caption).font(.tool).foregroundStyle(.secondary)
        }
    }
}

// FileImageView is an image file fitted to the room it has, never enlarged.
// It keeps out of the cache of images, as a file changes under the same path.
struct FileImageView: View {
    let data: Data
    @State private var decoded: Decoded?

    private enum Decoded {
        case image(DisplayImage)
        case failed
    }

    // maxPixels bounds the memory a huge image takes.
    private static let maxPixels: CGFloat = 4096

    var body: some View {
        ZStack {
            switch decoded {
            case .image(let shown):
                shown.image
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: shown.size.width, maxHeight: shown.size.height)
                    .padding(16)
            case .failed: CannotOpen(message: "The image is damaged.")
            case nil: ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: data) {
            let maxPixels = Self.maxPixels
            let shown = await decodeImage(data) { _ in maxPixels }
            if !Task.isCancelled { decoded = shown.map(Decoded.image) ?? .failed }
        }
    }
}

// LoadedImage is a stored image fitted to 240 by 160 points or, whole, to the
// width it is offered and 480 points of height, never enlarged.
// It decodes in the background and shows the same spinner as a loading image
// until the image is ready. It compares by image ID, so loading another image
// leaves it be.
private struct LoadedImage: View, Equatable {
    let id: String
    let data: Data
    let whole: Bool
    @Environment(\.displayScale) private var scale
    @State private var decode = ImageDecode.loading

    nonisolated static func == (a: LoadedImage, b: LoadedImage) -> Bool { a.id == b.id && a.whole == b.whole }

    var body: some View {
        Group {
            switch decode.state(for: key) {
            case .loaded(let shown, _):
                let size = fitted(shown.size, in: bound)
                shown.image
                    .resizable()
                    .aspectRatio(size, contentMode: .fit)
                    .frame(maxWidth: size.width, maxHeight: size.height)
                    // A row of thumbnails scrolls, so it offers them no width.
                    .fixedSize(horizontal: !whole, vertical: false)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            case .failed:
                Label("can't show this image", systemImage: "exclamationmark.triangle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            case .loading:
                ProgressView().controlSize(.small).frame(width: 56, height: 56)
            }
        }
        .task(id: key) {
            let (scale, bound) = (scale, bound)
            let result = await displayImage(data, key: key) { fitted($0, in: bound).longer * scale }
            if !Task.isCancelled { decode = result }
        }
    }

    private var key: String { "\(id) fit \(bound)@\(scale)" }

    private var bound: CGSize { whole ? CGSize(width: 760, height: 480) : CGSize(width: 240, height: 160) }
}

// DisplayImage is an image decoded at the size it shows at, with the size in
// points of the image it came from and the bytes its pixels take.
private final class DisplayImage: Sendable {
    let image: Image
    let size: CGSize
    let bytes: Int

    init(image: Image, size: CGSize, bytes: Int) {
        self.image = image
        self.size = size
        self.bytes = bytes
    }
}

// displayImages holds decoded images, by the key displayImage takes, up to
// 64 MiB of pixels.
@MainActor private let displayImages = {
    let cache = NSCache<NSString, DisplayImage>()
    cache.totalCostLimit = 64 << 20
    return cache
}()

// cachedImage is the image displayImage decoded for key, if the cache still
// holds it.
@MainActor
private func cachedImage(_ key: String) -> DisplayImage? {
    displayImages.object(forKey: key as NSString)
}

// ImageDecode is a view's decode of its image. A result holds the key it was
// decoded for, since the key changes with the display scale or text size.
private enum ImageDecode {
    case loading
    case loaded(DisplayImage, key: String)
    case failed(key: String)

    // state is this decode as it stands for key: its result for key, or else
    // the image the cache holds for key, so a view shows it on its first pass.
    @MainActor
    func state(for key: String) -> ImageDecode {
        switch self {
        case .loaded(_, key: key), .failed(key: key):
            self
        case .loading, .loaded, .failed:
            cachedImage(key).map { .loaded($0, key: key) } ?? .loading
        }
    }
}

// displayImage decodes data once for each key, in the background, so a large
// image shown small takes only the memory it shows at.
@MainActor
private func displayImage(_ data: Data, key: String, pixels: @Sendable (CGSize) -> CGFloat) async -> ImageDecode {
    if let cached = cachedImage(key) { return .loaded(cached, key: key) }
    guard let shown = await decodeImage(data, pixels: pixels) else { return .failed(key: key) }
    displayImages.setObject(shown, forKey: key as NSString, cost: shown.bytes)
    return .loaded(shown, key: key)
}

// decodeImage decodes data away from the main actor, its longer side at most
// the number of pixels that pixels returns for its size in points, never
// more than the image has.
@concurrent
private func decodeImage(_ data: Data, pixels: @Sendable (CGSize) -> CGFloat) async -> DisplayImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil), let size = imageSize(source) else {
        return nil
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: max(1, pixels(size).rounded(.up)),
    ]
    guard let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    return DisplayImage(
        image: Image(decoded, scale: 1, label: Text("Image")), size: size,
        bytes: decoded.bytesPerRow * decoded.height)
}

// imageSize is the size in points of source's first image, upright. On macOS
// it follows the image's resolution, as NSImage does, so a 144 dpi screenshot
// shows at half its pixel size. On iOS a point is a pixel, as in UIImage.
private func imageSize(_ source: CGImageSource) -> CGSize? {
    guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? CGFloat,
          let height = properties[kCGImagePropertyPixelHeight] as? CGFloat
    else { return nil }
#if os(macOS)
    let dpiWidth = properties[kCGImagePropertyDPIWidth] as? CGFloat ?? 72
    let dpiHeight = properties[kCGImagePropertyDPIHeight] as? CGFloat ?? 72
    var size = CGSize(width: width * 72 / max(1, dpiWidth), height: height * 72 / max(1, dpiHeight))
#else
    var size = CGSize(width: width, height: height)
#endif
    // Orientations 5 through 8 turn the image a quarter, which the decode
    // applies.
    if let orientation = properties[kCGImagePropertyOrientation] as? Int, (5...8).contains(orientation) {
        size = CGSize(width: size.height, height: size.width)
    }
    return size
}

// fitted is size scaled down to fit within bound, never up.
private func fitted(_ size: CGSize, in bound: CGSize) -> CGSize {
    guard size.width > 0, size.height > 0 else { return .zero }
    let scale = max(0, min(1, bound.width / size.width, bound.height / size.height))
    return CGSize(width: size.width * scale, height: size.height * scale)
}

private extension CGSize {
    var longer: CGFloat { max(width, height) }
}
