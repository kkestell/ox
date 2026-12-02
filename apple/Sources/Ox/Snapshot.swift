#if os(macOS)
import AppKit
import OxKit
import ScreenCaptureKit

// snapshot waits until the window shows the listing and, with --select, the
// session's transcript, then captures the window as the window server
// composites it and writes it to a PNG. SCShareableContent.currentProcess
// offers only this process's own windows, which needs no Screen Recording
// permission. It exits 1 when the capture fails or the window is not ready
// within 15 seconds.
@MainActor
func snapshot(_ store: Store, to path: String) async {
    DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
        fail("the window was not ready within 15 seconds")
    }
    await waitUntil {
        guard store.listing != nil else { return false }
        switch store.transcript {
        case .none: return store.selection == nil
        case .live, .failed: return true
        case .loading: return false
        }
    }
    // Two main-queue turns let SwiftUI commit the change to the window.
    for _ in 0..<2 {
        await withCheckedContinuation { resume in DispatchQueue.main.async { resume.resume() } }
    }
    do {
        let content = try await SCShareableContent.currentProcess
        let ids = Set(NSApp.windows.filter(\.isVisible).map { CGWindowID($0.windowNumber) })
        guard let window = content.windows.first(where: { ids.contains($0.windowID) }) else {
            fail("no window on screen")
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let configuration = SCStreamConfiguration()
        configuration.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
        configuration.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
        configuration.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            fail("could not encode the PNG")
        }
        try png.write(to: URL(fileURLWithPath: path))
    } catch {
        fail(error.localizedDescription)
    }
    exit(0)
}

private func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("snapshot: \(message)\n".utf8))
    exit(1)
}
#endif
