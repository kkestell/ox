import AppKit
import OxKit
import UserNotifications

// AppNotifier shows a Notice as a macOS notification and bounces the Dock icon
// while the app is in the background. A click selects the notice's session.
// Outside an app bundle, and under --snapshot, it does nothing:
// UNUserNotificationCenter raises an exception without a bundle.
@MainActor
final class AppNotifier: NSObject, Notifier, UNUserNotificationCenterDelegate {
    static let shared = AppNotifier()

    private let center: UNUserNotificationCenter? =
        Bundle.main.bundleIdentifier == nil || Options.snapshot != nil ? nil : .current()
    private var select: ((String) -> Void)?

    // attach asks for authorization, reports whether the app is frontmost to
    // the store, and selects a clicked notice's session in it.
    func attach(_ store: Store) {
        store.frontmost = NSApp.isActive
        let names: [(Notification.Name, Bool)] = [
            (NSApplication.didBecomeActiveNotification, true), (NSApplication.didResignActiveNotification, false),
        ]
        for (name, active) in names {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { store.frontmost = active }
            }
        }
        select = { store.select($0) }
        guard let center else { return }
        center.delegate = self
        Task {
            do {
                if try await center.requestAuthorization(options: [.alert, .sound]) == false {
                    log("notifications are not authorized")
                }
            } catch {
                log("notifications: \(error.localizedDescription)")
            }
        }
    }

    func post(_ notice: Notice) {
        guard let center else { return }
        if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.sound = .default
        content.userInfo = ["session_id": notice.sessionID]
        center.add(UNNotificationRequest(identifier: notice.approvalID, content: content, trigger: nil)) { error in
            if let error { log("notification: \(error.localizedDescription)") }
        }
    }

    func withdraw(approvalID: String) {
        center?.removeDeliveredNotifications(withIdentifiers: [approvalID])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        guard let session = response.notification.request.content.userInfo["session_id"] as? String else { return }
        await MainActor.run {
            select?(session)
            NSApp.activate()
            NSApp.windows.first { $0.canBecomeMain }?.makeKeyAndOrderFront(nil)
        }
    }
}

private func log(_ message: String) {
    FileHandle.standardError.write(Data("ox: \(message)\n".utf8))
}
