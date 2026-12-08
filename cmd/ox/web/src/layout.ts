import { useSyncExternalStore } from "react";

// Layout is the arrangement the viewport's width calls for.
export type Layout = "desktop" | "phone";

let phone: MediaQueryList | undefined;

// phoneQuery matches viewports no wider than tokens.css's --phone-max-width.
function phoneQuery(): MediaQueryList {
  if (!phone) {
    const width = getComputedStyle(document.documentElement).getPropertyValue("--phone-max-width").trim();
    if (!width) throw new Error("tokens.css sets no --phone-max-width");
    phone = matchMedia(`(max-width: ${width})`);
  }
  return phone;
}

function subscribe(onChange: () => void) {
  const query = phoneQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const current = (): Layout => (phoneQuery().matches ? "phone" : "desktop");

export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, current);
}
