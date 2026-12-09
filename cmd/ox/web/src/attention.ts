// Attention is how the page stands with the user: visible with its window
// focused, visible behind another window, or hidden.
export type Attention = "focused" | "visible" | "hidden";

export function attention(): Attention {
  if (document.visibilityState !== "visible") return "hidden";
  return document.hasFocus() ? "focused" : "visible";
}

// subscribeAttention calls listener when the page's attention may have
// changed.
export function subscribeAttention(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  addEventListener("focus", listener);
  addEventListener("blur", listener);
}
