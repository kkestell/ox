// The browser's storage, which a browser may refuse: even reading the storage
// objects can throw. Nothing else touches them; biome.json sees to that.

import type { Stored } from "./model";

/**
 * The value at `key` in local storage, kept across visits, or in session
 * storage, kept for this tab.
 */
export function stored(area: "local" | "session", key: string): Stored {
  const storage = () => (area === "local" ? localStorage : sessionStorage);
  return {
    read() {
      try {
        return storage().getItem(key);
      } catch {
        return undefined;
      }
    },
    write(value) {
      try {
        if (value === null) storage().removeItem(key);
        else storage().setItem(key, value);
        return true;
      } catch {
        return false;
      }
    },
  };
}
