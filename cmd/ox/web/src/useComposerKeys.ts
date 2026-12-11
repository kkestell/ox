import { useEffect } from "react";

export function useComposerKeys(active: boolean, canStop: boolean, onStop: () => void, dismissCommands?: () => void) {
  useEffect(() => {
    if (!active || (!canStop && !dismissCommands)) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
      event.preventDefault();
      if (dismissCommands) dismissCommands();
      else onStop();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [active, canStop, onStop, dismissCommands]);
}
