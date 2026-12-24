// What the user has written and not sent, and what this browser keeps of it
// between visits: everything but the images. No DOM here: `store.ts` keeps it.

import type { Draft } from "./groups";
import type { SessionId } from "./session";

/** What the user has composed for a session and not yet sent. */
export type Composed = {
  text: string;
  images: readonly File[];
  /**
   * Set while it is on its way as a prompt. It cannot change meanwhile, so
   * what is sent is what is shown.
   */
  pending: boolean;
};

export type Unsent = {
  drafts: ReadonlyMap<string, Draft>;
  composing: ReadonlyMap<SessionId, Composed>;
};

/** `parseUnsent` reads only this shape, so a new one needs a new key in `store.ts`. */
type Saved = {
  drafts: Omit<Draft, "offers" | "images" | "pending">[];
  composing: [SessionId, Pick<Composed, "text">][];
};

/** What `text`, from `serializeUnsent`, holds. Each draft has yet to ask the agents. */
export function parseUnsent(text: string | null): Unsent {
  if (!text) return { drafts: new Map(), composing: new Map() };
  const { drafts, composing } = JSON.parse(text) as Saved;
  return {
    drafts: new Map(
      drafts.map((draft) => [
        draft.id,
        { ...draft, offers: new Map(), images: [], pending: false },
      ]),
    ),
    composing: new Map(
      composing.map(([session, composed]) => [
        session,
        { ...composed, images: [], pending: false },
      ]),
    ),
  };
}

export function serializeUnsent({ drafts, composing }: Unsent) {
  const saved: Saved = {
    drafts: [...drafts.values()]
      .filter(({ text }) => text.trim() !== "")
      .map(({ id, cwd, agent, picks, text, mode, customized }) => ({
        id,
        cwd,
        agent,
        picks,
        text,
        mode,
        customized,
      })),
    composing: [...composing]
      .filter(([, { text }]) => text.trim() !== "")
      .map(([session, { text }]) => [session, { text }]),
  };
  return JSON.stringify(saved);
}
