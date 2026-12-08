import AppKit
import ApplicationServices
import Foundation

// Accessibility helper for scripts/screenshots.py. Drives Ox.app from outside
// without adding screenshot hooks to the app.
//
// Commands, each waiting up to 8 seconds for the element it names:
//   ax window <pid> [title-substring]   prints the window's ID and frame
//   ax click-id <pid> <identifier> [index]
//   ax mouse-click-id <pid> <identifier> [index]
//   ax menu-id <pid> <identifier> [index]   opens the element's context menu
//   ax click-label <pid> <label> [index]
//   ax wait <pid> <label>
//   ax type <pid> <text>
//   ax shortcut <pid> <key> [command|shift|option|control ...]
//   ax scroll <pid> <points>   at the window's middle; positive scrolls up
//   ax dump <pid>

func axValue<T>(_ el: AXUIElement, _ attr: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &value) == .success else { return nil }
    return value as? T
}

func axString(_ el: AXUIElement, _ attr: String) -> String {
    axValue(el, attr) ?? ""
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    var result: [AXUIElement] = []
    if let kids: [AXUIElement] = axValue(el, kAXChildrenAttribute) {
        result.append(contentsOf: kids)
    }
    if let toolbar: AXUIElement = axValue(el, "AXToolbar") {
        result.append(toolbar)
    }
    return result
}

func walk(_ root: AXUIElement, _ visit: (AXUIElement) -> Void) {
    var stack = [root]
    var seen = Set<CFHashCode>()
    while let el = stack.popLast() {
        let h = CFHash(el)
        if !seen.insert(h).inserted { continue }
        visit(el)
        for child in axChildren(el).reversed() {
            stack.append(child)
        }
    }
}

func appElement(_ pid: pid_t) -> AXUIElement {
    AXUIElementCreateApplication(pid)
}

func appWindows(_ pid: pid_t) -> [AXUIElement] {
    let app = appElement(pid)
    return axValue(app, kAXWindowsAttribute) ?? []
}

func activate(_ pid: pid_t) {
    NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
}

func findAll(_ pid: pid_t, matching predicate: (AXUIElement) -> Bool) -> [AXUIElement] {
    var matches: [AXUIElement] = []
    for win in appWindows(pid) {
        walk(win) { el in
            if predicate(el) { matches.append(el) }
        }
    }
    return matches
}

func waitFor(_ timeout: TimeInterval = 8, _ find: () -> AXUIElement?) -> AXUIElement? {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if let el = find() { return el }
        Thread.sleep(forTimeInterval: 0.1)
    }
    return nil
}

func elementCenter(_ el: AXUIElement) -> CGPoint? {
    var posRef: CFTypeRef?
    var sizeRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posRef) == .success,
          AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeRef) == .success,
          let posVal = posRef, let sizeVal = sizeRef
    else { return nil }
    var pos = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(posVal as! AXValue, .cgPoint, &pos),
          AXValueGetValue(sizeVal as! AXValue, .cgSize, &size),
          size.width > 0, size.height > 0
    else { return nil }
    return CGPoint(x: pos.x + size.width / 2, y: pos.y + size.height / 2)
}

func mouseClick(_ point: CGPoint) {
    let src = CGEventSource(stateID: .hidSystemState)
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        if let ev = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: point, mouseButton: .left) {
            ev.post(tap: .cghidEventTap)
        }
        Thread.sleep(forTimeInterval: 0.03)
    }
}

func press(_ el: AXUIElement) -> Bool {
    if AXUIElementPerformAction(el, kAXPressAction as CFString) == .success {
        return true
    }
    if let center = elementCenter(el) {
        mouseClick(center)
        return true
    }
    return false
}

func window(_ pid: pid_t, titleContains: String?) -> [String: Any]? {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    let windows = list.filter { info in
        guard let owner = info[kCGWindowOwnerPID as String] as? Int, owner == Int(pid),
              let layer = info[kCGWindowLayer as String] as? Int, layer == 0,
              let bounds = info[kCGWindowBounds as String] as? [String: Any],
              let w = bounds["Width"] as? Double, let h = bounds["Height"] as? Double,
              w > 50, h > 50
        else { return false }
        if let sub = titleContains, !sub.isEmpty {
            let name = (info[kCGWindowName as String] as? String) ?? ""
            return name.localizedCaseInsensitiveContains(sub)
        }
        return true
    }
    if let sub = titleContains, !sub.isEmpty {
        return windows.first
    }
    return windows.max { a, b in
        let ha = (a[kCGWindowBounds as String] as? [String: Any])?["Height"] as? Double ?? 0
        let hb = (b[kCGWindowBounds as String] as? [String: Any])?["Height"] as? Double ?? 0
        return ha < hb
    }
}

