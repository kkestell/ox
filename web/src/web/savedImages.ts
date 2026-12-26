// The images of what the user has written and not sent, which this browser
// keeps between visits. localStorage holds only text, so they are in IndexedDB.

import type { SavedImages } from "./model";
import type { Images } from "./unsent";

const table = "images";

function done<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error!);
  });
}

/** Opens what the browser keeps, reading it whole so that a page starts with it. */
export async function openImages(): Promise<SavedImages> {
  const opening = indexedDB.open("ur.unsent", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(table);
  const db = await done(opening);
  const reading = db.transaction(table).objectStore(table);
  const [keys, values] = await Promise.all([
    done(reading.getAllKeys()),
    done(reading.getAll()),
  ]);
  let saved: Images = new Map(
    keys.map((key, index) => [key as string, values[index] as File[]]),
  );
  return {
    read: () => saved,
    write(images) {
      const before = saved;
      saved = images;
      const changed = [...images].filter(
        ([id, files]) => before.get(id) !== files,
      );
      const gone = [...before.keys()].filter((id) => !images.has(id));
      if (changed.length + gone.length === 0) return;
      const writing = db.transaction(table, "readwrite");
      writing.onabort = () => console.error("save images:", writing.error);
      for (const [id, files] of changed) {
        writing.objectStore(table).put(files, id);
      }
      for (const id of gone) writing.objectStore(table).delete(id);
    },
  };
}
