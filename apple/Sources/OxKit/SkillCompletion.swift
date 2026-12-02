import Foundation

extension Skill {
    // command is the draft that runs the skill: /ox:<name> and a space for
    // its arguments.
    public var command: String { "/ox:\(name) " }
}

// slashToken is what follows the slash while the whole draft is a slash and
// a token without whitespace, and nil otherwise.
func slashToken(_ draft: String) -> Substring? {
    guard draft.hasPrefix("/") else { return nil }
    let token = draft.dropFirst()
    return token.contains(where: \.isWhitespace) ? nil : token
}

// matchingSkills are the skills a draft's slash token completes to, in the
// order given: those whose ox:<name> or <name> starts with the token, ignoring
// case. A draft that is not a slash token matches none.
public func matchingSkills(draft: String, skills: [Skill]) -> [Skill] {
    guard let token = slashToken(draft)?.lowercased() else { return [] }
    return skills.filter {
        let name = $0.name.lowercased()
        return name.hasPrefix(token) || "ox:\(name)".hasPrefix(token)
    }
}
