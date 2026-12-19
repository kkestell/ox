import SwiftUI

// HarnessIcon marks a session's harness, sized with the text: Claude's orange
// mark for Claude Code, Ox's bold O for Ur, and Pi's mark for Pi. Another
// harness shows nothing.
struct HarnessIcon: View {
    let harness: String
#if os(iOS)
    @ScaledMetric(relativeTo: .subheadline) private var size = defaultSize
#else
    @ScaledMetric(relativeTo: .callout) private var size = defaultSize
#endif

    var body: some View {
        switch harness {
        case "claude":
            ClaudeMark()
                .fill(Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255))
                .frame(width: size, height: size)
                .accessibilityLabel("Claude Code")
        case "ur":
            // The ring's proportions are the app icon's, icon.svg.
            Circle()
                .strokeBorder(.primary, lineWidth: size * 0.19)
                .frame(width: size, height: size)
                .accessibilityLabel("Ur")
        case "pi":
            PiMark()
                .frame(width: size, height: size)
                .accessibilityElement()
                .accessibilityLabel("Pi")
        default:
            EmptyView()
        }
    }

    // defaultSize is the icon's side at the default text size.
#if os(macOS)
    private static let defaultSize: CGFloat = 12
#else
    private static let defaultSize: CGFloat = 15
#endif
}

// ClaudeMark is Claude's mark, scaled to fit its rectangle.
private struct ClaudeMark: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / Self.side
        return Self.mark.applying(
            CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale))
    }

    // mark is data's outline, in a square of side points.
    private static let side: CGFloat = 248
    private static let mark: Path = {
        let tokens = data.split(separator: " ")
        var index = 0
        func number() -> CGFloat {
            defer { index += 1 }
            return CGFloat(Double(tokens[index])!)
        }
        func point() -> CGPoint { CGPoint(x: number(), y: number()) }
        var path = Path()
        while index < tokens.count {
            let command = tokens[index]
            index += 1
            switch command {
            case "M": path.move(to: point())
            case "L": path.addLine(to: point())
            case "H": path.addLine(to: CGPoint(x: number(), y: path.currentPoint!.y))
            case "V": path.addLine(to: CGPoint(x: path.currentPoint!.x, y: number()))
            case "C":
                let control1 = point(), control2 = point()
                path.addCurve(to: point(), control1: control1, control2: control2)
            case "Z": path.closeSubpath()
            default: preconditionFailure("unsupported path command \(command)")
            }
        }
        return path
    }()

    // data is the mark's SVG path, with each command and number apart.
    private static let data = """
        M 52.4285 162.873 L 98.7844 136.879 L 99.5485 134.602 L 98.7844 133.334 H 96.4921 L 88.7237 132.862 \
        L 62.2346 132.153 L 39.3113 131.207 L 17.0249 130.026 L 11.4214 128.844 L 6.2 121.873 L 6.7094 \
        118.447 L 11.4214 115.257 L 18.171 115.847 L 33.0711 116.911 L 55.485 118.447 L 71.6586 119.392 L \
        95.728 121.873 H 99.5485 L 100.058 120.337 L 98.7844 119.392 L 97.7656 118.447 L 74.5877 102.732 L \
        49.4995 86.1905 L 36.3823 76.62 L 29.3779 71.7757 L 25.8121 67.2858 L 24.2839 57.3608 L 30.6515 \
        50.2716 L 39.3113 50.8623 L 41.4763 51.4531 L 50.2636 58.1879 L 68.9842 72.7209 L 93.4357 90.6804 L \
        97.0015 93.6343 L 98.4374 92.6652 L 98.6571 91.9801 L 97.0015 89.2625 L 83.757 65.2772 L 69.621 \
        40.8192 L 63.2534 30.6579 L 61.5978 24.632 C 60.9565 22.1032 60.579 20.0111 60.579 17.4246 L 67.8381 \
        7.49965 L 71.9133 6.19995 L 81.7193 7.49965 L 85.7946 11.0443 L 91.9074 24.9865 L 101.714 46.8451 L \
        116.996 76.62 L 121.453 85.4816 L 123.873 93.6343 L 124.764 96.1155 H 126.292 V 94.6976 L 127.566 \
        77.9197 L 129.858 57.3608 L 132.15 30.8942 L 132.915 23.4505 L 136.608 14.4708 L 143.994 9.62643 L \
        149.725 12.344 L 154.437 19.0788 L 153.8 23.4505 L 150.998 41.6463 L 145.522 70.1215 L 141.957 \
        89.2625 H 143.994 L 146.414 86.7813 L 156.093 74.0206 L 172.266 53.698 L 179.398 45.6635 L 187.803 \
        36.802 L 193.152 32.5484 H 203.34 L 210.726 43.6549 L 207.415 55.1159 L 196.972 68.3492 L 188.312 \
        79.5739 L 175.896 96.2095 L 168.191 109.585 L 168.882 110.689 L 170.738 110.53 L 198.755 104.504 L \
        213.91 101.787 L 231.994 98.7149 L 240.144 102.496 L 241.036 106.395 L 237.852 114.311 L 218.495 \
        119.037 L 195.826 123.645 L 162.07 131.592 L 161.696 131.893 L 162.137 132.547 L 177.36 133.925 L \
        183.855 134.279 H 199.774 L 229.447 136.524 L 237.215 141.605 L 241.8 147.867 L 241.036 152.711 L \
        229.065 158.737 L 213.019 154.956 L 175.45 145.977 L 162.587 142.787 H 160.805 V 143.85 L 171.502 \
        154.366 L 191.242 172.089 L 215.82 195.011 L 217.094 200.682 L 213.91 205.172 L 210.599 204.699 L \
        188.949 188.394 L 180.544 181.069 L 161.696 165.118 H 160.422 V 166.772 L 164.752 173.152 L 187.803 \
        207.771 L 188.949 218.405 L 187.294 221.832 L 181.308 223.959 L 174.813 222.777 L 161.187 203.754 L \
        147.305 182.486 L 136.098 163.345 L 134.745 164.2 L 128.075 235.42 L 125.019 239.082 L 117.887 241.8 \
        L 111.902 237.31 L 108.718 229.984 L 111.902 215.452 L 115.722 196.547 L 118.779 181.541 L 121.58 \
        162.873 L 123.291 156.636 L 123.14 156.219 L 121.773 156.449 L 107.699 175.752 L 86.304 204.699 L \
        69.3663 222.777 L 65.291 224.431 L 58.2867 220.768 L 58.9235 214.27 L 62.8713 208.48 L 86.304 \
        178.705 L 100.44 160.155 L 109.551 149.507 L 109.462 147.967 L 108.959 147.924 L 46.6977 188.512 L \
        35.6182 189.93 L 30.7788 185.44 L 31.4156 178.115 L 33.7079 175.752 L 52.4285 162.873 Z
        """
}

