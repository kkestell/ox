import {
  type Attachment,
  type AttachmentItem,
  base64,
  byteCount,
  isImage,
  maxImageBytes,
  storedKeys,
} from "./attachment.ts";
import type { FollowUp, FollowUpPatch, SettingsPatch } from "./protocol.ts";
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
export type Operation = PromptOperation | { readonly kind: "configure"; readonly patch: SettingsPatch };
export type ComposerState = Editor & { readonly pending?: Operation };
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

export function returnAction(session?: ListedSession) {
  return session && working(session.state) && !session.paused ? "queue" : "send";
}

export function keyAction(
  layout: "desktop" | "phone",
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "isComposing">,
  action: ReturnType<typeof returnAction>,
): SubmitKind | undefined {
  if (layout !== "desktop" || event.key !== "Enter" || event.isComposing || event.altKey) return;
  const command = event.metaKey || event.ctrlKey;
  if (event.shiftKey) return command && action === "queue" ? "stop_and_send" : undefined;
  return command ? "send" : action;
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

export function queueView(rows: readonly FollowUp[], expanded: boolean, editing: boolean) {
  if (rows.length <= 3 || editing) return "rows";
  return expanded ? "expanded" : "collapsed";
}

export type QueueChanges = { text?: string; removed: string[]; items: AttachmentItem[] };

export function queueEditor(layout: "phone" | "desktop", row: FollowUp, changes: QueueChanges) {
  return {
    placement: layout === "phone" ? ("box" as const) : ("row" as const),
    text: changes.text ?? row.text,
    items: changes.items,
    storedIds: (row.images ?? []).filter((id) => !changes.removed.includes(id)),
  };
}

export function editPatch(
  row: FollowUp,
  text: string | undefined,
  removed: string[],
  added: Attachment[],
): FollowUpPatch | undefined {
  const remove = removed.filter((id) => row.images?.includes(id));
  if (!(text ?? row.text).trim() && !(row.images?.some((id) => !remove.includes(id)) || added.length)) return;
  if ((text === undefined || text === row.text) && !remove.length && !added.length) return;
  return {
    ...(text !== undefined && text !== row.text && { text }),
    ...(remove.length > 0 && { remove_image_ids: remove }),
    ...(added.length > 0 && { images: added.map((im) => base64(im.bytes)) }),
  };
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
      (entry.length === 2 || entry.length === 3) &&
      typeof entry[0] === "string" &&
      typeof entry[1] === "string"
    ) {
      const images = load(entry[2] ?? []);
      if (images.length || entry[1])
        drafts.set(entry[0], images.length ? { text: entry[1], items: images } : { text: entry[1] });
    }
  }
  return drafts;
}
