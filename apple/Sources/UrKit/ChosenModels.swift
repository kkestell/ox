import Foundation

/// The models the user chose for one purpose, while the settings show them.
public struct ChosenModels: Sendable, Equatable {
    /// Those `urd` had when the settings opened, or `nil` until it says.
    fileprivate(set) var saved: [HarnessModel]?
    /// Those chosen now, each at the efforts chosen.
    fileprivate(set) var ticked: [HarnessModel] = []
    /// What to return to if `urd` refuses the change on its way, or `nil` if none is.
    private var before: [HarnessModel]?
    /// Why they can't be read or the last change was not saved.
    public private(set) var error: String?

    /// Whether the user can change them.
    public var known: Bool { saved != nil }

    /// A model to choose.
    public struct Row: Sendable, Equatable, Identifiable {
        public let model: HarnessModel
        /// Whether it was chosen before, but its harness no longer offers it.
        public let gone: Bool
        public var id: String { model.id }
    }

    public func has(_ model: HarnessModel) -> Bool { ticked.contains { $0.same(as: model) } }

    public func has(_ effort: Choice, of model: HarnessModel) -> Bool {
        ticked.first { $0.same(as: model) }?.efforts.contains { $0.value == effort.value } == true
    }

    /// The models of `harness` to choose from: those chosen when the settings opened, then the
    /// others it offers in its own order. Choosing one moves none. Only those whose name and ID
    /// together have every word of `filter`.
    public func rows(_ harness: String, offer: Offered?, matching filter: String) -> [Row] {
        let offered = (offer?.models ?? []).map {
            HarnessModel(harness: harness, id: $0.id, name: $0.name, efforts: $0.efforts)
        }
        var known = false
        if case .offered = offer { known = true }
        let first = (saved ?? []).filter { $0.harness == harness }.map { model in
            let current = offered.first { $0.same(as: model) }
            return Row(model: current ?? model, gone: known && current == nil)
        }
        let rest = offered.filter { model in !first.contains { $0.model.same(as: model) } }
        let words = filter.lowercased().split(whereSeparator: \.isWhitespace)
        return (first + rest.map { Row(model: $0, gone: false) }).filter { row in
            let text = "\(row.model.name) \(row.model.id)".lowercased()
            return words.allSatisfy { text.contains($0) }
        }
    }

    /// Chooses `model` at every effort it takes, or no longer.
    mutating func toggle(_ model: HarnessModel) {
        begin()
        if has(model) { ticked.removeAll { $0.same(as: model) } } else { ticked.append(model) }
    }

    /// Chooses `effort` of `model`, which is chosen, or no longer. A model without its last effort is
    /// no longer chosen.
    mutating func toggle(_ effort: Choice, of model: HarnessModel) {
        guard let index = ticked.firstIndex(where: { $0.same(as: model) }) else { return }
        begin()
        let efforts = model.efforts.filter { ($0.value == effort.value) != has($0, of: model) }
        if efforts.isEmpty {
            ticked.remove(at: index)
        } else {
            ticked[index] = HarnessModel(harness: model.harness, id: model.id, name: model.name, efforts: efforts)
        }
    }

    /// Whether a change is on its way. They go one at a time.
    var saving: Bool { before != nil }

    private mutating func begin() {
        before = ticked
        error = nil
    }

    mutating func settle(read models: [HarnessModel]) { self = ChosenModels(saved: models, ticked: models) }

    mutating func settle(accepted: Bool, _ message: String? = nil) {
        if !accepted, let before { ticked = before }
        before = nil
        error = message
    }

    public init() {}

    private init(saved: [HarnessModel], ticked: [HarnessModel]) {
        self.saved = saved
        self.ticked = ticked
    }
}

extension HarnessModel {
    fileprivate func same(as other: HarnessModel) -> Bool { harness == other.harness && id == other.id }
}
