import Foundation
import UniformTypeIdentifiers

// Start every load before returning to SwiftUI's drop handler, while the
// providers are accessible. Their data can arrive later and out of order. A
// provider's load error is the attachment's error.
@MainActor
public func loadImageProviders(
    _ providers: [NSItemProvider], completion: @escaping @MainActor (Result<[Data], AttachError>) -> Void
) {
    let sources = providers.compactMap { provider in
        provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
            .map { (provider, $0) }
    }
    guard !sources.isEmpty, sources.count == providers.count else {
        completion(.failure(.notImages))
        return
    }
    let loads = sources.map { provider, type in
        let (stream, result) = AsyncThrowingStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(1))
        _ = provider.loadDataRepresentation(forTypeIdentifier: type) { data, error in
            if let data { result.yield(data) }
            result.finish(throwing: error)
        }
        return stream
    }
    Task {
        var images: [Data] = []
        for load in loads {
            var bytes = load.makeAsyncIterator()
            do {
                guard let image = try await bytes.next() else {
                    completion(.failure(.notImages))
                    return
                }
                images.append(image)
            } catch {
                completion(.failure(AttachError(error.localizedDescription)))
                return
            }
        }
        completion(.success(images))
    }
}
