import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import OxKit

@Suite struct ImportedImagesTests {
    @Test func cameraSizedHEICFitsAsJPEG() async throws {
        let width = 4032
        let height = 3024
        let photo = try cameraPhoto(width: width, height: height)
        try #require(photo.count < maxImageBytes)
        let images = try await importedImages([photo]).get()
        let attached = try attach(images, to: []).get()
        let jpeg = try #require(attached.first?.data)
        let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
        #expect(CGImageSourceGetType(source) as String? == UTType.jpeg.identifier)
        let metadata = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        #expect(metadata[kCGImagePropertyPixelWidth] as? Int == width)
        #expect(metadata[kCGImagePropertyPixelHeight] as? Int == height)
        #expect(metadata[kCGImagePropertyOrientation] as? Int == 6)
    }

    @Test func supportedImagesKeepTheirBytesAndSizeLimit() async throws {
        #expect(try await importedImages([png, gif]).get() == [png, gif])
        let oversized = png + Data(count: maxImageBytes)
        let imported = try await importedImages([oversized]).get()
        #expect(imported == [oversized])
        #expect(attach(imported, to: []) == .failure(AttachError("images are larger than 10 MiB")))
    }

    // A deterministic source with enough fine detail to exceed the cap
    // as lossless PNG, at the dimensions of a 12-megapixel camera photo.
    private func cameraPhoto(width: Int, height: Int) throws -> Data {
        var bytes = Data(count: width * height * 4)
        bytes.withUnsafeMutableBytes { raw in
            let pixels = raw.bindMemory(to: UInt32.self)
            var noise: UInt32 = 123456
            for index in pixels.indices {
                noise = 1664525 &* noise &+ 1013904223
                let shade = UInt32(((index % width + index / width) / 13) % 128)
                let rgb = shade * 0x010101 + (noise & 0x3F3F3F)
                pixels[index] = (rgb << 8).bigEndian
            }
        }
        let provider = try #require(CGDataProvider(data: bytes as CFData))
        let bitmap = CGBitmapInfo.byteOrder32Big.union(CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue))
        let image = try #require(CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: bitmap, provider: provider, decode: nil,
            shouldInterpolate: true, intent: .defaultIntent))
        let heic = NSMutableData()
        let destination = try #require(CGImageDestinationCreateWithData(heic, UTType.heic.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, [
            kCGImageDestinationLossyCompressionQuality: 0.75,
            kCGImagePropertyOrientation: 6,
        ] as CFDictionary)
        try #require(CGImageDestinationFinalize(destination))
        return heic as Data
    }
}
