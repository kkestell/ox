import Foundation
import os
import Security

private let logger = Logger(subsystem: "com.kkestell.ur", category: "pairing")

/// The pairing this device keeps, in a Keychain item that never leaves it.
enum SavedPairing {
    private static var item: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.kkestell.ur", kSecAttrAccount: "pairing"]
    }

    /// In a simulator, which has no camera to scan with, the `-pairing` launch argument gives the
    /// code.
    static func load() -> Pairing? {
        #if targetEnvironment(simulator)
        if let code = UserDefaults.standard.string(forKey: "pairing") { return Pairing(code: code) }
        #endif
        var found: CFTypeRef?
        let query = item.merging([kSecReturnData: true]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    static func save(_ pairing: Pairing) {
        guard let data = try? JSONEncoder().encode(pairing) else { return }
        SecItemDelete(item as CFDictionary)
        let added = item.merging([
            kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]) { $1 }
        let status = SecItemAdd(added as CFDictionary, nil)
        if status != errSecSuccess { logger.error("the pairing was not saved: Keychain error \(status)") }
    }
}