func labeled(_ pid: pid_t, _ target: String, _ index: Int) -> AXUIElement? {
    waitFor(8, {
        let all = findAll(pid) { el in
            [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXValueAttribute]
                .contains { axString(el, $0) == target }
        }
        return index < all.count ? all[index] : nil
    })
}

func identified(_ pid: pid_t, _ target: String, _ index: Int) -> AXUIElement? {
    waitFor(8, {
        let all = findAll(pid) { axString($0, kAXIdentifierAttribute) == target }
        return index < all.count ? all[index] : nil
    })
}

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
    "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
    "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "l": 37,
    "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
    ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "escape": 53,
    "left": 123, "right": 124, "down": 125, "up": 126,
]

// Global focus can be stolen by a system dialog even after activate(). Never
// send keyboard input unless both AppKit and Accessibility confirm the target
// owns focus, and address the event to that process rather than the HID tap.
func focusedWindow(_ pid: pid_t) -> AXUIElement? {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          let app: AXUIElement = axValue(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute),
          CFEqual(app, appElement(pid)),
          let window: AXUIElement = axValue(app, kAXFocusedWindowAttribute)
    else { return nil }
    return window
}

func sendShortcut(_ pid: pid_t, _ key: String, modifiers: [String]) -> Bool {
    guard let code = keyCodes[key.lowercased()] else {
        fputs("ax: unknown key \(key)\n", stderr)
        exit(2)
    }
    var flags: CGEventFlags = []
    for mod in modifiers {
        switch mod.lowercased() {
        case "command", "cmd": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "option", "alt": flags.insert(.maskAlternate)
        case "control", "ctrl": flags.insert(.maskControl)
        default:
            fputs("ax: unknown modifier \(mod)\n", stderr)
            exit(2)
        }
    }
    let src = CGEventSource(stateID: .hidSystemState)
    if let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true),
       let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false) {
        down.flags = flags
        up.flags = flags
        guard focusedWindow(pid) != nil else { return false }
        down.postToPid(pid)
        Thread.sleep(forTimeInterval: 0.03)
        // Key-up goes to the same process even if key-down changed focus.
        up.postToPid(pid)
        return true
    }
    return false
}

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2, let pid = pid_t(args[1]) else {
    fputs("usage: ax <command> <pid> [args...]\n", stderr)
    exit(2)
}

let target = args.count >= 3 ? args[2] : ""
let index = args.count >= 4 ? (Int(args[3]) ?? 0) : 0

func fail(_ message: String) -> Never {
    fputs("ax: \(message)\n", stderr)
    exit(1)
}

switch args[0] {
case "window":
    if let info = window(pid, titleContains: args.count >= 3 ? args[2] : nil),
       let wid = info[kCGWindowNumber as String] as? Int,
       let b = info[kCGWindowBounds as String] as? [String: Any],
       let x = b["X"] as? Double, let y = b["Y"] as? Double,
       let w = b["Width"] as? Double, let h = b["Height"] as? Double {
        print(wid, Int(x), Int(y), Int(w), Int(h))
    }

case "click-id":
    activate(pid)
    guard let el = identified(pid, target, index) else { fail("identifier not found: \(target)[\(index)]") }
    if !press(el) { fail("could not press identifier: \(target)") }

case "mouse-click-id":
    activate(pid)
    guard let el = identified(pid, target, index), let center = elementCenter(el) else {
        fail("identifier not found or has no frame: \(target)[\(index)]")
    }
    mouseClick(center)

case "menu-id":
    activate(pid)
    guard let el = identified(pid, target, index), let center = elementCenter(el) else {
        fail("identifier not found or has no frame: \(target)[\(index)]")
    }
    // SwiftUI rows can accept AXShowMenu without actually showing a menu.
    // Right-click their accessible frame instead, only while it belongs to
    // the focused capture app.
    let source = CGEventSource(stateID: .hidSystemState)
    for type in [CGEventType.mouseMoved, .rightMouseDown, .rightMouseUp] {
        if type != .rightMouseUp {
            var hit: AXUIElement?
            var owner: pid_t = 0
            guard focusedWindow(pid) != nil,
                  AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(center.x), Float(center.y), &hit) == .success,
                  let hit, AXUIElementGetPid(hit, &owner) == .success, owner == pid
            else { fail("capture app does not own the menu target") }
        }
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: center, mouseButton: .right) else {
            fail("could not make right-click event")
        }
        event.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
    }

