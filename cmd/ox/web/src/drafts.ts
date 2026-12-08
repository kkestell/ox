// New-session drafts live in one browser database. The ordered list and
// each draft's images are separate records so typing only writes the list.
import { type Attachment, isImage } from "./attachment.ts";
import type { NewSessionForm } from "./newSession";

export type SavedDraft = { id: string; form: NewSessionForm; text: string; images: Attachment[] };
type Entry = Omit<SavedDraft, "images">;

// History needs a stable reference, even after discarding a draft. A local
// slot is never reused, including across reloads, and never names a session.
export function nextDraftSlot(): string {
  const key = "ox.drafts.lastSlot";
  const next = Number(localStorage.getItem(key) ?? 0) + 1;
  if (!Number.isSafeInteger(next) || next <= 0) throw new Error("invalid draft slot");
  localStorage.setItem(key, String(next));
  return `draft-${next}`;
}

const isString = (value: unknown): value is string => typeof value === "string";

function parseForm(value: unknown): NewSessionForm | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { workspace_id, harness, model, effort, permission_mode, worktree } = value as Record<string, unknown>;
  if (![workspace_id, harness, model, effort, permission_mode].every(isString) || typeof worktree !== "boolean")
    return undefined;
  return { workspace_id, harness, model, effort, permission_mode, worktree } as NewSessionForm;
}

export function parseEntries(value: unknown): Entry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): Entry[] => {
    if (typeof item !== "object" || item === null) return [];
    const { id, form, text } = item as Record<string, unknown>;
    const parsed = parseForm(form);
    return isString(id) && isString(text) && parsed ? [{ id, form: parsed, text }] : [];
  });
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("ox-new-session-drafts", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("drafts");
      open.result.createObjectStore("images", { keyPath: "id" });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function loadDrafts(): Promise<SavedDraft[]> {
  const db = await database();
  try {
    const tx = db.transaction(["drafts", "images"]);
    const [entries, images] = await Promise.all([
      done(tx.objectStore("drafts").get("list")),
      done(tx.objectStore("images").getAll()),
    ]);
    return parseEntries(entries).map((entry) => {
      const stored = images.find((record) => record.id === entry.id)?.images;
      return {
        ...entry,
        images: Array.isArray(stored) ? stored.filter((data) => data instanceof Uint8Array && isImage(data)) : [],
      };
    });
  } finally {
    db.close();
  }
}

// Save the whole ordered list and only the image arrays that changed since
// the previous successful save. Both stores commit or abort together.
export async function saveDrafts(drafts: SavedDraft[], previous: SavedDraft[]) {
  const db = await database();
  try {
    const tx = db.transaction(["drafts", "images"], "readwrite");
    const images = tx.objectStore("images");
    tx.objectStore("drafts").put(
      drafts.map(({ id, form, text }) => ({ id, form, text })),
      "list",
    );
    for (const draft of drafts) {
      const old = previous.find((d) => d.id === draft.id)?.images ?? [];
      if (old.length === draft.images.length && old.every((image, i) => image === draft.images[i])) continue;
      if (draft.images.length) images.put({ id: draft.id, images: draft.images });
      else images.delete(draft.id);
    }
    for (const draft of previous) {
      if (draft.images.length && !drafts.some((d) => d.id === draft.id)) images.delete(draft.id);
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
