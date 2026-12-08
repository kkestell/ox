// The new-session drafts the page keeps across reloads, the port of OxKit's
// DraftFolder.swift. localStorage lists the drafts in order under draftsKey,
// and IndexedDB holds each image under a storage key assigned by IndexedDB,
// so saving after a keystroke rewrites only the list.
import { type Attachment, isImage } from "./attachment.ts";
import type { NewSessionForm } from "./newSession";

// SavedDraft is a local draft: its browser-history slot, settings, text, and
// images. Its slot never names a daemon session.
export type SavedDraft = { id: string; form: NewSessionForm; text: string; images: Attachment[] };

type ImageKey = string | number;

// Entry is a draft in the list, its images by their storage keys.
export type Entry = { id: string; form: NewSessionForm; text: string; images: ImageKey[] };

export const draftsKey = "ox.drafts";
const draftSlotKey = "ox.drafts.lastSlot";

// History and saved drafts need a stable reference, even when other drafts
// are discarded. A local slot is never reused, including across reloads.
export function nextDraftSlot(): string {
  const previous = Number(localStorage.getItem(draftSlotKey) ?? 0);
  const next = previous + 1;
  if (!Number.isSafeInteger(next) || next <= 0) throw new Error("invalid draft slot");
  localStorage.setItem(draftSlotKey, String(next));
  return `draft-${next}`;
}

const isString = (value: unknown): value is string => typeof value === "string";
const isImageKey = (value: unknown): value is ImageKey =>
  isString(value) || (typeof value === "number" && Number.isSafeInteger(value) && value > 0);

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
    if (!isString(id) || !isString(text) || !parsed || !Array.isArray(images) || !images.every(isImageKey)) return [];
    return [{ id, form: parsed, text, images }];
  });
}

// Storage keys belong to this folder, not to the composer. Remember them by
// the image's byte array so attached files are written only once.
const keys = new WeakMap<Attachment, ImageKey>();

export function entryOf(draft: SavedDraft, keys: WeakMap<Attachment, ImageKey>): Entry {
  return {
    id: draft.id,
    form: draft.form,
    text: draft.text,
    images: draft.images.map((image) => {
      const key = keys.get(image);
      if (key === undefined) throw new Error("image not saved");
      return key;
    }),
  };
}

// changes are the new images to write and stored images no draft holds.
export function changes(drafts: SavedDraft[], stored: ImageKey[], keys: WeakMap<Attachment, ImageKey>) {
  const kept = new Set(drafts.flatMap((d) => d.images));
  const known = new Set([...kept].map((image) => keys.get(image)));
  return {
    write: [...kept].filter((image) => !stored.includes(keys.get(image)!)),
    remove: stored.filter((key) => !known.has(key)),
  };
}

// imageStore opens the page's image store. Keep the existing image keys
// during upgrade, so the list already saved in localStorage still names them.
function imageStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("ox-drafts", 2);
    open.onupgradeneeded = (event) => {
      const db = open.result;
      const store = db.createObjectStore("attachments", { autoIncrement: true });
      if (event.oldVersion !== 1) return;
      const cursor = open.transaction!.objectStore("images").openCursor();
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry) {
          db.deleteObjectStore("images");
          return;
        }
        store.add(entry.value, entry.key);
        entry.continue();
      };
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

// loadDrafts reads the saved drafts: none before the first save. An image
// the store no longer holds is left out.
export async function loadDrafts(): Promise<SavedDraft[]> {
  const entries = parseEntries(localStorage.getItem(draftsKey));
  if (!entries.some((e) => e.images.length)) return entries.map((e) => ({ ...e, images: [] }));
  const db = await imageStore();
  try {
    const images = db.transaction("attachments").objectStore("attachments");
    return await Promise.all(
      entries.map(async (e) => {
        const loaded = await Promise.all(e.images.map((key) => done(images.get(key) as IDBRequest<unknown>)));
        const kept = e.images.flatMap((key, i) => {
          const data = loaded[i];
          if (!(data instanceof Uint8Array) || !isImage(data)) return [];
          keys.set(data, key);
          return [data];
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
  const previous = parseEntries(localStorage.getItem(draftsKey));
  const saveList = () => localStorage.setItem(draftsKey, JSON.stringify(drafts.map((d) => entryOf(d, keys))));
  if (!drafts.some((draft) => draft.images.length)) {
    saveList();
    if (!previous.some((entry) => entry.images.length)) return;
  }
  const db = await imageStore();
  try {
    const stored = (await done(db.transaction("attachments").objectStore("attachments").getAllKeys())) as ImageKey[];
    const { write, remove } = changes(drafts, stored, keys);
    if (write.length) {
      const tx = db.transaction("attachments", "readwrite");
      const store = tx.objectStore("attachments");
      const written = Promise.all(
        write.map(async (image) => {
          const key = (await done(store.add(image))) as number;
          keys.set(image, key);
        }),
      );
      await Promise.all([
        written,
        new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        }),
      ]);
    }
    saveList();
    if (remove.length) {
      const tx = db.transaction("attachments", "readwrite");
      for (const key of remove) tx.objectStore("attachments").delete(key);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }
  } finally {
    db.close();
  }
}