// PiMark is Pi's mark, https://pi.dev/logo-auto.svg: three blocks, each in its
// color, scaled to fit the frame.
private struct PiMark: View {
    var body: some View {
        ZStack {
            PiBlock(points: [(165.29, 165.29), (517.36, 165.29), (517.36, 400), (400, 400), (400, 282.65), (165.29, 282.65)])
                .fill(Color(red: 0xF0 / 255, green: 0x90 / 255, blue: 0x82 / 255))
            PiBlock(points: [
                (165.29, 282.65), (282.65, 282.65), (282.65, 400), (400, 400), (400, 517.36), (282.65, 517.36),
                (282.65, 634.72), (165.29, 634.72),
            ])
            .fill(Color(red: 0x4D / 255, green: 0x9A / 255, blue: 0xBF / 255))
            PiBlock(points: [(517.36, 400), (634.72, 400), (634.72, 634.72), (517.36, 634.72)])
                .fill(Color(red: 0xF1 / 255, green: 0xBE / 255, blue: 0x58 / 255))
        }
    }
}

// PiBlock is one block of Pi's mark, a polygon of points in the logo's
// coordinates, scaled so the mark's square fills the rectangle.
private struct PiBlock: Shape {
    let points: [(CGFloat, CGFloat)]

    // The mark's square in the logo's coordinates.
    private static let origin: CGFloat = 165.29
    private static let side: CGFloat = 634.72 - 165.29

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / Self.side
        var path = Path()
        path.addLines(points.map { x, y in
            CGPoint(x: rect.minX + (x - Self.origin) * scale, y: rect.minY + (y - Self.origin) * scale)
        })
        path.closeSubpath()
        return path
    }
}
