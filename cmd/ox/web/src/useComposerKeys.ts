import { useEffect } from "react";

export function useComposerKeys(active: boolean, onEscape?: () => void) {
  useEffect(() => {
    if (!active || !onEscape) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
      event.preventDefault();
      onEscape();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, onEscape]);
}
