import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";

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

// useUnscrolledPage returns the page to the top once no field holds the
// keyboard. Every level is fixed, so only iOS scrolls the page, to pan a
// focused field above the keyboard. iOS 26 can leave it scrolled after the
// keyboard closes, then hit-tests taps at that offset while drawing the
// controls in place, so taps miss them until the page scrolls back.
export function useUnscrolledPage() {
  useEffect(() => {
    const viewport = visualViewport!;
    let frame = 0;
    // iOS can settle the scroll after the frame that blurs the field, so each
    // viewport and scroll event checks again.
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const editing = document.activeElement?.matches(":is(textarea, input):read-write");
        if (editing || viewport.scale !== 1) return;
        if (scrollY !== 0 || viewport.offsetTop !== 0) scrollTo(0, 0);
      });
    };
    document.addEventListener("focusout", settle);
    viewport.addEventListener("resize", settle);
    viewport.addEventListener("scroll", settle);
    addEventListener("scroll", settle);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusout", settle);
      viewport.removeEventListener("resize", settle);
      viewport.removeEventListener("scroll", settle);
      removeEventListener("scroll", settle);
    };
  }, []);
}
