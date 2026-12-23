import SwiftUI
import VisionKit

/// Scans for the code that Ur's Settings show and reports the pairing it holds. It ignores other
/// codes.
struct CodeScanner: View {
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?
    let found: (Pairing) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if let failure {
                    ContentUnavailableView("Can’t Scan", systemImage: "camera.fill", description: Text(failure))
                } else {
                    Scanner(found: found, failed: { failure = $0 })
                        .ignoresSafeArea(edges: .bottom)
                }
            }
            .navigationTitle("Scan Code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}

private struct Scanner: UIViewControllerRepresentable {
    let found: (Pairing) -> Void
    let failed: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(found: found, failed: failed) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], recognizesMultipleItems: false,
            isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.start(scanner)
    }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let found: (Pairing) -> Void
        private let failed: (String) -> Void
        private var started = false

        init(found: @escaping (Pairing) -> Void, failed: @escaping (String) -> Void) {
            self.found = found
            self.failed = failed
        }

        func start(_ scanner: DataScannerViewController) {
            guard !started else { return }
            started = true
            do {
                try scanner.startScanning()
            } catch {
                let message = error.localizedDescription
                Task { failed(message) }
            }
        }

        func dataScanner(
            _ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]
        ) {
            for case .barcode(let barcode) in added {
                if let payload = barcode.payloadStringValue, let pairing = Pairing(code: payload) {
                    found(pairing)
                    return
                }
            }
        }
    }
}
