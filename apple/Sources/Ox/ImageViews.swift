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
// size. It compares by the attachment's id, so a change elsewhere in the
// composer leaves it be.
struct Thumbnail: View, Equatable {
    let attachment: Attachment
    @ScaledMetric private var side: CGFloat = 56
    @Environment(\.displayScale) private var scale

    nonisolated static func == (a: Thumbnail, b: Thumbnail) -> Bool { a.attachment == b.attachment }

    var body: some View {
        Group {
            // The shorter side fills the square, so it decodes at the
            // square's size.
            if let shown = displayImage(
                attachment.data, key: "\(attachment.id) fill \(side)@\(scale)",
                pixels: { side * scale * max($0.width, $0.height) / max(1, min($0.width, $0.height)) })
            {
                shown.image.resizable().scaledToFill()
            } else {
                Color.secondary
            }
        }
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
    }
}

// StoredImagesView is a row of images oxd stores, by image ID.
struct StoredImagesView: View {
    let ids: [String]

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 8) {
                ForEach(Array(ids.enumerated()), id: \.element) { index, id in
                    StoredImageView(id: id, label: "Image \(index + 1) of \(ids.count)")
                }
            }
        }
        .scrollIndicators(.hidden)
    }
}

// StoredImageView is one image oxd stores, loaded when it first shows. A
// click opens it whole.
struct StoredImageView: View {
    @Environment(Store.self) private var store
    let id: String
    // label names the image by its place in its row.
    let label: String

    var body: some View {
        Group {
            switch store.image(id).load {
            case .loaded(let data)?:
                Button {
                    store.showImage(id)
                } label: {
                    LoadedImage(id: id, data: data).equatable()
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
        .onAppear { store.loadImage(id) }
    }
}

// LoadedImage is a stored image fitted to 240 by 160 points, never enlarged.
// It compares by image ID, so loading another image leaves it be.
private struct LoadedImage: View, Equatable {
    let id: String
    let data: Data
    @Environment(\.displayScale) private var scale

    nonisolated static func == (a: LoadedImage, b: LoadedImage) -> Bool { a.id == b.id }

    var body: some View {
        if let shown = displayImage(
            data, key: "\(id) fit \(Self.bound)@\(scale)",
            pixels: { fitted($0, in: Self.bound).longer * scale })
        {
            let size = fitted(shown.size, in: Self.bound)
            shown.image
                .resizable()
                .frame(width: size.width, height: size.height)
                .clipShape(RoundedRectangle(cornerRadius: 4))
        } else {
            Label("can't show this image", systemImage: "exclamationmark.triangle")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    private static let bound = CGSize(width: 240, height: 160)
}

// ImageSheet shows the stored image the user opened, scaled down to fit the
// window, never up.
struct ImageSheet: View {
    let store: Store
#if os(macOS)
    @Environment(\.windowSize) private var window
#endif

    var body: some View {
#if os(macOS)
        VStack(spacing: 12) {
            preview(in: CGSize(width: window.width - 80, height: window.height - 100))
            HStack {
                Spacer()
                Button("Done") { store.dismissImage() }
                    .keyboardShortcut(.cancelAction)
            }
        }
        .padding(20)
#else
        NavigationStack {
            GeometryReader { geometry in
                preview(in: CGSize(width: geometry.size.width - 32, height: geometry.size.height - 32))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .navigationTitle("Image")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { store.dismissImage() }
                }
            }
        }
#endif
    }

    @ViewBuilder private func preview(in bound: CGSize) -> some View {
        if let id = store.shownImage, case .loaded(let data)? = store.image(id).load,
           let (image, originalSize) = fullImage(data) {
            let size = fitted(originalSize, in: bound)
            image.resizable().frame(width: size.width, height: size.height)
        }
    }
}

// fullImage is data's image at full resolution, with its size in points.
private func fullImage(_ data: Data) -> (Image, CGSize)? {
#if os(macOS)
    guard let image = NSImage(data: data) else { return nil }
    return (Image(nsImage: image), image.size)
#else
    guard let image = UIImage(data: data) else { return nil }
    return (Image(uiImage: image), image.size)
#endif
}

// DisplayImage is an image decoded at the size it shows at, with the size in
// points of the image it came from.
private final class DisplayImage {
    let image: Image
    let size: CGSize

    init(image: Image, size: CGSize) {
        self.image = image
        self.size = size
    }
}

// displayImages holds decoded images, by the key displayImage takes, up to
// 64 MiB of pixels.
@MainActor private let displayImages = {
    let cache = NSCache<NSString, DisplayImage>()
    cache.totalCostLimit = 64 << 20
    return cache
}()

// displayImage decodes data once for each key, its longer side at most the
// number of pixels that pixels returns for its size in points, so a large
// image shown small takes only the memory it shows at.
@MainActor
private func displayImage(_ data: Data, key: String, pixels: (CGSize) -> CGFloat) -> DisplayImage? {
    if let cached = displayImages.object(forKey: key as NSString) { return cached }
    guard let (_, size) = fullImage(data), let source = CGImageSourceCreateWithData(data as CFData, nil) else {
        return nil
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: max(1, pixels(size).rounded(.up)),
    ]
    guard let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let shown = DisplayImage(image: Image(decoded, scale: 1, label: Text("Image")), size: size)
    displayImages.setObject(shown, forKey: key as NSString, cost: decoded.bytesPerRow * decoded.height)
    return shown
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
