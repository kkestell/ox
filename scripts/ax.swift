import AppKit
import ApplicationServices
import Foundation

// Accessibility helper for scripts/screenshots.py. Drives Ox.app from outside
// without adding screenshot hooks to the app.
//
// Commands:
//   ax window-id <pid> [title-substring]
//   ax click-id <pid> <identifier> [index]
//   ax click-label <pid> <label> [index]
//   ax focus-editor <pid>
//   ax type <pid> <text>
//   ax shortcut <pid> <key> [command|shift|option|control ...]
//   ax scroll <pid> <points> [x-fraction y-fraction]   (positive scrolls up)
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

func windowID(_ pid: pid_t, titleContains: String?) -> Int? {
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
        return windows.first?[kCGWindowNumber as String] as? Int
    }
    let best = windows.max { a, b in
        let ha = (a[kCGWindowBounds as String] as? [String: Any])?["Height"] as? Double ?? 0
        let hb = (b[kCGWindowBounds as String] as? [String: Any])?["Height"] as? Double ?? 0
        return ha < hb
    }
    return best?[kCGWindowNumber as String] as? Int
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

func sendShortcut(_ key: String, modifiers: [String]) {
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
        down.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
        up.post(tap: .cghidEventTap)
    }
}

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2, let pid = pid_t(args[1]) else {
    fputs("usage: ax <command> <pid> [args...]\n", stderr)
    exit(2)
}

switch args[0] {
case "window-id":
    let sub = args.count >= 3 ? args[2] : nil
    if let wid = windowID(pid, titleContains: sub) {
        print(wid)
    }

case "click-id":
    guard args.count >= 3 else { exit(2) }
    let target = args[2]
    let index = args.count >= 4 ? (Int(args[3]) ?? 0) : 0
    activate(pid)
    guard let el = waitFor(8, {
        let all = findAll(pid) { axString($0, kAXIdentifierAttribute) == target }
        return index < all.count ? all[index] : nil
    }) else {
        fputs("ax: identifier not found: \(target)[\(index)]\n", stderr)
        exit(1)
    }
    if !press(el) {
        fputs("ax: could not press identifier: \(target)\n", stderr)
        exit(1)
    }

case "mouse-click-id":
    guard args.count >= 3 else { exit(2) }
    let target = args[2]
    let index = args.count >= 4 ? (Int(args[3]) ?? 0) : 0
    activate(pid)
    guard let el = waitFor(8, {
        let all = findAll(pid) { axString($0, kAXIdentifierAttribute) == target }
        return index < all.count ? all[index] : nil
    }), let center = elementCenter(el) else {
        fputs("ax: identifier not found or has no frame: \(target)[\(index)]\n", stderr)
        exit(1)
    }
    mouseClick(center)

case "click-label":
    guard args.count >= 3 else { exit(2) }
    let target = args[2]
    let index = args.count >= 4 ? (Int(args[3]) ?? 0) : 0
    activate(pid)
    guard let el = waitFor(8, {
        let all = findAll(pid) { el in
            let title = axString(el, kAXTitleAttribute)
            let desc = axString(el, kAXDescriptionAttribute)
            let help = axString(el, kAXHelpAttribute)
            let val = axString(el, kAXValueAttribute)
            return title == target || desc == target || help == target || val == target
        }
        return index < all.count ? all[index] : nil
    }) else {
        fputs("ax: label not found: \(target)[\(index)]\n", stderr)
        exit(1)
    }
    if !press(el) {
        fputs("ax: could not press label: \(target)\n", stderr)
        exit(1)
    }

case "focus-editor":
    activate(pid)
    guard let el = waitFor(8, {
        findAll(pid) { axString($0, kAXRoleAttribute) == kAXTextAreaRole }
            .max { (elementCenter($0)?.y ?? 0) < (elementCenter($1)?.y ?? 0) }
    }) else {
        fputs("ax: text area not found\n", stderr)
        exit(1)
    }
    if let center = elementCenter(el) {
        mouseClick(center)
    }
    AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)

case "shortcut":
    guard args.count >= 3 else { exit(2) }
    activate(pid)
    Thread.sleep(forTimeInterval: 0.1)
    sendShortcut(args[2], modifiers: Array(args.dropFirst(3)))

case "type":
    guard args.count >= 3 else { exit(2) }
    activate(pid)
    guard let el = waitFor(8, {
        findAll(pid) { axString($0, kAXRoleAttribute) == kAXTextAreaRole }
            .max { (elementCenter($0)?.y ?? 0) < (elementCenter($1)?.y ?? 0) }
    }) else {
        fputs("ax: text area not found\n", stderr)
        exit(1)
    }
    if let center = elementCenter(el) {
        mouseClick(center)
    }
    AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    Thread.sleep(forTimeInterval: 0.1)
    let pb = NSPasteboard.general
    let saved = pb.string(forType: .string)
    pb.clearContents()
    pb.setString(args[2], forType: .string)
    sendShortcut("v", modifiers: ["command"])
    Thread.sleep(forTimeInterval: 0.15)
    pb.clearContents()
    if let saved { pb.setString(saved, forType: .string) }

case "scroll":
    guard args.count >= 3, let points = Int32(args[2]) else { exit(2) }
    let fx = args.count >= 5 ? Double(args[3]) ?? 0.6 : 0.6
    let fy = args.count >= 5 ? Double(args[4]) ?? 0.5 : 0.5
    activate(pid)
    guard let win = appWindows(pid).first,
          let posVal: AXValue = axValue(win, kAXPositionAttribute),
          let sizeVal: AXValue = axValue(win, kAXSizeAttribute)
    else {
        fputs("ax: window not found\n", stderr)
        exit(1)
    }
    var pos = CGPoint.zero
    var size = CGSize.zero
    AXValueGetValue(posVal, .cgPoint, &pos)
    AXValueGetValue(sizeVal, .cgSize, &size)
    let point = CGPoint(x: pos.x + size.width * fx, y: pos.y + size.height * fy)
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
