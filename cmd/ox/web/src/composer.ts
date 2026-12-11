import {
  type Attachment,
  type AttachmentItem,
  base64,
  byteCount,
  isImage,
  maxImageBytes,
  storedKeys,
} from "./attachment.ts";
import type { FollowUp, SettingsPatch } from "./protocol.ts";
import { type ListedSession, working } from "./protocol.ts";

export type Prompt<T extends AttachmentItem = Attachment> = { readonly text: string; readonly items?: readonly T[] };
export type Editor = Prompt<AttachmentItem> & {
  readonly reading?: ReadonlySet<symbol>;
  readonly error?: string;
};
export const nonblank = (prompt: Editor) => !!(prompt.text.trim() || prompt.items?.some(isImage));
export const ready = (editor: Editor) =>
  nonblank(editor) && !editor.reading?.size && byteCount(editor.items) <= maxImageBytes;
export function wirePrompt({ text, items: images }: Prompt) {
  return images?.length ? { text, images: images.map((image) => base64(image.bytes)) } : { text };
}
export type PromptOperation =
  | ({ readonly kind: "send" | "queue" | "stop_and_send" } & Prompt)
  | { readonly kind: "interrupt" };
export type Operation =
  | PromptOperation
  | { readonly kind: "configure"; readonly patch: SettingsPatch }
  | { readonly kind: "recall" };
export type ComposerState = Editor & { readonly pending?: Operation; readonly previous?: Editor };
export const emptyComposer: ComposerState = { text: "" };
export type Composers = ReadonlyMap<string, ComposerState>;

export function eligible(session: ListedSession, draft: ComposerState, kind: PromptOperation["kind"]): boolean {
  if (session.archived || draft.pending) return false;
  if (kind === "interrupt") return working(session.state);
  return ready(draft) && (kind === "send" || (working(session.state) && !session.paused));
}

export type SubmitKind = Exclude<PromptOperation["kind"], "interrupt">;

export function cluster(session: ListedSession | undefined, draft: ComposerState, creating = false) {
  if (creating) return "starting";
  if (session && working(session.state)) return nonblank(draft) ? "working-typed" : "working-empty";
  return nonblank(draft) ? "idle-typed" : "idle-empty";
}

export function canSteer(session?: ListedSession) {
  return !!session && working(session.state) && !session.paused;
}

export function keyAction(
  layout: "desktop" | "phone",
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "isComposing">,
  steering: boolean,
): SubmitKind | undefined {
  if (layout !== "desktop" || event.key !== "Enter" || event.isComposing || event.altKey) return;
  const command = event.metaKey || event.ctrlKey;
  if (event.shiftKey) return command && steering ? "stop_and_send" : undefined;
  return "send";
}

export function editLastOnUp(event: KeyboardEvent, draft: Editor, menuOpen: boolean) {
  return (
    event.key === "ArrowUp" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.isComposing &&
    !menuOpen &&
    !draft.text &&
    !draft.items?.some(isImage) &&
    !draft.reading?.size
  );
}

export function queueView(rows: readonly FollowUp[], expanded: boolean) {
  if (rows.length <= 3) return "rows";
  return expanded ? "expanded" : "collapsed";
}

export function restore(taken: string, text: string) {
  return taken && text ? `${taken}\n${text}` : taken || text;
}

export function restored(taken: Prompt, later: Editor): Editor {
  const items = [...(taken.items ?? []), ...(later.items ?? [])];
  return { text: restore(taken.text, later.text), items: items.length ? items : undefined };
}
export function unsent(draft: ComposerState): Editor {
  return draft.pending && "text" in draft.pending ? restored(draft.pending, draft) : draft;
}
export const messagesKey = "ox.messages";

export function encodeComposers(composers: Composers): string {
  return JSON.stringify(
    Array.from(composers).flatMap(([id, draft]) => {
      const { text, items } = unsent(draft);
      const keys = storedKeys(items);
      if (draft.previous) return [[id, text, keys, draft.previous.text, storedKeys(draft.previous.items)]];
      return keys.length ? [[id, text, keys]] : text ? [[id, text]] : [];
    }),
  );
}

export type LoadImages = (keys: unknown) => readonly Attachment[];
export function decodeComposers(saved: string | null, load: LoadImages = () => []): Composers {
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
      (entry.length === 2 || entry.length === 3 || (entry.length === 5 && typeof entry[3] === "string")) &&
      typeof entry[0] === "string" &&
      typeof entry[1] === "string"
    ) {
      const images = load(entry[2] ?? []);
      const previous = entry.length === 5 ? { text: entry[3], items: load(entry[4]) } : undefined;
      if (previous || images.length || entry[1])
        drafts.set(entry[0], {
          text: entry[1],
          ...(images.length && { items: images }),
          ...(previous && { previous }),
        });
    }
  }
  return drafts;
}
