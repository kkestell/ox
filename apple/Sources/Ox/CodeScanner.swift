#if os(iOS)
import OxKit
import SwiftUI
import VisionKit

// CodeScanner scans for the code Ox.app's Settings show, and reports the
// endpoint it holds. Other codes are ignored and scanning continues.
struct CodeScanner: View {
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?
    let found: (MacEndpoint) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if let failure {
                    ContentUnavailableView("Can't Scan", systemImage: "camera.fill", description: Text(failure))
                } else {
                    Scanner(found: found, failed: { failure = $0 })
                        .ignoresSafeArea(edges: .bottom)
                        .overlay(alignment: .bottom) {
                            Text("Scan the code in Ox Settings on your Mac.")
                                .padding()
                                .glassEffect(.regular, in: Capsule())
                                .padding()
                        }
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

// Scanner wraps a DataScannerViewController that recognizes QR codes. It
// starts scanning once shown and reports an error from starting.
private struct Scanner: UIViewControllerRepresentable {
    let found: (MacEndpoint) -> Void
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
        let found: (MacEndpoint) -> Void
        let failed: (String) -> Void
        private var started = false

        init(found: @escaping (MacEndpoint) -> Void, failed: @escaping (String) -> Void) {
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

        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let barcode) in added {
                if let payload = barcode.payloadStringValue, let endpoint = MacEndpoint(code: payload) {
                    found(endpoint)
                    return
                }
            }
        }
    }
}
#endif
