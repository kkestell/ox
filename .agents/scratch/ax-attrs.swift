// Prints every attribute of the first element whose identifier or name is
// ARG. Usage: swift ax-attrs.swift PID ARG
import ApplicationServices
import Foundation
let args = CommandLine.arguments
let app = AXUIElementCreateApplication(pid_t(args[1])!)
func value(_ e: AXUIElement, _ n: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil }
func text(_ v: CFTypeRef?) -> String? { switch v { case let s as String: s; case let a as NSAttributedString: a.string; case let n as NSNumber: n.stringValue; default: nil } }
func find(_ e: AXUIElement) -> AXUIElement? {
    if text(value(e, "AXIdentifier")) == args[2] || text(value(e, "AXDescription")) == args[2] || text(value(e, "AXAttributedDescription")) == args[2] { return e }
    for c in (value(e, "AXChildren") as? [AXUIElement]) ?? [] { if let f = find(c) { return f } }
    return nil
}
guard let e = find(app) else { print("not found"); exit(1) }
var names: CFArray?
AXUIElementCopyAttributeNames(e, &names)
for n in (names as? [String]) ?? [] { if let t = text(value(e, n)) { print("\(n)=\(t.prefix(150))") } }
