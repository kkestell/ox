import { type Attachment, byteCount, imageType, maxImageBytes, readImages, tooLarge } from "./attachment.ts";
import { decodeComposers, encodeComposers, messagesKey, unsent } from "./composer.ts";
import { decodeDrafts, draftsKey, encodeDrafts, type Target } from "./drafts.ts";
import { composer, listedSession, type State, type Store } from "./store.ts";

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
function referenced(state: State) {
  const keys = new Set<string>();
  for (const prompt of [...state.drafts.values(), ...Array.from(state.composers.values(), unsent)]) {
    for (const image of prompt.images ?? []) keys.add(image.key);
  }
  return keys;
}
export async function installPromptStorage(store: Store) {
  const failed = store.composerStorageFailed;
  try {
    const messages = localStorage.getItem(messagesKey),
      drafts = localStorage.getItem(draftsKey);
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
    decodeDrafts(drafts, gather);
    decodeComposers(messages, gather);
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
    store.hydrateComposers(decodeComposers(messages, load), decodeDrafts(drafts, load));
  } catch {
    failed();
  }
  store.subscribe((previous) => {
    const state = store.get();
    if (state.drafts === previous.drafts && state.composers === previous.composers) return;
    try {
      if (state.drafts !== previous.drafts) localStorage.setItem(draftsKey, encodeDrafts(state.drafts));
      if (state.composers !== previous.composers) localStorage.setItem(messagesKey, encodeComposers(state.composers));
      const kept = referenced(state);
      const removed = [...referenced(previous)].filter((key) => !kept.has(key));
      if (removed.length) void erase(removed).catch(failed);
    } catch {
      failed();
    }
  });
}

export function attachmentActions(store: Store, target: Target) {
  return {
    onFiles: (files: File[]) => attachFiles(store, target, files),
    onRemove: (key: string) =>
      store.editPrompt(target, (editor) => ({ images: editor.images?.filter((image) => image.key !== key) })),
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
      let added: Attachment[] = [];
      let error: string | undefined;
      try {
        added = await readImages(files, byteCount(start.images));
        try {
          await imageTransaction("readwrite", (images) => {
            for (const image of added) images.put(image.bytes, image.key);
          });
        } catch {
          store.composerStorageFailed();
          added = added.map((image) => ({ ...image, memoryOnly: true }));
        }
        if (!current()?.reading?.has(ticket) || byteCount(current()?.images) + byteCount(added) > maxImageBytes) {
          void erase(added.map((i) => i.key)).catch(store.composerStorageFailed);
          added = [];
          throw new Error(tooLarge);
        }
      } catch (e) {
        error = (e as Error).message;
      }
      if (current()?.reading?.has(ticket))
        store.editPrompt(target, (editor) => {
          const reading = new Set(editor.reading);
          reading.delete(ticket);
          return { reading: reading.size ? reading : undefined, images: [...(editor.images ?? []), ...added], error };
        });
    })
    .finally(() => {
      if (batches.get(key) === batch) batches.delete(key);
    });
  batches.set(key, batch);
  return batch;
}
