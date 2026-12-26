#if os(macOS)
import AppKit
import os
import OxKit
import UserNotifications

// AppNotifier shows a Notice as a macOS notification and bounces the Dock icon
// while the app is in the background. A click shows the chat of the notice's
// session and brings its window forward.
// Outside an app bundle it does nothing: UNUserNotificationCenter raises an
// exception without a bundle.
@MainActor
final class AppNotifier: NSObject, Notifier, UNUserNotificationCenterDelegate {
    static let shared = AppNotifier()

    private let center: UNUserNotificationCenter? =
        Bundle.main.bundleIdentifier == nil ? nil : .current()
    private var select: ((String) -> Void)?
    private var showWindow: (() -> Void)?
    // authorization is the user's answer to the permission prompt, asked at
    // the first notice. macOS remembers the answer, so a later launch's
    // request returns at once.
    private var authorization: Task<Bool, Never>?
    // waiting are the notices that await the answer.
    private var waiting: Set<NoticeKey> = []

    // attach shows a clicked notice's session's chat in the store, and the
    // window with showWindow.
    func attach(_ store: Store, showWindow: @escaping () -> Void) {
        select = { store.showChat($0) }
        self.showWindow = showWindow
        guard let center else { return }
        center.delegate = self
    }

    private func authorized(_ center: UNUserNotificationCenter) async -> Bool {
        if authorization == nil {
            authorization = Task {
                do {
                    let granted = try await center.requestAuthorization(options: [.alert, .sound])
                    if !granted { logger.error("notifications are not authorized") }
                    return granted
                } catch {
                    logger.error("notifications: \(error.localizedDescription, privacy: .public)")
                    return false
                }
            }
        }
        return await authorization!.value
    }

    func post(_ notice: Notice) {
        guard let center else { return }
        if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
        waiting.insert(notice.key)
        Task {
            let granted = await authorized(center)
            guard waiting.remove(notice.key) != nil, granted else { return }
            let content = UNMutableNotificationContent()
            content.title = notice.title
            content.body = notice.body
            content.sound = .default
            content.userInfo = ["session_id": notice.sessionID]
            do {
                try await center.add(
                    UNNotificationRequest(identifier: notice.key.identifier, content: content, trigger: nil))
            } catch {
                logger.error("notification: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    func withdraw(_ key: NoticeKey) {
        waiting.remove(key)
        center?.removeDeliveredNotifications(withIdentifiers: [key.identifier])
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
            showWindow?()
        }
    }
}

private let logger = Logger(subsystem: "com.kkestell.ox", category: "notifications")
#endif
