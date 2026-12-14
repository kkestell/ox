import { type Attachment, byteCount, imageType, isImage, readImages, sizeRejection } from "./attachment.ts";
import { type ComposerState, decodeComposer, storedComposer } from "./composer.ts";
import { type Draft, decodeDraft, storedDraft, type Target } from "./drafts.ts";
import { composer, listedSession, type Store } from "./store.ts";

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("ox-prompt-images", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function imageTransaction(mode: IDBTransactionMode, run: (images: IDBObjectStore) => void) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("images", mode);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
      run(tx.objectStore("images"));
    });
  } finally {
    db.close();
  }
}
const erase = (keys: string[]) =>
  imageTransaction("readwrite", (images) => {
    for (const key of keys) images.delete(key);
  });
const promptKey = ({ kind, id }: Target) => `ox.prompt.${kind}.${id}`;

function readPrompts(kind: Target["kind"], failed: () => void) {
  const prefix = promptKey({ kind, id: "" });
  const entries = new Map<string, string>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix) || key === prefix) continue;
    const saved = localStorage.getItem(key);
    if (saved !== null) entries.set(key.slice(prefix.length), saved);
  }

  const legacyKey = kind === "draft" ? "ox.drafts" : "ox.messages";
  const saved = localStorage.getItem(legacyKey);
  if (saved === null) return entries;
  let legacy: unknown;
  try {
    legacy = JSON.parse(saved);
  } catch {
    // As with an unreadable entry, there is no usable prompt to migrate.
  }
  if (!Array.isArray(legacy)) {
    localStorage.removeItem(legacyKey);
    return entries;
  }
  const pending: { created: number; key: string; encoded: string }[] = [];
  for (const [created, entry] of legacy.entries()) {
    const [id, value] =
      kind === "draft"
        ? [entry?.id, { created, form: entry?.form, text: entry?.text, images: entry?.images }]
        : Array.isArray(entry) && (entry.length === 2 || entry.length === 3)
          ? [entry[0], { text: entry[1], images: entry[2] ?? [] }]
          : [];
    if (typeof id !== "string" || !id || entries.has(id)) continue;
    const encoded = JSON.stringify(value);
    entries.set(id, encoded);
    pending.push({ created, key: promptKey({ kind, id }), encoded });
  }
  try {
    for (const { created, key, encoded } of pending) {
      try {
        localStorage.setItem(key, encoded);
      } catch (error) {
        if (!created || !(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error;
        // Free the copies already moved without renumbering the remaining drafts.
        localStorage.setItem(legacyKey, JSON.stringify(legacy.fill(null, 0, created)));
        localStorage.setItem(key, encoded);
      }
    }
    localStorage.removeItem(legacyKey);
  } catch {
    failed();
  }
  return entries;
}

function writePrompts<T>(
  kind: Target["kind"],
  before: ReadonlyMap<string, T>,
  after: ReadonlyMap<string, T>,
  stored: (prompt: T) => { images: string[] } | undefined,
  failed: () => void,
  shouldRemove?: (key: string, previous: T) => boolean,
) {
  if (before === after) return;
  const removed: string[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(id);
    const current = after.get(id);
    if (previous === current) continue;
    const old = previous && stored(previous);
    const next = current && stored(current);
    const saved = JSON.stringify(next);
    if (JSON.stringify(old) === saved) continue;
    const key = promptKey({ kind, id });
    try {
      if (saved === undefined) {
        if (shouldRemove && previous && !shouldRemove(key, previous)) continue;
        localStorage.removeItem(key);
      } else localStorage.setItem(key, saved);
      for (const image of old?.images ?? []) if (!next?.images.includes(image)) removed.push(image);
    } catch {
      failed();
    }
  }
  if (removed.length) void erase(removed).catch(failed);
}

export async function installPromptStorage(store: Store) {
  const failed = store.composerStorageFailed;
  try {
    const messages = readPrompts("session", failed);
    const savedDrafts = readPrompts("draft", failed);
    const keys = new Set<string>();
    const valid = (value: unknown): string[] => {
      if (Array.isArray(value) && value.every((k) => typeof k === "string")) return value;
      failed();
      return [];
    };
    const gather = (value: unknown) => {
      for (const key of valid(value)) keys.add(key);
      return [];
    };
    for (const [id, saved] of savedDrafts) decodeDraft(id, saved, gather);
    for (const saved of messages.values()) decodeComposer(saved, gather);
    const found = new Map<string, Attachment>();
    if (keys.size) {
      try {
        await imageTransaction("readonly", (images) => {
          for (const key of keys) {
            const request = images.get(key);
            request.onsuccess = () => {
              const bytes = request.result;
              const type = bytes instanceof Uint8Array && imageType(bytes);
              if (type) found.set(key, { key, bytes: bytes.slice(), type });
              else failed();
            };
          }
        });
      } catch {
        failed();
      }
    }
    const load = (value: unknown) => valid(value).flatMap((k) => found.get(k) ?? []);
    const composers = new Map<string, ComposerState>();
    for (const [id, saved] of messages) {
      const entry = decodeComposer(saved, load);
      if (entry) composers.set(id, entry);
    }
    const drafts: Draft[] = [];
    for (const [id, saved] of savedDrafts) {
      const entry = decodeDraft(id, saved, load);
      if (entry) drafts.push(entry);
    }
    drafts.sort((a, b) => a.created - b.created);
    store.hydrateComposers(composers, new Map(drafts.map((draft) => [draft.id, draft])));
  } catch {
    failed();
  }
  store.subscribe((previous) => {
    const state = store.get();
    // Catalog refreshes normalize display and send settings, not saved drafts.
    if (state.catalog === previous.catalog) {
      // Another page may have moved a draft out of a removed workspace.
      const sameWorkspace = (key: string, draft: Draft) =>
        JSON.parse(localStorage.getItem(key) ?? "null")?.form?.workspace_id === draft.form.workspace_id;
      const prune = state.listing !== previous.listing ? sameWorkspace : undefined;
      writePrompts("draft", previous.drafts, state.drafts, storedDraft, failed, prune);
    }
    writePrompts("session", previous.composers, state.composers, storedComposer, failed);
  });
}

export function attachmentActions(store: Store, target: Target) {
  return {
    onFiles: (files: File[]) => attachFiles(store, target, files),
    onRemove: (key: string) =>
      store.editPrompt(target, (editor) => ({ items: editor.items?.filter((item) => item.key !== key) })),
  };
}

const batches = new Map<string, Promise<void>>();
export function attachFiles(store: Store, target: Target, files: readonly File[]) {
  const key = `${target.kind}:${target.id}`;
  const current = () => {
    const state = store.get();
    if (target.kind === "draft") {
      const d = state.drafts.get(target.id);
      return d?.creating ? undefined : d;
    }
    const session = listedSession(state, target.id);
    return session && !session.archived ? composer(state, target.id) : undefined;
  };
  if (!files.length || !current()) return;
  const ticket = Symbol();
  store.editPrompt(target, (editor) => ({ reading: new Set(editor.reading).add(ticket) }));
  const batch = (batches.get(key) ?? Promise.resolve())
    .then(async () => {
      const start = current();
      if (!start?.reading?.has(ticket)) return;
      const items = await readImages(files, byteCount(start.items));
      const added = items.filter(isImage);
      let memoryOnly: true | undefined;
      if (added.length) {
        try {
          await imageTransaction("readwrite", (images) => {
            for (const image of added) images.put(image.bytes, image.key);
          });
        } catch {
          store.composerStorageFailed();
          memoryOnly = true;
        }
      }
      const editor = current();
      const unused: string[] = [];
      let used = byteCount(editor?.items);
      // A refused send can restore its images while the new batch is being saved.
      const checked = items.map((item) => {
        if (!isImage(item)) return item;
        const reason = sizeRejection(item.bytes.length, used);
        if (!memoryOnly && (reason || !editor?.reading?.has(ticket))) unused.push(item.key);
        if (reason) return { key: item.key, name: item.name, reason };
        used += item.bytes.length;
        return memoryOnly ? { ...item, memoryOnly } : item;
      });
      if (unused.length) void erase(unused).catch(store.composerStorageFailed);
      if (!editor?.reading?.has(ticket)) return;
      const reading = new Set(editor.reading);
      reading.delete(ticket);
      store.editPrompt(target, () => ({
        reading: reading.size ? reading : undefined,
        items: [...(editor.items ?? []), ...checked],
      }));
    })
    .finally(() => {
      if (batches.get(key) === batch) batches.delete(key);
    });
  batches.set(key, batch);
  return batch;
}
