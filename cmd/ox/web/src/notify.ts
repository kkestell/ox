// notify.ts shows the page's notices as the browser's notifications, as
// Ox.app's Notifier does on the Mac. Browsers offer notifications only in a
// secure context, so a page served over plain HTTP posts none.

// NoticeKey is what a notice stands for: an approval a session waits on, or a
// session's latest unread turn. A later turn's notice replaces the session's
// earlier one.
export type NoticeKey = `approval-${string}` | `turn-${string}`;

export type Notice = { sessionId: string; key: NoticeKey; title: string; body: string };

export type Notifier = { post(notice: Notice): void; withdraw(key: NoticeKey): void };

// createNotifier posts notices once the user allows it, which the page asks
// at the user's first click or key, since Safari asks only then. A click on a
// notice brings the page forward and opens its session with open.
export function createNotifier(open: (sessionId: string) => void): Notifier {
  if (!isSecureContext || !("Notification" in window)) return { post() {}, withdraw() {} };
  if (Notification.permission === "default") {
    const ask = () => {
      removeEventListener("pointerdown", ask, true);
      removeEventListener("keydown", ask, true);
      void Notification.requestPermission();
    };
    addEventListener("pointerdown", ask, true);
    addEventListener("keydown", ask, true);
  }
  const shown = new Map<NoticeKey, Notification>();
  return {
    post(notice) {
      if (Notification.permission !== "granted") return;
      shown.get(notice.key)?.close();
      let notification: Notification;
      try {
        notification = new Notification(notice.title, { body: notice.body, tag: notice.key });
      } catch {
        // Android's Chrome shows notifications only from a service worker.
        return;
      }
      notification.onclick = () => {
        focus();
        open(notice.sessionId);
        notification.close();
      };
      notification.onclose = () => {
        if (shown.get(notice.key) === notification) shown.delete(notice.key);
      };
      shown.set(notice.key, notification);
    },
    withdraw(key) {
      shown.get(key)?.close();
      shown.delete(key);
    },
  };
}
