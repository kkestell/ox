import { expect, it, vi } from "vitest";
import { base64, isImage, maxImageBytes, readImages, transferredFiles } from "./attachment.ts";

const file = (bytes: number[], type = "application/octet-stream") =>
  new File([new Uint8Array(bytes)], "picture.txt", { type });
const gif = file([...Buffer.from("GIF89a")]);
it("reads supported signatures, not names or declarations, in order and without merging duplicates", async () => {
  const items = await readImages(
    [
      gif,
      file([255, 216, 255]),
      gif,
      file([...Buffer.from("RIFFxxxxWEBPVP")]),
      file([137, 80, 78, 71, 13, 10, 26, 10]),
    ],
    0,
  );
  const images = items.filter(isImage);
  expect(images.map((i) => i.type)).toEqual(["image/gif", "image/jpeg", "image/gif", "image/webp", "image/png"]);
  expect(images.slice(0, 3).map((i) => base64(i.bytes))).toEqual(["R0lGODlh", "/9j/", "R0lGODlh"]);
  expect(new Set(images.map((i) => i.key)).size).toBe(5);
});
it("rejects individual files without spending the next image's space", async () => {
  const pdf = new File(["%PDF"], "draft.pdf", { type: "image/png" });
  const large = new File([new Uint8Array(14 << 20)], "scan.png");
  const read = vi.spyOn(large, "arrayBuffer");
  const broken = file([1]);
  vi.spyOn(broken, "arrayBuffer").mockRejectedValue(new Error("file unavailable"));
  const items = await readImages([gif, pdf, large, broken, gif, gif], maxImageBytes - 2 * gif.size);
  expect(read).not.toHaveBeenCalled();
  expect(items.map((item) => (isImage(item) ? item.type : [item.name, item.reason]))).toEqual([
    "image/gif",
    ["draft.pdf", ".pdf · images only"],
    ["scan.png", "14 MB · max 10 MB total"],
    [broken.name, "Could not read file"],
    "image/gif",
    [gif.name, "6 B · max 10 MB total"],
  ]);
});
it("takes files irrespective of their declared type and leaves plain text alone", () => {
  const image = file([1]);
  const text = { kind: "string", type: "text/plain" };
  expect(transferredFiles({ items: [text], files: [] } as unknown as DataTransfer)).toEqual([]);
  expect(
    transferredFiles({
      items: [text, { kind: "file", getAsFile: () => image }],
      files: [image],
    } as unknown as DataTransfer),
  ).toEqual([image]);
});
