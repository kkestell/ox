import OxKit
import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import PhotosUI
#endif

// AttachButton adds images to the draft, or the follow-up being edited, from
// Files, and on iPhone from the photo library as well. openAttachment runs
// when the user opens a picker and decides what its images attach to; the
// load it returns begins once the picker returns them.
struct AttachButton: View {
    let openAttachment: @MainActor () -> (@MainActor () -> AttachmentCompletion)
    // beginAttachment is the open picker's load, decided as it opened.
    @State private var beginAttachment: (@MainActor () -> AttachmentCompletion)?
    @State private var choosingFiles = false
#if os(iOS)
    @State private var choosingSource = false
    @State private var choosingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
#endif

    var body: some View {
        button
            .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.image],
                          allowsMultipleSelection: true) { result in
                guard let beginAttachment else { return }
                let finish = beginAttachment()
                switch result {
                case .success(let urls): importImages(imageData(from: urls), to: finish)
                case .failure(let error): finish(.failure(AttachError(error.localizedDescription)))
                }
            }
    }

#if os(macOS)
    private var button: some View {
        Button {
            beginAttachment = openAttachment()
            choosingFiles = true
        } label: {
            Image(systemName: "plus")
        }
        .buttonStyle(.plain)
        .help("Attach Images")
    }
#else
    private var button: some View {
        Button {
            beginAttachment = openAttachment()
            choosingSource = true
        } label: {
            Image(systemName: "plus")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Attach Images")
        .confirmationDialog("Attach Images", isPresented: $choosingSource) {
            Button("Photo Library") { choosingPhotos = true }
            Button("Choose Files") { choosingFiles = true }
        }
        .photosPicker(
            isPresented: $choosingPhotos, selection: $photos, matching: .images, preferredItemEncoding: .current)
        .onChange(of: photos) {
            guard !photos.isEmpty, let beginAttachment else { return }
            let items = photos
            let finish = beginAttachment()
            photos = []
            Task { finish(await loadPhotos(items)) }
        }
    }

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
            importImages(imageData(from: urls), to: finish)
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
    loadImageProviders(providers) { importImages($0, to: finish) }
}
#endif

// importImages attaches what was read, converted by importedImages.
@MainActor
func importImages(_ read: Result<[Data], AttachError>, to finish: @escaping AttachmentCompletion) {
    switch read {
    case .success(let data): Task { finish(await importedImages(data)) }
    case .failure(let error): finish(.failure(error))
    }
}

// imageData reads files to attach. A URL that is not a file is not an image,
// and a file that cannot be read refuses the whole attach.
func imageData(from urls: [URL]) -> Result<[Data], AttachError> {
    var images: [Data] = []
    for url in urls {
        guard url.isFileURL else { return .failure(.notImages) }
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
            return .failure(AttachError("could not read \(url.lastPathComponent)"))
        }
        images.append(data)
    }
    return .success(images)
}
