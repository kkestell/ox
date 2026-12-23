// What the user views in this browser's other Ur pages, which the pages tell
// each other. No DOM here: the page's `Host` carries the messages.

import type { State } from "./model";
import type { SessionId } from "./session";

/** What the page that the user's keys go to shows: a session, or null. */
export type View = { session: SessionId | null };

export type PageMessage = {
  /** The page that sent it, by an ID no other has. */
  page: string;
  /** Null while the user's keys go elsewhere. */
  view: View | null;
  /** Whether the page has yet to hear what the user views in the others. */
  asks: boolean;
};

/** What the user views in a page in this state, if their keys go to it. */
export function viewOf({ focused, route }: State): View | null {
  if (!focused) return null;
  return { session: route.kind === "session" ? route.id : null };
}

/** One page's part in the exchange. */
export class Pages {
  private readonly page = crypto.randomUUID();
  /** Undefined until the page first says. */
  private view: View | null | undefined;
  private readonly others = new Map<string, View>();

  /**
   * `post` sends a message to every other page. `listener` gets what the user
   * views in those, whenever that changes.
   */
  constructor(
    private readonly post: (message: PageMessage) => void,
    private readonly listener: (views: readonly View[]) => void,
  ) {}

  /** Tells the others what the user views here, the first time asking back. */
  show(view: View | null) {
    const asks = this.view === undefined;
    if (view === null && this.view === null) return;
    this.view = view;
    this.post({ page: this.page, view, asks });
  }

  /** Takes a message another page sent. */
  receive({ page, view, asks }: PageMessage) {
    if (view !== null) {
      this.others.set(page, view);
      this.listener([...this.others.values()]);
    } else if (this.others.delete(page)) {
      this.listener([...this.others.values()]);
    }
    if (asks && this.view) {
      this.post({ page: this.page, view: this.view, asks: false });
    }
  }
}
