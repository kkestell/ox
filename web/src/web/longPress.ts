/** How long a touch rests before it is a long press, as in iOS. */
const holdDelay = 500;

/** How far, in pixels, a resting touch may stray. Past it, iOS scrolls. */
const holdSlop = 10;

/**
 * Whether the browser tells the page nothing of a long press, where others
 * fire `contextmenu`. That is WebKit on iOS (https://webkit.org/b/213953),
 * which alone has this property.
 */
export function lacksLongPress() {
  return CSS.supports("-webkit-touch-callout", "none");
}

/**
 * Calls `onHold` if the touch that `press` began on `element` becomes a long
 * press, while it is still down, and then `onRelease` once it is lifted, which
 * clicks nothing.
 */
export function watchLongPress(
  press: { clientX: number; clientY: number },
  element: EventTarget,
  onHold: () => void,
  onRelease: () => void,
) {
  const watch = new AbortController();
  const { signal } = watch;
  let held = false;
  const timer = setTimeout(() => {
    held = true;
    onHold();
  }, holdDelay);
  signal.addEventListener("abort", () => clearTimeout(timer));
  const end = () => watch.abort();
  element.addEventListener(
    "pointermove",
    (event) => {
      const { clientX, clientY } = event as PointerEvent;
      const strayed = Math.hypot(
        clientX - press.clientX,
        clientY - press.clientY,
      );
      if (!held && strayed > holdSlop) end();
    },
    { signal },
  );
  // Scrolling cancels the pointer, though the touch goes on.
  element.addEventListener("pointercancel", end, { signal });
  element.addEventListener("touchcancel", end, { signal });
  element.addEventListener(
    "touchend",
    (event) => {
      end();
      if (!held) return;
      event.preventDefault();
      onRelease();
    },
    { signal },
  );
}
