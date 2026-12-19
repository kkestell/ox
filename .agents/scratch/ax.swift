// Reads and drives the Mac Ox app's accessibility tree, including the
// attributed descriptions SwiftUI gives its controls, which System Events
// cannot read. Usage: swift ax.swift PID ACTION [ARG]
//   dump [TEXT]    every element (role, name, identifier, value,
//                  placeholder, enabled) whose line contains TEXT
//   press NAME     AXPress the first element named NAME
//   menu NAME      AXShowMenu on the first element named NAME
import ApplicationServices
import Foundation

let args = CommandLine.arguments
let app = AXUIElementCreateApplication(pid_t(args[1])!)

func value(_ element: AXUIElement, _ name: String) -> Any? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func string(_ element: AXUIElement, _ name: String) -> String? {
    switch value(element, name) {
    case let text as String: return text.isEmpty ? nil : text
    case let text as NSAttributedString: return text.string.isEmpty ? nil : text.string
    case let number as NSNumber: return number.stringValue
    default: return nil
    }
}

func name(_ element: AXUIElement) -> String? {
    string(element, "AXDescription") ?? string(element, "AXAttributedDescription") ?? string(element, "AXTitle")
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    (value(element, "AXChildren") as? [AXUIElement]) ?? []
}

func walk(_ element: AXUIElement, _ visit: (AXUIElement) -> Bool) -> Bool {
    if visit(element) { return true }
    for child in children(element) where walk(child, visit) { return true }
    return false
}

func line(_ element: AXUIElement) -> String {
    var parts = [string(element, "AXRole") ?? "?"]
    if let name = name(element) { parts.append("name=\(name.prefix(100))") }
    for attribute in ["AXIdentifier", "AXValue", "AXPlaceholderValue", "AXEnabled"] {
        if let text = string(element, attribute) { parts.append("\(attribute.dropFirst(2))=\(text.prefix(100))") }
    }
    return parts.joined(separator: " ")
}

func first(_ wanted: String) -> AXUIElement? {
    var found: AXUIElement?
    _ = walk(app) { element in
        guard name(element) == wanted || string(element, "AXIdentifier") == wanted else { return false }
        found = element
        return true
    }
    return found
}

switch args[2] {
case "dump":
    let filter = args.count > 3 ? args[3] : ""
    _ = walk(app) { element in
        let text = line(element)
        if filter.isEmpty || text.contains(filter) { print(text) }
        return false
    }
case "press", "menu":
    guard let element = first(args[3]) else {
        print("no element named \(args[3])")
        exit(1)
    }
    let result = AXUIElementPerformAction(element, (args[2] == "press" ? "AXPress" : "AXShowMenu") as CFString)
    print(result == .success ? "\(args[2]) \(args[3])" : "failed: \(result.rawValue)")
case "rightclick":
    // A SwiftUI row answers no AXShowMenu, so a right-click at its center
    // opens its context menu.
    guard let element = first(args[3]),
        let position = value(element, "AXPosition"), let size = value(element, "AXSize")
    else {
        print("no element named \(args[3])")
        exit(1)
    }
    var point = CGPoint.zero
    var extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &point)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    let center = CGPoint(x: point.x + extent.width / 2, y: point.y + extent.height / 2)
    for type in [CGEventType.rightMouseDown, .rightMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: center, mouseButton: .right)?.post(tap: .cghidEventTap)
    }
    print("rightclick \(args[3])")
default:
    print("unknown action")
    exit(1)
}
