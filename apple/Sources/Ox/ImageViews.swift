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
                ForEach(images) { image in
                    Thumbnail(attachment: image)
                        .equatable()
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
                            .accessibilityLabel("Remove Attachment")
                        }
                }
            }
            .padding(.vertical, 2)
        }
        .scrollIndicators(.hidden)
    }
}

// Thumbnail is an attached image, cropped to a square. It compares by the
// attachment's id, so its image is decoded only when it first shows.
struct Thumbnail: View, Equatable {
    let attachment: Attachment

    nonisolated static func == (a: Thumbnail, b: Thumbnail) -> Bool { a.attachment == b.attachment }

    var body: some View {
        Group {
            if let (image, _) = displayImage(attachment.data) {
                image.resizable().scaledToFill()
            } else {
                Color.secondary
            }
        }
        .frame(width: 56, height: 56)
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}

// StoredImagesView is a row of images oxd stores, by image ID.
struct StoredImagesView: View {
    let ids: [String]

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 8) {
                ForEach(ids, id: \.self) { StoredImageView(id: $0) }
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

    var body: some View {
        Group {
            switch store.images[id] {
            case .loaded(let data)?:
                Button {
                    store.showImage(id)
                } label: {
                    LoadedImage(id: id, data: data).equatable()
                }
                .buttonStyle(.plain)
                .help("Open Image")
            case .failed(let message)?:
                Label(message, systemImage: "exclamationmark.triangle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            case .loading?, nil:
                ProgressView().controlSize(.small).frame(width: 56, height: 56)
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

    nonisolated static func == (a: LoadedImage, b: LoadedImage) -> Bool { a.id == b.id }

    var body: some View {
        if let (image, originalSize) = displayImage(data) {
            let size = fitted(originalSize, in: CGSize(width: 240, height: 160))
            image
                .resizable()
                .frame(width: size.width, height: size.height)
                .clipShape(RoundedRectangle(cornerRadius: 4))
        } else {
            Label("can't show this image", systemImage: "exclamationmark.triangle")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }
}

// ImageSheet shows the stored image the user opened, scaled down to fit the
// window, never up.
struct ImageSheet: View {
    let store: Store

    var body: some View {
#if os(macOS)
        let window = NSApp.mainWindow?.contentLayoutRect.size ?? CGSize(width: 840, height: 700)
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
        if let id = store.shownImage, case .loaded(let data)? = store.images[id],
           let (image, originalSize) = displayImage(data) {
            let size = fitted(originalSize, in: bound)
            image.resizable().frame(width: size.width, height: size.height)
        }
    }
}

private func displayImage(_ data: Data) -> (Image, CGSize)? {
#if os(macOS)
    guard let image = NSImage(data: data) else { return nil }
    return (Image(nsImage: image), image.size)
#else
    guard let image = UIImage(data: data) else { return nil }
    return (Image(uiImage: image), image.size)
#endif
}

// fitted is size scaled down to fit within bound, never up.
private func fitted(_ size: CGSize, in bound: CGSize) -> CGSize {
    guard size.width > 0, size.height > 0 else { return .zero }
    let scale = max(0, min(1, bound.width / size.width, bound.height / size.height))
    return CGSize(width: size.width * scale, height: size.height * scale)
}
