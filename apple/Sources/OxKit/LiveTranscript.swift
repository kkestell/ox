import Observation

// A row keeps its identity while its text grows or its tool settles. The
// transcript view reads the row list; each row view reads its own (and its
// predecessor's) contents.
@MainActor
@Observable
public final class LiveRow: Identifiable {
    public let id: Int
    public fileprivate(set) var value: Row

    fileprivate init(_ row: Row) {
        id = row.id
        value = row
    }

    public var kind: Row.Kind { value.kind }
}

// The decoded transcript stays a value, so history can be built off the main
// thread. This main-thread projection publishes only changes to the reducer's
// rows and metadata, rather than invalidating every reader of the transcript.
@MainActor
@Observable
public final class LiveTranscript {
    @ObservationIgnored private var model: Transcript
    public private(set) var rows: [LiveRow]
    public private(set) var queued: [Input]
    public private(set) var approvals: [Approval]
    public private(set) var settings: Settings
    public private(set) var usage: [UsageWindow]
    public private(set) var context: ContextUsage?
    public private(set) var followUps: [FollowUp]
    public private(set) var processes: [ShellProcess]
    // toolRunning is whether a tool call has no result yet in this turn.
    public private(set) var toolRunning: Bool

    public init(_ model: Transcript = Transcript()) {
        self.model = model
        rows = model.rows.map(LiveRow.init)
        queued = model.queued
        approvals = model.approvals
        settings = model.settings
        usage = model.usage
        context = model.context
        followUps = model.followUps
        processes = model.processes
        toolRunning = !model.unfinished.isEmpty
    }

    func configure(_ settings: Settings) {
        model.settings = settings
        if self.settings != settings { self.settings = settings }
    }

    func setFollowUps(_ followUps: [FollowUp]) {
        model.followUps = followUps
        if self.followUps != followUps { self.followUps = followUps }
    }

    func apply(_ updates: [Update]) {
        var first = model.rows.count
        for update in updates { first = min(first, model.apply(update)) }
        // The reducer preserves row IDs when it replaces a streaming tail.
        // Publish new contents before changing the list of row identities.
        var i = first
        while i < min(rows.count, model.rows.count), rows[i].id == model.rows[i].id {
            if rows[i].value != model.rows[i] { rows[i].value = model.rows[i] }
            i += 1
        }
        if i != rows.count || i != model.rows.count {
            rows.replaceSubrange(i..., with: model.rows[i...].map(LiveRow.init))
        }
        if queued != model.queued { queued = model.queued }
        if approvals != model.approvals { approvals = model.approvals }
        if usage != model.usage { usage = model.usage }
        if context != model.context { context = model.context }
        if processes != model.processes { processes = model.processes }
        if toolRunning == model.unfinished.isEmpty { toolRunning = !model.unfinished.isEmpty }
    }
}
