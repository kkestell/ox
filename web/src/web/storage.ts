// The browser's storage, which a browser may refuse: even reading the storage
// objects can throw. Nothing else touches them; biome.json sees to that.

import type { Stored } from "./model";

/** The value at `key` in local storage, kept across visits. */
export function stored(key: string): Stored {
  return {
    read() {
      try {
        return localStorage.getItem(key);
      } catch {
        return undefined;
      }
    },
    write(value) {
      try {
        localStorage.setItem(key, value);
      } catch {
        // The page works without it.
      }
    },
  };
}
