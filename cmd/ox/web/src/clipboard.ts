// copyText puts text on the clipboard. Call it from the click that asks for
// the copy, since browsers copy only during a user gesture. A page served over
// plain HTTP, such as the tailnet address, has no navigator.clipboard, so it
// copies a selected textarea's text instead, fixed in place so selecting it
// scrolls nothing, and returns focus where it was. iOS Safari copies only a
// selection made with setSelectionRange.
export function copyText(text: string): Promise<void> {
  if (window.isSecureContext) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.position = "fixed";
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  const copied = document.execCommand("copy");
  area.remove();
  if (focused instanceof HTMLElement) focused.focus();
  return copied ? Promise.resolve() : Promise.reject(new Error("could not copy"));
}
