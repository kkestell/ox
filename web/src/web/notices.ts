// Which of the browser's notifications the page shows, and until when. No DOM
// here: the page's `Host` shows them.

import { sessionTitle } from "./groups";
import type { State } from "./model";
import type { SessionId, SessionSummary } from "./session";
import { chatOnScreen } from "./tabs";

export type Notice = {
  /**
   * Names what it tells of. Pages that show the same notice share it, so the
   * user gets one.
   */
  tag: string;
  title: string;
  body: string;
};

/** Shows `notice` for `session`, and returns what withdraws it. */
export type Show = (notice: Notice, session: SessionId) => () => void;

function waits(session: SessionSummary, state: State) {
  const viewed = state.focused && chatOnScreen(state) === session.id;
  return session.asking && !viewed;
}

export class Notices {
  /** What withdraws each notice shown, by its tag. */
  private readonly shown = new Map<string, () => void>();

  constructor(private readonly show: Show) {}

  /**
   * Shows what the user should hear of the change from `before` to `after`: a
   * call that began to wait for approval, unless in the chat they view, and
   * what became unread, unless they use the page. Withdraws the notices that
   * no longer hold.
   */
  follow(before: State, after: State) {
    const known = before.server?.sessions;
    const listed = after.server?.sessions;
    if (
      known === listed &&
      before.focused === after.focused &&
      chatOnScreen(before) === chatOnScreen(after)
    ) {
      return;
    }
    const holding = new Set<string>();
    const notices: [Notice, SessionId][] = [];
    for (const session of listed?.values() ?? []) {
      const { id, asking, unread, failure } = session;
      const title = sessionTitle(session);
      const last = known?.get(id);
      if (waits(session, after)) {
        const tag = `approval:${id}`;
        holding.add(tag);
        if (asking !== last?.asking) {
          notices.push([{ tag, title, body: "Waiting for approval" }, id]);
        }
      }
      if (unread !== null) {
        const tag = `unread:${unread}`;
        holding.add(tag);
        if (unread !== last?.unread && !after.focused) {
          notices.push([{ tag, title, body: failure ?? "Turn ended" }, id]);
        }
      }
    }
    for (const [tag, withdraw] of this.shown) {
      if (holding.has(tag)) continue;
      withdraw();
      this.shown.delete(tag);
    }
    // The first list is no news.
    if (known === undefined) return;
    for (const [notice, session] of notices) {
      this.shown.set(notice.tag, this.show(notice, session));
    }
  }
}
