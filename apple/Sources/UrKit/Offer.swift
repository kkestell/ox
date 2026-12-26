import Foundation

/// What a harness answers when asked which models it offers.
public enum Offered: Sendable, Equatable {
    case asking
    case offered([Model])
    case failed(String)

    var models: [Model] {
        if case .offered(let models) = self { models } else { [] }
    }
}

/// A model and an effort, by their IDs, or neither until they are known.
public struct Picks: Sendable, Hashable, Codable {
    public internal(set) var model: String?
    public internal(set) var effort: String?

    /// Values by setting ID.
    var settings: [String: String] {
        ["model": model, "effort": effort].compactMapValues { $0 }
    }
}

/// What to run on of `models`: the model wanted, or the first if it isn't among them, on the effort
/// wanted if the model takes it, or else the model's first. Nothing for a harness that offers no
/// choice.
func picks(of models: [Model], wanted: Picks) -> Picks {
    guard let model = models.first(where: { $0.id == wanted.model }) ?? models.first else { return Picks() }
    let effort = model.efforts.first { $0.value == wanted.effort } ?? model.efforts.first
    return Picks(model: model.id, effort: effort?.value)
}

/// The model picked, if the harness no longer offers it.
func missingModel(_ offer: Offered?, _ picks: Picks) -> String? {
    guard case .offered(let models)? = offer, let model = picks.model else { return nil }
    return models.contains { $0.id == model } ? nil : model
}

/// What the user last picked for a session of their own on `harness`.
func lastPicks(_ sessions: some Sequence<Session>, harness: String) -> Picks {
    let last = sessions.filter { $0.harness == harness && $0.parent == nil }.max { $0.number < $1.number }
    return Picks(model: last?.chosen("model"), effort: last?.chosen("effort"))
}

/// Whether `ticked`, the models the user chose to pick from or none for all, has any of `harness`.
func offers(_ ticked: [HarnessModel], harness: String) -> Bool {
    ticked.isEmpty || ticked.contains { $0.harness == harness }
}

/// What of `models`, those `harness` offers, `ticked` leaves to pick from. If the harness has
/// dropped every model ticked, that is all of them, as are all the efforts of a model that has
/// dropped every one ticked.
func narrow(_ models: [Model], harness: String, ticked: [HarnessModel]) -> [Model] {
    if ticked.isEmpty { return models }
    let left = models.compactMap { model -> Model? in
        guard let kept = ticked.first(where: { $0.harness == harness && $0.id == model.id }) else { return nil }
        var model = model
        let efforts = model.efforts.filter { effort in kept.efforts.contains { $0.value == effort.value } }
        if !efforts.isEmpty { model.efforts = efforts }
        return model
    }
    return left.isEmpty ? models : left
}

/// One of a session's settings as a menu: its choices, the current one, and whether it can change
/// now. The current one is among the choices even if the user no longer picks from it.
public struct SettingMenu: Sendable, Equatable {
    public enum Field: String, Sendable {
        case model, effort, mode
    }

    public let field: Field
    public let title: String
    public let choices: [Choice]
    public let current: String
    public let enabled: Bool
}

extension Session {
    /// The setting's value once its agent applies what the user chose.
    func chosen(_ id: String) -> String? { pending[id] ?? setting(id)?.value }

    private func setting(_ id: String) -> Setting? { settings.first { $0.id == id } }

