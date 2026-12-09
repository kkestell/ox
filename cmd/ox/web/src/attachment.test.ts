import { expect, it, vi } from "vitest";
import { base64, maxImageBytes, pastedImages, readImages, tooLarge } from "./attachment.ts";

const file = (bytes: number[], type = "application/octet-stream") =>
  new File([new Uint8Array(bytes)], "picture.txt", { type });
const gif = file([...Buffer.from("GIF89a")]);
it("reads supported signatures, not names or declarations, in order and without merging duplicates", async () => {
  const images = await readImages(
    [
      gif,
      file([255, 216, 255]),
      gif,
      file([...Buffer.from("RIFFxxxxWEBPVP")]),
      file([137, 80, 78, 71, 13, 10, 26, 10]),
    ],
    0,
  );
  expect(images.map((i) => i.type)).toEqual(["image/gif", "image/jpeg", "image/gif", "image/webp", "image/png"]);
  expect(images.slice(0, 3).map((i) => base64(i.bytes))).toEqual(["R0lGODlh", "/9j/", "R0lGODlh"]);
  expect(new Set(images.map((i) => i.key)).size).toBe(5);
  await expect(readImages([gif, file([1, 2], "image/png")], 0)).rejects.toThrow("Attach PNG");
});
it("accepts exactly the cap and refuses a larger batch before reading bytes", async () => {
  const read = vi.spyOn(gif, "arrayBuffer");
  await expect(readImages([gif], maxImageBytes - gif.size + 1)).rejects.toThrow(tooLarge);
  expect(read).not.toHaveBeenCalled();
  await expect(readImages([gif], maxImageBytes - gif.size)).resolves.toHaveLength(1);
});
it("takes image files from mixed clipboard items and leaves plain text alone", () => {
  const image = file([1], "image/png");
  const text = { kind: "string", type: "text/plain" };
  expect(pastedImages({ items: [text], files: [] } as unknown as DataTransfer)).toEqual([]);
  expect(
    pastedImages({
      items: [text, { kind: "file", getAsFile: () => image }],
      files: [image],
    } as unknown as DataTransfer),
  ).toEqual([image]);
});
