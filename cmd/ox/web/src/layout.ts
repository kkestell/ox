import { useLayoutEffect, useSyncExternalStore } from "react";

// Layout is the arrangement the viewport's width calls for.
export type Layout = "desktop" | "phone";

// phone matches viewports in the phone layout. The breakpoint lives here, not
// in tokens.css: no style reads it, and the stylesheet may not have applied
// when the first render asks for the layout.
const phone = matchMedia("(max-width: 700px)");

function subscribe(onChange: () => void) {
  phone.addEventListener("change", onChange);
  return () => phone.removeEventListener("change", onChange);
}

const current = (): Layout => (phone.matches ? "phone" : "desktop");

export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, current);
}

// useVisibleInsets exposes the visible rectangle for overlays and content size
// limits. Phone levels must not follow these measurements: iOS pans them itself
// during the keyboard animation.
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