case "click-label":
    activate(pid)
    guard let el = labeled(pid, target, index) else { fail("label not found: \(target)[\(index)]") }
    if !press(el) { fail("could not press label: \(target)") }

case "wait":
    if labeled(pid, target, 0) == nil { fail("label not found: \(target)") }

case "shortcut":
    guard args.count >= 3 else { exit(2) }
    activate(pid)
    Thread.sleep(forTimeInterval: 0.1)
    guard sendShortcut(pid, args[2], modifiers: Array(args.dropFirst(3))) else {
        fail("capture app does not own keyboard focus")
    }

case "type":
    guard args.count >= 3 else { exit(2) }
    activate(pid)
    // The lowest text area or field in the focused window: the composer's
    // editor, or a Settings field.
    guard let el = waitFor(8, {
        guard let focused = focusedWindow(pid) else { return nil }
        var fields: [AXUIElement] = []
        walk(focused) { el in
            let role = axString(el, kAXRoleAttribute)
            if role == kAXTextAreaRole || role == kAXTextFieldRole { fields.append(el) }
        }
        return fields.max { (elementCenter($0)?.y ?? 0) < (elementCenter($1)?.y ?? 0) }
    }) else { fail("text area not found") }
    guard focusedWindow(pid) != nil else { fail("capture app does not own keyboard focus") }
    AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    Thread.sleep(forTimeInterval: 0.1)
    guard focusedWindow(pid) != nil,
          let focused: AXUIElement = axValue(appElement(pid), kAXFocusedUIElementAttribute),
          CFEqual(focused, el)
    else { fail("capture text field does not own keyboard focus") }
    let pb = NSPasteboard.general
    let saved = pb.string(forType: .string)
    pb.clearContents()
    pb.setString(args[2], forType: .string)
    let pasted = sendShortcut(pid, "v", modifiers: ["command"])
    Thread.sleep(forTimeInterval: 0.15)
    pb.clearContents()
    if let saved { pb.setString(saved, forType: .string) }
    guard pasted else { fail("capture app lost keyboard focus before paste") }

case "scroll":
    guard let points = Int32(target) else { exit(2) }
    activate(pid)
    guard let win = appWindows(pid).first,
          let posVal: AXValue = axValue(win, kAXPositionAttribute),
          let sizeVal: AXValue = axValue(win, kAXSizeAttribute)
    else { fail("window not found") }
    var pos = CGPoint.zero
    var size = CGSize.zero
    AXValueGetValue(posVal, .cgPoint, &pos)
    AXValueGetValue(sizeVal, .cgSize, &size)
    let point = CGPoint(x: pos.x + size.width * 0.6, y: pos.y + size.height * 0.5)
    let src = CGEventSource(stateID: .hidSystemState)
    CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?
        .post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.1)
    let step: Int32 = points > 0 ? 40 : -40
    for _ in 0..<max(1, abs(points) / 40) {
        CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: step, wheel2: 0, wheel3: 0)?
            .post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.016)
    }

case "dump":
    for (i, win) in appWindows(pid).enumerated() {
        print("=== Window \(i): \(axString(win, kAXTitleAttribute)) ===")
        walk(win) { el in
            let role = axString(el, kAXRoleAttribute)
            let ident = axString(el, kAXIdentifierAttribute)
            let title = axString(el, kAXTitleAttribute)
            let desc = axString(el, kAXDescriptionAttribute)
            let val = axString(el, kAXValueAttribute)
            if !ident.isEmpty || !title.isEmpty || !desc.isEmpty || role == kAXTextAreaRole || role == kAXButtonRole || role == kAXCheckBoxRole {
                print("\(role) | id=\(ident) | title=\(title) | desc=\(desc) | val=\(val.prefix(40))")
            }
        }
    }

default:
    fputs("ax: unknown command \(args[0])\n", stderr)
    exit(2)
}
