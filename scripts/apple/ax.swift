// ax reads and drives a running Ur.app through the Accessibility API, to
// check the UI as text rather than screenshots. It targets the app dev.py
// opens unless --app names another bundle ID.
//
//   swift scripts/apple/ax.swift tree [TEXT]
//       prints every element, or those whose identifier, title, label, or
//       value contains TEXT, with its frame
//   swift scripts/apple/ax.swift press TEXT [--watch]
//       presses the first element whose identifier, title, or label is TEXT,
//       and with --watch prints where its top moves in the second after
import AppKit
import ApplicationServices

var args = Array(CommandLine.arguments.dropFirst())
var bundleID = "com.kkestell.ur.dev"
if let i = args.firstIndex(of: "--app"), i + 1 < args.count {
    bundleID = args[i + 1]
    args.removeSubrange(i...i + 1)
}
let watch = args.contains("--watch")
args.removeAll { $0 == "--watch" }

guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first else {
    fail("\(bundleID) is not running")
}
let root = AXUIElementCreateApplication(app.processIdentifier)

switch (args.first, args.count) {
case ("tree", 1), ("tree", 2):
    tree(root, depth: 0, filter: args.count == 2 ? args[1] : nil)
case ("press", 2):
    guard let element = first(root, named: args[1]) else { fail("no element is named \(args[1])") }
    let before = frame(element)
    AXUIElementPerformAction(element, kAXPressAction as CFString)
    guard watch, let before else { break }
    // Distinct offsets of the top from where it was, sampled every 10 ms.
    var offsets: [Int] = []
    for _ in 0..<100 {
        if let now = frame(element), offsets.last != Int(now.minY - before.minY) {
            offsets.append(Int(now.minY - before.minY))
        }
        Thread.sleep(forTimeInterval: 0.01)
    }
    print("top moved by: \(offsets.map(String.init).joined(separator: ", ")) points")
default:
    fail("usage: swift scripts/apple/ax.swift [--app BUNDLE_ID] tree [TEXT] | press TEXT [--watch]")
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("ax: \(message)\n".utf8))
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func text(_ element: AXUIElement, _ name: String) -> String {
    switch attribute(element, name) {
    case let string as String: string
    case let number as NSNumber: number.stringValue
    default: ""
    }
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

func frame(_ element: AXUIElement) -> CGRect? {
    guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute)
    else { return nil }
    var origin = CGPoint.zero, extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &origin)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    return CGRect(origin: origin, size: extent)
}

// names are the strings TEXT matches: identifier, title, and label.
func names(_ element: AXUIElement) -> [String] {
    [text(element, kAXIdentifierAttribute), text(element, kAXTitleAttribute), text(element, kAXDescriptionAttribute)]
}

func describe(_ element: AXUIElement) -> String {
    var line = text(element, kAXRoleAttribute)
    for (key, name) in [("id", kAXIdentifierAttribute), ("title", kAXTitleAttribute),
                        ("label", kAXDescriptionAttribute), ("value", kAXValueAttribute)] {
        let value = text(element, name)
        if !value.isEmpty { line += " \(key)=\(value.debugDescription)" }
    }
    if let f = frame(element) { line += " (\(Int(f.minX)), \(Int(f.minY)), \(Int(f.width))×\(Int(f.height)))" }
    return line
}

func tree(_ element: AXUIElement, depth: Int, filter: String?) {
    if filter.map({ f in (names(element) + [text(element, kAXValueAttribute)]).contains { $0.contains(f) } }) ?? true {
        print(String(repeating: "  ", count: depth) + describe(element))
    }
    for child in children(element) { tree(child, depth: depth + 1, filter: filter) }
}

func first(_ element: AXUIElement, named name: String) -> AXUIElement? {
    if names(element).contains(name) { return element }
    for child in children(element) {
        if let found = first(child, named: name) { return found }
    }
    return nil
}
