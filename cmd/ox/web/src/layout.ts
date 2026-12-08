import { useLayoutEffect, useSyncExternalStore } from "react";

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

// useVisibleInsets keeps --visible-inset-top and --visible-inset-bottom on the
// root at the visual viewport's distance from the layout viewport's top and
// bottom edges, so content can stay in the area the on-screen keyboard leaves.
export function useVisibleInsets() {
  useLayoutEffect(() => {
    const viewport = visualViewport!;
    const root = document.documentElement;
    const update = () => {
      const top = viewport.offsetTop;
      const bottom = Math.max(0, root.clientHeight - top - viewport.height);
      root.style.setProperty("--visible-inset-top", `${top}px`);
      root.style.setProperty("--visible-inset-bottom", `${bottom}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);
}
