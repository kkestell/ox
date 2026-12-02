import Foundation
import UniformTypeIdentifiers

// Start every load before returning to SwiftUI's drop handler, while the
// providers are accessible. Their data can arrive later and out of order.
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
        let (stream, result) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(1))
        _ = provider.loadDataRepresentation(forTypeIdentifier: type) { data, _ in
            if let data { result.yield(data) }
            result.finish()
        }
        return stream
    }
    Task {
        var images: [Data] = []
        for load in loads {
            var bytes = load.makeAsyncIterator()
            guard let image = await bytes.next() else {
                completion(.failure(.notImages))
                return
            }
            images.append(image)
        }
        completion(.success(images))
    }
}
