// swift-tools-version: 6.4
import PackageDescription

let package = Package(
    name: "Ox",
    platforms: [.macOS(.v27), .iOS(.v27)],
    products: [.library(name: "OxKit", targets: ["OxKit"])],
    targets: [
        .target(name: "OxKit"),
        .executableTarget(name: "Ox", dependencies: ["OxKit"]),
        .testTarget(name: "OxKitTests", dependencies: ["OxKit"], exclude: ["Fixtures"]),
    ]
)
