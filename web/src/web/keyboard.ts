import type { MouseEvent } from "react";

export const onMac = navigator.platform.startsWith("Mac");

/** Whether the key of `event` is for a command: with Command, or Control off the Mac. */
export function commandHeld({ metaKey, ctrlKey }: globalThis.KeyboardEvent) {
  return onMac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
}

/** Whether focus in a field brings up a keyboard on the screen. */
export const keyboardOnScreen = () => matchMedia("(pointer: coarse)").matches;

/**
 * Leaves focus where it is on a press of anything but a field, so a keyboard
 * on the screen stays as it is.
 */
export function keepFocus(event: MouseEvent) {
  const { target } = event;
  if (!(target instanceof HTMLInputElement)) {
    event.preventDefault();
    return;
  }
  // Safari moves a slider's thumb only by a press, which takes focus from the
  // field. Given back by the end of the tap, the keyboard stays.
  const field = document.activeElement;
  if (
    target.type === "range" &&
    keyboardOnScreen() &&
    field instanceof HTMLElement
  ) {
    target.addEventListener(
      "click",
      () => field.focus({ preventScroll: true }),
      { once: true },
    );
  }
}

/** Size dialogs and popovers above the keyboard, leaving the browser to pan the page. */
export function fitOverlaysAboveKeyboard(viewport: VisualViewport) {
  const fit = () => {
    // As tall as it would be unzoomed: zooming in is no keyboard.
    const height = viewport.height * viewport.scale;
    document.documentElement.style.setProperty(
      "--visible-height",
      `${height}px`,
    );
  };
  fit();
  viewport.addEventListener("resize", fit);
}
