#if os(macOS)
import Foundation

// DaemonLauncher starts oxd for Ox.app and dials it, reporting why a started
// oxd exited before it answered.
@MainActor
public final class DaemonLauncher {
    // State is idle while nothing was started or the started oxd has answered
    // a dial, starting from the start until a dial succeeds, and failed with
    // the reason when the start failed or the oxd exited before answering.
    public enum State: Equatable {
        case idle
        case starting(pid_t)
        case failed(String)
    }

    public private(set) var state: State = .idle
    // exit is the started oxd's process-exit source, which reaps it.
    private var exit: DispatchSourceProcess?

    public init() {}

    // start starts oxd through shell as a login, interactive shell, so oxd
    // gets the user's environment, serving socket and showing its menu bar
    // item. oxd runs in its own session with stdin on /dev/null and its
    // output appended to log, so it outlives the app.
    public func start(oxd: String, socket: String, log: String, shell: String? = loginShell()) {
        guard let shell else {
            state = .failed("cannot read the login shell")
            return
        }
        guard FileManager.default.isExecutableFile(atPath: oxd) else {
            state = .failed("oxd not found in Ox.app")
            return
        }
        for path in [oxd, socket] where path.contains("'") {
            state = .failed("cannot start oxd: \(path) contains a single quote")
            return
        }
        do {
            try FileManager.default.createDirectory(
                at: URL(filePath: log).deletingLastPathComponent(), withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
        } catch {
            state = .failed("cannot create oxd's log directory: \(error.localizedDescription)")
            return
        }
        // Each argument is single-quoted, which sh, bash, zsh, and fish all
        // accept. exec makes the shell become oxd, so pid is oxd's.
        let command = "exec '\(oxd)' '-menu-bar' '-socket=\(socket)'"
        // The log is kept across runs, so a failure reads only what this run
        // appends.
        let runStart = (try? FileManager.default.attributesOfItem(atPath: log)[.size] as? UInt64) ?? 0
        let pid: pid_t
        do {
            pid = try spawn([shell, "-l", "-i", "-c", command], log: log)
        } catch {
            state = .failed("cannot start oxd: \(error)")
            return
        }
        state = .starting(pid)
        let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        // The handler holds its source until it cancels it, which releases
        // the handler.
        source.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.exited(pid, source: source, log: log, from: runStart) }
        }
        exit = source
        source.resume()
    }

    // dial connects to oxd at path. A failed dial throws .starting while the
    // started oxd has not answered yet, why the start failed once it has
    // failed, and otherwise the dial's error.
    public func dial(path: String) async throws -> Connection {
        do {
            let connection = try await OxKit.dial(path: path)
            state = .idle
            return connection
        } catch {
            switch state {
            case .idle: throw error
            case .starting: throw LaunchError.starting
            case .failed(let reason): throw LaunchError.failed(reason)
            }
        }
    }

    // exited reaps pid and cancels its exit source. An exit before oxd
    // answered fails the start with its status and the last line it wrote to
    // log after offset, which says why.
    private func exited(_ pid: pid_t, source: any DispatchSourceProcess, log: String, from offset: UInt64) {
        var status: Int32 = 0
        while waitpid(pid, &status, 0) < 0 && errno == EINTR {}
        source.cancel()
        if exit === source { exit = nil }
        guard case .starting(pid) = state else { return }
        let signal = status & 0x7f
        var reason = signal == 0 ? "oxd exited with status \((status >> 8) & 0xff)" : "oxd exited on signal \(signal)"
        if let last = lastLine(of: log, from: offset) { reason += ": \(last)" }
        state = .failed(reason)
    }

    // spawn starts arguments in a new session, with stdin on /dev/null and
    // stdout and stderr appended to log.
    private func spawn(_ arguments: [String], log: String) throws -> pid_t {
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, log, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        posix_spawn_file_actions_adddup2(&actions, 1, 2)
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        // SETSID gives oxd its own session and process group, so no signal to
        // the app's group reaches it. CLOEXEC_DEFAULT keeps the app's other
        // descriptors out of oxd.
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT))
        let argv = arguments.map { strdup($0) } + [nil]
        defer { argv.forEach { free($0) } }
        var pid: pid_t = 0
        let status = posix_spawn(&pid, arguments[0], &actions, &attributes, argv, environ)
        guard status == 0 else { throw LaunchError.failed("\(arguments[0]): \(String(cString: strerror(status)))") }
        return pid
    }
}

// LaunchError is why a dial through the launcher failed: the oxd it started
// has not answered yet, or its start failed for reason.
public enum LaunchError: Error, Equatable, CustomStringConvertible {
    case starting
    case failed(String)

    public var description: String {
        switch self {
        case .starting: "oxd is starting"
        case .failed(let reason): reason
        }
    }
}

// loginShell is the user's login shell from the account record.
public func loginShell() -> String? {
    guard let entry = getpwuid(getuid()), let shell = entry.pointee.pw_shell else { return nil }
    return String(cString: shell)
}

// lastLine is the last non-empty line of the file at path after offset, read
// from at most its last few kilobytes.
private func lastLine(of path: String, from offset: UInt64) -> String? {
    guard let file = try? FileHandle(forReadingFrom: URL(filePath: path)) else { return nil }
    defer { try? file.close() }
    let end = (try? file.seekToEnd()) ?? 0
    try? file.seek(toOffset: max(offset, end > 4096 ? end - 4096 : 0))
    guard let data = try? file.readToEnd() else { return nil }
    return String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline).last.map(String.init)
}
#endif
