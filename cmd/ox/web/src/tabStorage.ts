import type { Store } from "./store.ts";
import { decodeTabs, encodeTabs, tabsKey } from "./tabs.ts";

export function installTabStorage(store: Store) {
  try {
    store.hydrateTabs(decodeTabs(localStorage.getItem(tabsKey)));
  } catch {
    return;
  }
  store.subscribe((previous) => {
    const { tabs } = store.get();
    if (tabs === previous.tabs) return;
    try {
      localStorage.setItem(tabsKey, encodeTabs(tabs));
    } catch {
      // Layouts are a convenience. Keep using the in-memory layout.
    }
  });
}
