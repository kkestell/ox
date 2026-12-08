// The new-session drafts the page keeps across reloads, the port of OxKit's
// DraftFolder.swift. localStorage lists the drafts in order under draftsKey,
// and IndexedDB holds each image under its ID, so saving after a keystroke
// rewrites only the list.
import { type Attachment, isImage } from "./attachment.ts";
import type { NewSessionForm } from "./newSession";

// SavedDraft is a new-session draft as the page keeps it: its ID, settings,
// text, and images.
export type SavedDraft = { id: string; form: NewSessionForm; text: string; images: Attachment[] };

// Entry is a draft in the list, its images by ID.
export type Entry = { id: string; form: NewSessionForm; text: string; images: string[] };

export const draftsKey = "ox.drafts";

const isString = (value: unknown): value is string => typeof value === "string";

function parseForm(value: unknown): NewSessionForm | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { workspace_id, harness, model, effort, permission_mode, worktree } = value as Record<string, unknown>;
  if (![workspace_id, harness, model, effort, permission_mode].every(isString) || typeof worktree !== "boolean")
    return undefined;
  return { workspace_id, harness, model, effort, permission_mode, worktree } as NewSessionForm;
}

// parseEntries reads the stored list, keeping each well-formed entry and
// dropping the rest.
export function parseEntries(raw: string | null): Entry[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): Entry[] => {
    if (typeof item !== "object" || item === null) return [];
    const { id, form, text, images } = item as Record<string, unknown>;
    const parsed = parseForm(form);
    if (!isString(id) || !isString(text) || !parsed || !Array.isArray(images) || !images.every(isString)) return [];
    return [{ id, form: parsed, text, images }];
  });
}

export const entryOf = (draft: SavedDraft): Entry => ({
  id: draft.id,
  form: draft.form,
  text: draft.text,
  images: draft.images.map((i) => i.id),
});

// changes are what saving drafts writes to the image store holding stored:
// each image not yet written, and the removal of images no draft holds.
export function changes(drafts: SavedDraft[], stored: string[]) {
  const kept = drafts.flatMap((d) => d.images);
  const ids = new Set(kept.map((i) => i.id));
  return { write: kept.filter((i) => !stored.includes(i.id)), remove: stored.filter((id) => !ids.has(id)) };
}

// imageStore opens the page's image store.
function imageStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("ox-drafts", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("images");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

// loadDrafts reads the saved drafts: none before the first save. An image
// the store no longer holds is left out.
export async function loadDrafts(): Promise<SavedDraft[]> {
  const entries = parseEntries(localStorage.getItem(draftsKey));
  if (!entries.some((e) => e.images.length)) return entries.map((e) => ({ ...e, images: [] }));
  const db = await imageStore();
  try {
    const images = db.transaction("images").objectStore("images");
    return await Promise.all(
      entries.map(async (e) => {
        const loaded = await Promise.all(e.images.map((id) => done(images.get(id) as IDBRequest<unknown>)));
        const kept = e.images.flatMap((id, i) => {
          const data = loaded[i];
          return data instanceof Uint8Array && isImage(data) ? [{ id, data }] : [];
        });
        return { ...e, images: kept };
      }),
    );
  } finally {
    db.close();
  }
}

// saveDrafts writes drafts as the whole saved set: each image not yet
// written, then the list, then the removal of images no draft holds.
export async function saveDrafts(drafts: SavedDraft[]) {
  const entries = drafts.map(entryOf);
  const previous = parseEntries(localStorage.getItem(draftsKey));
  if (!entries.some((entry) => entry.images.length)) {
    localStorage.setItem(draftsKey, JSON.stringify(entries));
    if (!previous.some((entry) => entry.images.length)) return;
  }
  const db = await imageStore();
  try {
    const stored = (await done(db.transaction("images").objectStore("images").getAllKeys())) as string[];
    const { write, remove } = changes(drafts, stored);
    if (write.length) {
      const tx = db.transaction("images", "readwrite");
      for (const image of write) tx.objectStore("images").put(image.data, image.id);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }
    localStorage.setItem(draftsKey, JSON.stringify(entries));
    if (remove.length) {
      const tx = db.transaction("images", "readwrite");
      for (const id of remove) tx.objectStore("images").delete(id);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }
  } finally {
    db.close();
  }
}
