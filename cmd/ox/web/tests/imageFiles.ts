import type { Locator } from "@playwright/test";
export const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=";
export const gif = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
export const imageFile = (type: "png" | "gif") => ({
  name: `picture.${type}`,
  mimeType: `image/${type}`,
  buffer: Buffer.from(type === "png" ? png : gif, "base64"),
});
export async function pasteImage(editor: Locator) {
  await editor.evaluate((el, data) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "ignored alongside image");
    transfer.items.add(
      new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "paste.gif", { type: "image/gif" }),
    );
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
  }, gif);
}
