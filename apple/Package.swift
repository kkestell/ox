// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "Ox",
    platforms: [.macOS(.v26), .iOS(.v18)],
    products: [.library(name: "OxKit", targets: ["OxKit"])],
    targets: [
        .target(name: "OxKit"),
        .executableTarget(name: "Ox", dependencies: ["OxKit"]),
        .testTarget(name: "OxKitTests", dependencies: ["OxKit"], exclude: ["Fixtures"]),
    ]
)
