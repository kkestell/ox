// Which of the browser's notifications the page shows, and until when. No DOM
// here: the page's `Host` shows them.

import { sessionTitle } from "./groups";
import type { State } from "./model";
import { type View, viewOf } from "./pages";
import type { SessionId, SessionSummary } from "./session";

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

/** What the user views, in this page or another. */
function views(state: State): readonly View[] {
  const here = viewOf(state);
  return here ? [here, ...state.elsewhere] : state.elsewhere;
}

function waits({ id, asking }: SessionSummary, viewed: readonly View[]) {
  return asking && !viewed.some(({ session }) => session === id);
}

export class Notices {
  /** What withdraws each notice shown, by its tag. */
  private readonly shown = new Map<string, () => void>();

  constructor(private readonly show: Show) {}

  /**
   * Shows what the user should hear of the change from `before` to `after`: a
   * call that began to wait for approval, unless in the session they view, and
   * what became unread, unless they use Ur. Withdraws the notices that no
   * longer hold.
   */
  follow(before: State, after: State) {
    const known = before.server?.sessions;
    const listed = after.server?.sessions;
    if (
      known === listed &&
      before.focused === after.focused &&
      before.elsewhere === after.elsewhere &&
      before.route === after.route
    ) {
      return;
    }
    const viewed = views(after);
    const holding = new Set<string>();
    const notices: [Notice, SessionId][] = [];
    for (const session of listed?.values() ?? []) {
      const { id, asking, unread, failure } = session;
      const title = sessionTitle(session);
      const last = known?.get(id);
      if (waits(session, viewed)) {
        const tag = `approval:${id}`;
        holding.add(tag);
        if (asking !== last?.asking) {
          notices.push([{ tag, title, body: "Waiting for approval" }, id]);
        }
      }
      if (unread !== null) {
        const tag = `unread:${unread}`;
        holding.add(tag);
        if (unread !== last?.unread && viewed.length === 0) {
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
