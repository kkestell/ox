import OxKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import PhotosUI
import UniformTypeIdentifiers
#endif

// AttachButton adds images to the draft. On iPhone both the photo library
// and Files are available.
struct AttachButton: View {
    let beginAttachment: @MainActor () -> AttachmentCompletion
#if os(iOS)
    @State private var choosingSource = false
    @State private var choosingFiles = false
    @State private var choosingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
#endif

    @ViewBuilder var body: some View {
#if os(macOS)
        Button {
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [.png, .jpeg, .gif, .webP]
            panel.allowsMultipleSelection = true
            panel.canChooseDirectories = false
            if panel.runModal() == .OK {
                let finish = beginAttachment()
                finish(imageData(from: panel.urls))
            }
        } label: {
            Image(systemName: "paperclip")
        }
        .buttonStyle(.plain)
        .help("Attach Images")
#else
        Button { choosingSource = true } label: {
            Image(systemName: "paperclip")
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Attach Images")
        .confirmationDialog("Attach Images", isPresented: $choosingSource) {
            Button("Photo Library") { choosingPhotos = true }
            Button("Choose Files") { choosingFiles = true }
        }
        .photosPicker(
            isPresented: $choosingPhotos, selection: $photos, matching: .images, preferredItemEncoding: .current)
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.png, .jpeg, .gif, .webP],
                      allowsMultipleSelection: true) { result in
            let finish = beginAttachment()
            switch result {
            case .success(let urls): finish(imageData(from: urls))
            case .failure(let error): finish(.failure(AttachError(error.localizedDescription)))
            }
        }
        .onChange(of: photos) {
            guard !photos.isEmpty else { return }
            let items = photos
            let finish = beginAttachment()
            photos = []
            Task { finish(await loadPhotos(items)) }
        }
#endif
    }

#if os(iOS)
    private func loadPhotos(_ items: [PhotosPickerItem]) async -> Result<[Data], AttachError> {
        var images: [Data] = []
        for item in items {
            guard let data = try? await item.loadTransferable(type: Data.self) else { return .failure(.notImages) }
            images.append(data)
        }
        return await importedImages(images)
    }
#endif
}

extension View {
    @ViewBuilder func droppingImages(beginAttachment: (@MainActor () -> AttachmentCompletion)?) -> some View {
#if os(macOS)
        dropDestination(for: URL.self) { urls, _ in
            guard let beginAttachment else { return false }
            let finish = beginAttachment()
            finish(imageData(from: urls))
            return true
        }
#else
        onDrop(of: beginAttachment == nil ? [] : [.image], isTargeted: nil) { providers in
            guard let beginAttachment else { return false }
            attachImages(from: providers, to: beginAttachment())
            return true
        }
#endif
    }
}

#if os(iOS)
@MainActor
func attachImages(from providers: [NSItemProvider], to finish: @escaping AttachmentCompletion) {
    loadImageProviders(providers) { result in
        switch result {
        case .success(let data):
            Task { finish(await importedImages(data)) }
        case .failure(let error):
            finish(.failure(error))
        }
    }
}
#endif

// imageData reads files to attach. A URL that is not a file is not an image,
// and a file that cannot be read refuses the whole attach.
func imageData(from urls: [URL]) -> Result<[Data], AttachError> {
    var images: [Data] = []
    for url in urls {
        guard url.isFileURL else { return .failure(.notImages) }
#if os(iOS)
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
#endif
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
            return .failure(AttachError("could not read \(url.lastPathComponent)"))
        }
        images.append(data)
    }
    return .success(images)
}
