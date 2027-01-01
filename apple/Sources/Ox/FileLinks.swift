import OxKit
import SwiftUI

extension EnvironmentValues {
    // agentDirectory is where the agent works that wrote what shows, if one
    // did. The paths it wrote are from there.
    @Entry var agentDirectory: String?
}

// NamedFiles are the files that the agent named, by the paths it wrote.
@MainActor
@propertyWrapper
struct NamedFiles: DynamicProperty {
    @Environment(Store.self) private var store: Store?
    @Environment(\.agentDirectory) private var directory

    var wrappedValue: [String: String] { directory.flatMap { store?.files[$0] } ?? [:] }
}

extension View {
    // findingFiles has the store find the files that paths name, as the view
    // appears and as they or moment change.
    func findingFiles(_ paths: [String], at moment: some Hashable = 0) -> some View {
        modifier(FindingFiles(paths: paths, moment: moment))
    }
}

private struct FindingFiles: ViewModifier {
    let paths: [String]
    let moment: AnyHashable
    @Environment(Store.self) private var store: Store?
    @Environment(\.agentDirectory) private var directory

    private struct Sought: Equatable {
        let paths: [String]
        let moment: AnyHashable
        let directory: String?
    }

    func body(content: Content) -> some View {
        content.task(id: Sought(paths: paths, moment: moment, directory: directory)) {
            if let directory { store?.findFiles(paths, in: directory) }
        }
    }
}

// filePath is a path, and a link if it names one of files.
func filePath(_ path: String, _ files: [String: String]) -> AttributedString {
    var text = AttributedString(path)
    text.link = files[path].map { fileLink($0) }
    return text
}

// FilePaths are paths, each on a line of its own and a link if it names a
// file. A link looks no different from the rest.
struct FilePaths: View {
    let paths: [String]
    @NamedFiles private var files

    var body: some View {
        Stacked(texts: drawableParts(paths.joined(separator: "\n")).map { part in
            var text = AttributedString()
            for (index, path) in part.split(separator: "\n").enumerated() {
                if index > 0 { text += AttributedString("\n") }
                text += filePath(String(path), files)
            }
            return Text(text)
        })
        .foregroundStyle(.secondary)
        .tint(.secondary)
        .findingFiles(paths)
    }
}
