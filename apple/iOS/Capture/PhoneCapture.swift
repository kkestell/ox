import XCTest

// PhoneCapture drives Ox in the iPhone Simulator for scripts/screenshots.py,
// which serves each scene and takes the screenshots. The runner asks the
// script for a plan, launches Ox on the plan's pairing, performs its actions,
// and reports each step, so the script captures only once Ox has settled.
// A failed step reports the failure and the runner moves on to the next plan.
final class PhoneCapture: XCTestCase {
    func testCapture() throws {
        let host = try XCTUnwrap(
            ProcessInfo.processInfo.environment["OX_CAPTURE"].flatMap(URL.init(string:)),
            "run scripts/screenshots.py")
        let script = Script(host: host)
        while let plan = try script.next() {
            let app = XCUIApplication()
            app.launchArguments = ["-pairing", plan.pairing] + (plan.select.map { ["-select", $0] } ?? [])
            app.launch()
            do {
                try script.post("launched")
                for action in plan.actions {
                    try perform(action, in: app)
                    try script.post("settled")
                }
                try script.post("ready")
            } catch {
                try script.post("failed", body: ["error": "\(error)"])
            }
            app.terminate()
        }
    }

    // perform runs one action: its kind, then a target or text, then for a
    // target an optional index among the elements it names.
    private func perform(_ action: [Argument], in app: XCUIApplication) throws {
        guard action.count <= 3, case .text(let kind)? = action.first else { throw Failure("bad action \(action)") }
        var text: String?
        if action.count > 1, case .text(let t) = action[1] { text = t }
        var index = 0
        if action.count > 2, case .number(let n) = action[2] { index = n }
        switch (kind, text) {
        case ("tap", let target?):
            try find(target, index, in: app).tap()
        case ("long-press", let target?):
            try find(target, index, in: app).press(forDuration: 1)
        case ("wait", let target?):
            _ = try find(target, index, in: app)
        case ("type", let text?):
            let prompt = app.textViews["prompt"]
            guard prompt.waitForExistence(timeout: 10) else { throw Failure("no prompt") }
            prompt.tap()
            prompt.typeText(text)
        case ("swipe-down", nil):
            app.swipeDown()
        default:
            throw Failure("unknown action \(action)")
        }
    }

    // find waits for the index-th element whose identifier or label is target.
    private func find(_ target: String, _ index: Int, in app: XCUIApplication) throws -> XCUIElement {
        let element = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ OR label == %@", target, target))
            .element(boundBy: index)
        guard element.waitForExistence(timeout: 10) else { throw Failure("no element \(target) [\(index)]") }
        return element
    }
}

struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

// Argument is one argument of an action: a string or a number.
enum Argument: Decodable {
    case text(String)
    case number(Int)

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) { self = .number(n) } else { self = .text(try c.decode(String.self)) }
    }
}

// Plan is one scene's capture: the pairing to launch Ox on, the session to
// select, and the actions to perform.
struct Plan: Decodable {
    let pairing: String
    let select: String?
    let actions: [[Argument]]
}

// Script is scripts/screenshots.py, reached over HTTP.
struct Script {
    let host: URL

    // next returns the next scene's plan, or nil after the last one.
    func next() throws -> Plan? {
        let data = try request("GET", "next")
        return data.isEmpty ? nil : try JSONDecoder().decode(Plan.self, from: data)
    }

    // post reports a step and waits until the script has acted on it.
    func post(_ step: String, body: [String: String] = [:]) throws {
        _ = try request("POST", step, body: try JSONEncoder().encode(body))
    }

    private func request(_ method: String, _ path: String, body: Data? = nil) throws -> Data {
        var request = URLRequest(url: host.appending(path: path), timeoutInterval: 120)
        request.httpMethod = method
        request.httpBody = body
        let box = Box()
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { data, response, error in
            box.result = (data, response as? HTTPURLResponse, error)
            done.signal()
        }.resume()
        done.wait()
        let (data, response, error) = box.result
        if let error { throw error }
        guard let data, let response else { throw Failure("no reply from scripts/screenshots.py") }
        guard response.statusCode == 200 else {
            throw Failure("\(path): \(String(decoding: data, as: UTF8.self))")
        }
        return data
    }
}

private final class Box: @unchecked Sendable {
    var result: (Data?, HTTPURLResponse?, Error?) = (nil, nil, nil)
}
