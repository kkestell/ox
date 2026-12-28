// What the user has written and not sent, and how this browser keeps it between
// visits: the images apart from the rest. No DOM here: `store.ts` keeps it.

import type { Draft } from "./groups";
import type { SessionId } from "./session";

/** What the user has composed for a session and not yet sent. */
export type Composed = {
  text: string;
  images: readonly File[];
};

/** Whether there is nothing in a prompt to send. */
export function blank({ text, images }: Composed) {
  return text.trim() === "" && images.length === 0;
}

/** The images of each draft and session that has some, by its ID. */
export type Images = ReadonlyMap<string, readonly File[]>;

export type Unsent = {
  drafts: ReadonlyMap<string, Draft>;
  composing: ReadonlyMap<SessionId, Composed>;
};

/** `parseUnsent` reads only this shape, so a new one needs a new key in `store.ts`. */
type Saved = {
  drafts: Omit<Draft, "images" | "pending">[];
  composing: [SessionId, Pick<Composed, "text">][];
};

/**
 * What `text`, from `serializeUnsent`, and `images`, from `unsentImages`, hold.
 * Model lists come from the agents.
 */
export function parseUnsent(text: string | null, images: Images): Unsent {
  if (!text) return { drafts: new Map(), composing: new Map() };
  const { drafts, composing } = JSON.parse(text) as Saved;
  return {
    drafts: new Map(
      drafts.map((draft) => [
        draft.id,
        { ...draft, images: images.get(draft.id) ?? [], pending: false },
      ]),
    ),
    composing: new Map(
      composing.map(([session, composed]) => [
        session,
        { ...composed, images: images.get(session) ?? [] },
      ]),
    ),
  };
}

export function serializeUnsent({ drafts, composing }: Unsent) {
  const saved: Saved = {
    drafts: [...drafts.values()]
      .filter((draft) => !blank(draft))
      .map(({ id, cwd, agent, picks, text, mode, pull }) => ({
        id,
        cwd,
        agent,
        picks,
        text,
        mode,
        ...(pull && { pull }),
      })),
    composing: [...composing]
      .filter(([, composed]) => !blank(composed))
      .map(([session, { text }]) => [session, { text }]),
  };
  return JSON.stringify(saved);
}

export function unsentImages({ drafts, composing }: Unsent): Images {
  return new Map(
    [...drafts, ...composing]
      .map(([id, { images }]) => [id, images] as const)
      .filter(([, images]) => images.length > 0),
  );
}
