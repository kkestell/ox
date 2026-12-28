/// The user's key for Brave Search, which agents search the web with, while the settings show it.
/// `oxd` never sends the key itself.
public struct SearchKey: Sendable, Equatable {
    /// Whether `oxd` has one, or `nil` until it says.
    public internal(set) var saved: Bool?
    /// Whether a change is on its way to `oxd`.
    public internal(set) var saving = false
    /// Why `oxd` can't say, or the last change was not made.
    public internal(set) var error: String?
}
