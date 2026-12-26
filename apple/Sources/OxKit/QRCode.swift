import CoreImage
import CoreImage.CIFilterBuiltins

// qrCode renders text as a QR code at one pixel per module, with error
// correction level M, or nil when it cannot. A view scales it without
// interpolation.
public func qrCode(_ text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "M"
    guard let image = filter.outputImage else { return nil }
    return CIContext().createCGImage(image, from: image.extent)
}
