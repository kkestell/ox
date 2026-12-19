// swift-tools-version: 6.2
import PackageDescription

// grammars are the tree-sitter grammar packages Ox highlights with, by
// package name and product.
let grammars: [(package: String, product: String)] = [
    ("tree-sitter-swift", "TreeSitterSwift"),
    ("tree-sitter-go", "TreeSitterGo"),
    ("tree-sitter-python", "TreeSitterPython"),
    ("tree-sitter-javascript", "TreeSitterJavaScript"),
    ("tree-sitter-typescript", "TreeSitterTypeScript"),
    ("tree-sitter-json", "TreeSitterJSON"),
    ("tree-sitter-bash", "TreeSitterBash"),
    ("tree-sitter-rust", "TreeSitterRust"),
    ("tree-sitter-c", "TreeSitterC"),
    ("tree-sitter-cpp", "TreeSitterCPP"),
    ("tree-sitter-html", "TreeSitterHTML"),
    ("tree-sitter-css", "TreeSitterCSS"),
    ("tree-sitter-ruby", "TreeSitterRuby"),
    ("tree-sitter-java", "TreeSitterJava"),
    ("tree-sitter-yaml", "TreeSitterYAML"),
    ("tree-sitter-toml", "TreeSitterTOML"),
]

let package = Package(
    name: "Ox",
    platforms: [.macOS(.v26), .iOS(.v26)],
    products: [.library(name: "OxKit", targets: ["OxKit"])],
    dependencies: [
        // Neon's main branch requires SwiftTreeSitter's; Package.resolved
        // pins both.
        .package(url: "https://github.com/ChimeHQ/Neon", branch: "main"),
        .package(url: "https://github.com/ChimeHQ/SwiftTreeSitter", branch: "main"),
        .package(url: "https://github.com/alex-pinkus/tree-sitter-swift", exact: "0.7.4-with-generated-files"),
        .package(url: "https://github.com/tree-sitter/tree-sitter-go", .upToNextMinor(from: "0.25.0")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-python", .upToNextMinor(from: "0.23.6")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-javascript", .upToNextMinor(from: "0.23.1")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-typescript", .upToNextMinor(from: "0.23.2")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-json", .upToNextMinor(from: "0.24.8")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-bash", .upToNextMinor(from: "0.25.1")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-rust", .upToNextMinor(from: "0.24.2")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-c", .upToNextMinor(from: "0.24.2")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-cpp", .upToNextMinor(from: "0.23.4")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-html", .upToNextMinor(from: "0.23.2")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-css", .upToNextMinor(from: "0.23.2")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-ruby", .upToNextMinor(from: "0.23.1")),
        .package(url: "https://github.com/tree-sitter/tree-sitter-java", .upToNextMinor(from: "0.23.5")),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-yaml", exact: "0.7.0"),
        .package(url: "https://github.com/tree-sitter-grammars/tree-sitter-toml", .upToNextMinor(from: "0.7.0")),
    ],
    targets: [
        .target(
            name: "OxKit",
            dependencies: [
                .product(name: "Neon", package: "Neon"),
                .product(name: "SwiftTreeSitter", package: "SwiftTreeSitter"),
            ] + grammars.map { .product(name: $0.product, package: $0.package) }),
        .executableTarget(name: "Ox", dependencies: ["OxKit"]),
        .testTarget(name: "OxKitTests", dependencies: ["OxKit"], exclude: ["Fixtures"]),
    ]
)
