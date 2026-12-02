import Foundation
import Testing
@testable import OxKit

// Scratch is a temporary directory short enough for a socket path, removed
// when the test ends.
private final class Scratch {
    let path: String

    init() {
        var template = Array("/tmp/oxd-launcher.XXXXXX".utf8CString)
        precondition(mkdtemp(&template) != nil)
        path = String(decoding: template.dropLast().map(UInt8.init), as: UTF8.self)
    }

    deinit {
        try? FileManager.default.removeItem(atPath: path)
    }

    // script writes an executable shell script named name.
    func script(_ name: String, _ body: String) -> String {
        let file = path + "/" + name
        FileManager.default.createFile(
            atPath: file, contents: Data("#!/bin/sh\n\(body)\n".utf8), attributes: [.posixPermissions: 0o755])
        return file
    }
}

// serve listens on a Unix socket at path, standing in for oxd.
private func serve(_ path: String) -> Int32 {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8)) }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    precondition(fd >= 0 && bound == 0 && listen(fd, 1) == 0)
    return fd
}

// waitUntil waits for condition, which the main queue makes true, for at
// most a minute: the login shell reads the user's profile first.
@MainActor
private func waitUntil(_ condition: () -> Bool) async {
    let deadline = ContinuousClock.now + .seconds(60)
    while !condition(), ContinuousClock.now < deadline {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

@MainActor
@Suite struct DaemonLauncherTests {
    @Test func anExitBeforeAnsweringShowsItsStatusAndLastLogLine() async throws {
        let scratch = Scratch()
        let oxd = scratch.script(
            "oxd",
            """
            echo "args: $*"
            echo "pgid: $(ps -o pgid= -p $$)"
            echo "the marker line" >&2
            exit 3
            """)
        let socket = scratch.path + "/oxd.sock"
        let log = scratch.path + "/state/oxd.log"
        let launcher = DaemonLauncher()
        launcher.start(oxd: oxd, socket: socket, log: log, shell: "/bin/sh")
        guard case .starting = launcher.state else {
            Issue.record("the launcher did not start oxd: \(launcher.state)")
            return
        }
        await waitUntil { if case .failed = launcher.state { true } else { false } }

        let output = try String(contentsOfFile: log, encoding: .utf8)
        #expect(output.contains("args: -menu-bar -socket=\(socket)\n"))
        #expect(output.hasSuffix("the marker line\n"))
        let pgid = output.split(separator: "\n").first { $0.hasPrefix("pgid:") }
            .flatMap { pid_t($0.dropFirst("pgid:".count).trimmingCharacters(in: .whitespaces)) }
        #expect(pgid != nil && pgid != getpgrp())
        let mode = try FileManager.default.attributesOfItem(atPath: log)[.posixPermissions] as? Int
        #expect(mode == 0o600)

        do {
            _ = try await launcher.dial(path: socket)
            Issue.record("dial reached a socket nobody serves")
        } catch {
            #expect(error as? LaunchError == .failed("oxd exited with status 3: the marker line"))
        }
    }

    @Test func aSilentExitShowsNoLineFromAnEarlierRun() async throws {
        let scratch = Scratch()
        let oxd = scratch.script("oxd", "exit 4")
        let log = scratch.path + "/oxd.log"
        FileManager.default.createFile(atPath: log, contents: Data("an earlier run's line\n".utf8))
        let launcher = DaemonLauncher()
        launcher.start(oxd: oxd, socket: scratch.path + "/oxd.sock", log: log, shell: "/bin/sh")
        await waitUntil { if case .failed = launcher.state { true } else { false } }
        #expect(launcher.state == .failed("oxd exited with status 4"))
    }

    @Test func aStartedOxdThatHasNotAnsweredReportsStarting() async throws {
        let scratch = Scratch()
        let oxd = scratch.script("oxd", "exec /bin/sleep 600")
        let socket = scratch.path + "/oxd.sock"
        let launcher = DaemonLauncher()
        launcher.start(oxd: oxd, socket: socket, log: scratch.path + "/oxd.log", shell: "/bin/sh")
        guard case .starting(let pid) = launcher.state else {
            Issue.record("the launcher did not start oxd: \(launcher.state)")
            return
        }
        defer { kill(pid, SIGKILL) }
        do {
            _ = try await launcher.dial(path: socket)
            Issue.record("dial reached a socket nobody serves")
        } catch {
            #expect(error as? LaunchError == .starting)
        }
        #expect(launcher.state == .starting(pid))
    }

    @Test func anExitAfterAnsweringLeavesThePlainDialError() async throws {
        let scratch = Scratch()
        let oxd = scratch.script("oxd", "exec /bin/sleep 600")
        let socket = scratch.path + "/oxd.sock"
        let server = serve(socket)
        let launcher = DaemonLauncher()
        launcher.start(oxd: oxd, socket: socket, log: scratch.path + "/oxd.log", shell: "/bin/sh")
        guard case .starting(let pid) = launcher.state else {
            Issue.record("the launcher did not start oxd: \(launcher.state)")
            return
        }
        _ = try await launcher.dial(path: socket)
        #expect(launcher.state == .idle)

        kill(pid, SIGKILL)
        // The process is gone once the launcher has reaped it.
        await waitUntil { kill(pid, 0) != 0 && errno == ESRCH }
        #expect(kill(pid, 0) != 0)
        close(server)
        // A socket file left behind refuses the connection.
        await #expect {
            _ = try await launcher.dial(path: socket)
        } throws: { error in
            if case .notListening(socket)? = error as? DialError { true } else { false }
        }
        unlink(socket)

        await #expect {
            _ = try await launcher.dial(path: socket)
        } throws: { error in
            if case .notListening(socket)? = error as? DialError { true } else { false }
        }
        #expect(launcher.state == .idle)
    }
}
