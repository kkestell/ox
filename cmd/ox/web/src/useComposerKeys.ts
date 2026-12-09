import { useEffect } from "react";

export function useComposerKeys(active: boolean, canStop: boolean, onStop: () => void) {
  useEffect(() => {
    if (!active || !canStop) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      onStop();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, canStop, onStop]);
}
