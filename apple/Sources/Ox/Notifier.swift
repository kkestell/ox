#if os(macOS)
import AppKit
import os
import OxKit
import UserNotifications

// AppNotifier shows a Notice as a macOS notification and bounces the Dock icon
// while the app is in the background. A click selects the notice's session
// and brings its window forward.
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
    // waiting are the approvals whose notice awaits the answer.
    private var waiting: Set<String> = []

    // attach reports whether the app is frontmost to the store, selects a
    // clicked notice's session in it, and shows the window with showWindow.
    func attach(_ store: Store, showWindow: @escaping () -> Void) {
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
        waiting.insert(notice.approvalID)
        Task {
            let granted = await authorized(center)
            guard waiting.remove(notice.approvalID) != nil, granted else { return }
            let content = UNMutableNotificationContent()
            content.title = notice.title
            content.body = notice.body
            content.sound = .default
            content.userInfo = ["session_id": notice.sessionID]
            do {
                try await center.add(
                    UNNotificationRequest(identifier: notice.approvalID, content: content, trigger: nil))
            } catch {
                logger.error("notification: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    func withdraw(approvalID: String) {
        waiting.remove(approvalID)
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
            showWindow?()
        }
    }
}

private let logger = Logger(subsystem: "com.kkestell.ox", category: "notifications")
#endif
