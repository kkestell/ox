import assert from "node:assert/strict";
import { test } from "node:test";
import { attach, base64, isImage, maxImageBytes, mimeType, notImages, tooLarge } from "./src/attachment.ts";

const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const bytes = (s) => new TextEncoder().encode(s);

test("attach takes PNG, JPEG, GIF and WebP signatures", () => {
  const signatures = [
    png,
    Uint8Array.of(255, 216, 255, 224),
    bytes("GIF87a"),
    bytes("GIF89a"),
    bytes("RIFF\0\x01\x02\x03WEBPVP8 "),
  ];
  assert.deepEqual(signatures.map(mimeType), ["image/png", "image/jpeg", "image/gif", "image/gif", "image/webp"]);
  assert.equal(attach(signatures, [{ id: "existing", data: png }]).images.length, 6);
  for (const refused of [bytes("hello"), bytes("RIFF....WAVEfmt "), png.slice(0, -1), new Uint8Array()]) {
    assert.equal(isImage(refused), false);
    assert.deepEqual(attach([...signatures, refused], []), { error: notImages });
  }
});

test("attach allows exactly 10 MiB, refusing a batch that exceeds the total", () => {
  const sized = (size) => {
    const data = new Uint8Array(size);
    data.set(png);
    return data;
  };
  const half = sized(maxImageBytes / 2 + 1);
  const first = attach([half], []).images;
  assert.equal(first.length, 1);
  assert.deepEqual(attach([half, half], []), { error: tooLarge });
  assert.deepEqual(attach([half], first), { error: tooLarge });
  assert.equal(attach([sized(maxImageBytes)], []).images.length, 1);
});

test("base64 preserves bytes across conversion chunks", () => {
  const data = new Uint8Array(65537).map((_, i) => i % 256);
  assert.equal(base64(data), Buffer.from(data).toString("base64"));
});
