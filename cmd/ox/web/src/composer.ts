import { type ListedSession, working } from "./protocol.ts";

export type Operation = { readonly kind: "send"; readonly text: string } | { readonly kind: "interrupt" };
export type ComposerState = { readonly text: string; readonly pending?: Operation; readonly error?: string };
export const emptyComposer: ComposerState = { text: "" };
export type Composers = ReadonlyMap<string, ComposerState>;

export function eligible(session: ListedSession, draft: ComposerState, kind: Operation["kind"]): boolean {
  return !session.archived && !draft.pending && (kind === "send" ? !!draft.text.trim() : working(session.state));
}

export function primary(session: ListedSession, draft: ComposerState) {
  const kind = !draft.text.trim() && working(session.state) ? "interrupt" : "send";
  return { kind, enabled: eligible(session, draft, kind) } as const;
}

export function sendOnReturn(layout: "desktop" | "phone", key: string, shift: boolean, composing: boolean) {
  return layout === "desktop" && key === "Enter" && !shift && !composing;
}

export function restore(taken: string, text: string) {
  return text ? `${taken}\n${text}` : taken;
}

export const messagesKey = "ox.messages";

export function encodeComposers(composers: Composers): string {
  return JSON.stringify(
    Array.from(composers, ([id, draft]) => [
      id,
      draft.pending?.kind === "send" ? restore(draft.pending.text, draft.text) : draft.text,
    ]).filter(([, text]) => text !== ""),
  );
}

export function decodeComposers(saved: string | null): Composers {
  const drafts = new Map<string, ComposerState>();
  if (!saved) return drafts;
  let entries: unknown;
  try {
    entries = JSON.parse(saved);
  } catch {
    return drafts;
  }
  if (!Array.isArray(entries)) return drafts;
  for (const entry of entries) {
    if (
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === "string" &&
      typeof entry[1] === "string" &&
      entry[1]
    )
      drafts.set(entry[0], { text: entry[1] });
  }
  return drafts;
}