    /// The session's model, effort and approval mode. A session lists only the efforts of the model
    /// it is on, so those of a pending one come from `offered`. `sending` is the change on its way.
    func menus(offered: [Model], ticked: [HarnessModel], sending: SettingChange?, enabled: Bool) -> [SettingMenu] {
        let sent = { (field: SettingMenu.Field) in sending?.field == field ? sending?.value : nil }
        let model = sent(.model) ?? chosen("model") ?? ""
        var effort = sent(.effort) ?? chosen("effort") ?? ""
        var efforts = setting("effort")?.choices ?? []
        if model != setting("model")?.value {
            efforts = offered.first { $0.id == model }?.efforts ?? []
            // The agent will choose one its model takes.
            if !efforts.contains(where: { $0.value == effort }) { effort = "" }
        }
        let models = (setting("model")?.choices ?? []).map {
            Model(id: $0.value, name: $0.name, efforts: $0.value == model ? efforts : [])
        }
        let left = offers(ticked, harness: harness) ? narrow(models, harness: harness, ticked: ticked) : []
        let kept = left.first { $0.id == model }?.efforts ?? []
        let shown = models.filter { model in model.id == self.chosen("model") || left.contains { $0.id == model.id } }
        let taken = efforts.filter { $0.value == effort || kept.contains($0) }
        return [
            SettingMenu(
                field: .model, title: "Model", choices: shown.map { Choice(value: $0.id, name: $0.name) },
                current: model, enabled: enabled),
            SettingMenu(
                field: .effort, title: "Effort", choices: taken, current: effort,
                enabled: enabled && taken.count >= 2),
            approvalsMenu(sent(.mode) ?? mode.rawValue, enabled: enabled),
        ]
    }
}

/// The approval modes, one of them `current`.
func approvalsMenu(_ current: String, enabled: Bool) -> SettingMenu {
    SettingMenu(
        field: .mode, title: "Approvals", choices: ApprovalMode.allCases.map { Choice(value: $0.rawValue, name: $0.name) },
        current: current, enabled: enabled)
}

/// A setting the user changed.
public struct SettingChange: Sendable, Equatable {
    public let field: SettingMenu.Field
    public let value: String

    public init(_ field: SettingMenu.Field, _ value: String) {
        self.field = field
        self.value = value
    }
}

/// A harness's models as a picker lists them.
public struct ModelGroup: Sendable, Equatable, Identifiable {
    public let harness: HarnessInfo
    public let models: [Model]
    /// What to say in place of models the harness has yet to list, or can't.
    public let note: String?
    public var id: String { harness.id }
}

/// What a session or a draft runs on, and what else it could.
public struct ModelPicking: Sendable, Equatable {
    public let harness: HarnessInfo
    public let groups: [ModelGroup]
    /// The model's ID, or nil until it is known.
    public let model: String?
    /// The efforts the model takes, and the one it is on.
    public let efforts: [Choice]
    public let effort: String?
    public let enabled: Bool

    /// The model's name, or the harness's until the model is known.
    public var modelName: String {
        guard let model else { return harness.name }
        return groups.first { $0.id == harness.id }?.models.first { $0.id == model }?.name ?? model
    }

    public var effortName: String? { efforts.first { $0.value == effort }?.name }
}

extension [ModelGroup] {
    /// Those with only the models whose harness, name and ID together have every word of `filter`. A
    /// group left with nothing to show goes.
    public func matching(_ filter: String) -> [ModelGroup] {
        let words = filter.lowercased().split(whereSeparator: \.isWhitespace)
        return map { group in
            let models = group.models.filter { model in
                let text = "\(group.harness.name) \(model.name) \(model.id)".lowercased()
                return words.allSatisfy { text.contains($0) }
            }
            return ModelGroup(harness: group.harness, models: models, note: group.note)
        }
        .filter { !$0.models.isEmpty || $0.note != nil }
    }
}

/// What `ticked` leaves to pick from of each of `harnesses`, by what it offers.
func modelGroups(_ harnesses: [HarnessInfo], offers offered: [String: Offered], ticked: [HarnessModel]) -> [ModelGroup] {
    harnesses.filter { offers(ticked, harness: $0.id) }.map { harness in
        switch offered[harness.id] {
        case .offered(let models)?:
            ModelGroup(harness: harness, models: narrow(models, harness: harness.id, ticked: ticked), note: nil)
        case .failed(let message)?: ModelGroup(harness: harness, models: [], note: message)
        case .asking?, nil: ModelGroup(harness: harness, models: [], note: "Loading models…")
        }
    }
}
