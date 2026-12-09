import type { Attention } from "./attention.ts";
import type { Notifications, Notification as OxNotification } from "./protocol.ts";
import { listedSession, type State } from "./store.ts";

// Notice is a notification outside the page: a session's latest unread turn,
// or the approval it waits on. A session has at most one of each kind, so a
// later notice replaces the earlier one.
export type Notice = {
  readonly kind: "turn" | "approval";
  readonly session_id: string;
  readonly title: string;
  readonly body: string;
};

// Show shows a notice outside the page and returns what withdraws it.
export type Show = (notice: Notice) => () => void;

const key = (notice: Notice) => `${notice.kind}:${notice.session_id}`;

// noticesIn is the notices batch announces for the sessions state lists, the
// last of each kind per session.
function noticesIn(batch: readonly OxNotification[], state: State): Notice[] {
  const notices = new Map<string, Notice>();
  const add = (kind: Notice["kind"], session_id: string, body: string) => {
    const session = listedSession(state, session_id);
    if (!session) return;
    const notice = { kind, session_id, title: session.label, body };
    notices.delete(key(notice));
    notices.set(key(notice), notice);
  };
  for (const { method, params } of batch) {
    if (method === "session/unread") add("turn", (params as Notifications["session/unread"]).session_id, "Turn ended");
    else if (method === "session/update") {
      const update = params as Notifications["session/update"];
      if (update.type === "approval") add("approval", update.session_id, "Waiting for approval");
    }
  }
  return [...notices.values()];
}

// lapsed is whether state no longer calls for notice: its session is gone, a
// turn's session has nothing unread, or an approval's session no longer waits.
function lapsed(notice: Notice, state: State): boolean {
  const session = listedSession(state, notice.session_id);
  if (!session) return true;
  return notice.kind === "turn" ? session.unread === undefined : session.state !== "requires_action";
}

export function createNotices(show: Show) {
  const shown = new Map<string, { notice: Notice; withdraw: () => void }>();
  return {
    // received shows the notices batch announces while the page is hidden;
    // state is the state the batch left.
    received(batch: readonly OxNotification[], state: State, attention: Attention) {
      if (attention !== "hidden") return;
      for (const notice of noticesIn(batch, state)) {
        if (lapsed(notice, state)) continue;
        shown.get(key(notice))?.withdraw();
        shown.set(key(notice), { notice, withdraw: show(notice) });
      }
    },
    // changed withdraws each shown notice state no longer calls for.
    changed(state: State) {
      for (const [k, { notice, withdraw }] of shown) {
        if (!lapsed(notice, state)) continue;
        withdraw();
        shown.delete(k);
      }
    },
  };
}

// browserShow shows notices as the browser's notifications, in a secure
// context that has the Notification API. It asks permission at the user's
// first click or key, since browsers ask only in response to one. A click on a
// notification brings the page forward and selects its session.
export function browserShow(select: (session_id: string) => void): Show {
  if (!isSecureContext || !("Notification" in window)) return () => () => {};
  if (Notification.permission === "default") {
    const ask = () => {
      removeEventListener("pointerdown", ask, true);
      removeEventListener("keydown", ask, true);
      void Notification.requestPermission();
    };
    addEventListener("pointerdown", ask, true);
    addEventListener("keydown", ask, true);
  }
  return (notice) => {
    if (Notification.permission !== "granted") return () => {};
    const notification = new Notification(notice.title, { body: notice.body });
    notification.addEventListener("click", () => {
      focus();
      select(notice.session_id);
      notification.close();
    });
    return () => notification.close();
  };
}
